import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countPrivateQueries, omitPrivateQueries, publicPage, PAGE_WITHHELD, QUERY_WITHHELD } from './gsc-privacy.mjs';
import { BUCKET_KINDS, buildMeta, emptyBuckets, writeSnapshot } from './snapshot.mjs';
import { DAILY_REPO, DAILY_WORKFLOW, dailyHash, packDaily } from './daily-gsc-handoff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('contact details are omitted without hiding aggregate counts or ordinary years', () => {
  const buckets = {
    queries: [
      { query: 'ordinary 2025 2026 2027', clicks: 2, impressions: 10 },
      { query: 'person@example.com', clicks: 0, impressions: 1 },
    ],
    'query-pages': [
      { query: '090-1234-5678', page: '/', clicks: 1, impressions: 2 },
    ],
  };
  assert.deepEqual(omitPrivateQueries(buckets), {
    rule: 'personal-contact-v1', queries: 1, query_pages: 1, clicks: 1, impressions: 3,
  });
  assert.equal(buckets.queries.length, 1);
  assert.equal(buckets['query-pages'].length, 0);
});

// example.com is reserved, and no mobile or IP phone number has a 0 right after the prefix (0800 is toll-free).
// What the rule does not look for is listed in BIGQUERY_SETUP.md.
const CONTACT_FORMS = [
  'person@example.com', 'person＠example.com', 'person @ example.com', '@example.com person',
  ...['050', '060', '070', '080', '090', '０９０', '+8150', '+81 60', '+81-70', '+81 - 80', '+81 090'].map(prefix => `${prefix}00000000`),
  ...[' ', '\u3000', '\t', '  ', ' - ', '--', ...'-\uFF0D\u30FC\uFF70\u2010\u2011\u2012\u2013\u2014\u2015\u2212\u2500\u2501'].map(gap => `090${gap}0000${gap}0000`),
  '０９０ー００００ー００００', 'メモ 090-0000-0000 問い合わせ',
];
test('the rule finds an address or a Japanese mobile number in each of these forms', () => {
  const rows = queries => queries.map(query => ({ query, clicks: 0, impressions: 1 }));
  for (const query of CONTACT_FORMS) {
    const buckets = { queries: rows([query]), 'query-pages': rows([query]) };
    assert.equal(countPrivateQueries(buckets), 2, JSON.stringify(query));
    const omitted = omitPrivateQueries(buckets);
    assert.deepEqual([omitted.queries, omitted.query_pages, buckets.queries.length, buckets['query-pages'].length], [1, 1, 0, 0], JSON.stringify(query));
  }
  const kept = ['２０２６年ー２０２７年 メモ', 'メール メモ アプリ', '090-0000', '090-000-0000', '03-0000-0000', 'memo 2020 2021 2022', 'memo 2026-01-01 12:00', ''];
  const buckets = { queries: rows(kept), 'query-pages': [] };
  assert.equal(omitPrivateQueries(buckets).queries, 0);
  assert.deepEqual(buckets.queries.map(row => row.query), kept, 'rows that stay are not rewritten');
});

test('omissions a source already counted are carried forward, and only under the same rule', () => {
  const buckets = () => ({ queries: [{ query: 'person@example.com', clicks: 0, impressions: 1 }], 'query-pages': [] });
  const earlier = { rule: 'personal-contact-v1', queries: 2, query_pages: 1, clicks: 1, impressions: 9 };
  assert.deepEqual(omitPrivateQueries(buckets(), earlier),
    { rule: 'personal-contact-v1', queries: 3, query_pages: 1, clicks: 1, impressions: 10 });
  assert.equal(earlier.queries, 2, 'the source record is not modified');
  assert.throws(() => omitPrivateQueries(buckets(), { ...earlier, rule: 'other' }), /personal-contact-v1/);
});

const tempDir = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const readBuckets = dir => Object.fromEntries(BUCKET_KINDS.map(kind => {
  const file = path.join(dir, `${kind}.json`);
  return [kind, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []];
}));

test('the snapshot writer refuses contact-like queries before it writes anything', (t) => {
  const dir = tempDir(t, 'gsc-writer-');
  for (const kind of ['queries', 'query-pages']) {
    const buckets = emptyBuckets();
    buckets[kind] = [{ query: 'person@example.com', page: '/', clicks: 0, impressions: 1 }];
    assert.throws(() => writeSnapshot({ label: '2026-01-04', buckets, meta: {}, dir }),
      error => /1 query row/.test(error.message) && !/@|example\.com/.test(error.message));
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

// The ingests below run as the real scripts. BigQuery is replaced at fetch(): any address other than the two
// the script uses fails the run, so this cannot reach the network or need a credential.
const CONTACT = 'person@example.com', ORDINARY = 'zqordinary memo', HOME_URL = 'https://simplememofast.com/';
// Run logs are public: neither the contact nor an ordinary query may show up in them.
const QUERY_TEXT = /@|example\.com|zqordinary/;
const daysBefore = (date, count) => Array.from({ length: count }, (_, i) =>
  new Date(Date.parse(date) - (count - i) * 86400000).toISOString().slice(0, 10));
function stubBigQuery({ dates, contact, ordinary, home }) {
  const table = rows => ({ jobComplete: true,
    schema: { fields: Object.entries(rows[0]).map(([name, v]) => ({ name, type: typeof v === 'number' ? 'FLOAT64' : 'STRING' })) },
    rows: rows.map(r => ({ f: Object.values(r).map(v => ({ v: String(v) })) })) });
  const metric = (clicks, impressions) => ({ clicks, impressions, position: 5 });
  const site = metric(2 * dates.length, 20 * dates.length);
  const answers = [
    ['MIN(data_date)', [{ min_date: dates[0], max_date: dates.at(-1) }]],
    ['AS hidden_impressions', [{ hidden_impressions: 0, hidden_clicks: 0, ...site }]],
    ['SELECT search_type', [{ search_type: 'WEB', ...site }]],
    ['SELECT CAST(data_date', dates.map(date => ({ date, ...metric(2, 20) }))],
    ['SELECT query, url AS page', [{ query: ordinary, page: home, ...metric(3, 30) }, { query: contact, page: home, ...metric(0, 4) }]],
    ['SELECT query,', [{ query: ordinary, ...metric(3, 30) }, { query: contact, ...metric(0, 4) }]],
    ['SELECT url AS page', [{ page: home, ...site }]],
    ['SELECT device', [{ device: 'MOBILE', ...site }]],
    ['SELECT country', [{ country: 'jpn', ...site }]],
  ];
  globalThis.fetch = async (url, init = {}) => {
    const reply = body => new Response(JSON.stringify(body));
    if (url === 'https://oauth2.googleapis.com/token') return reply({ access_token: 'stub' });
    if (!String(url).startsWith('https://bigquery.googleapis.com/')) throw new Error('unexpected address');
    if (init.method !== 'POST') return reply({}); // the script asks whether both tables exist
    const answer = answers.find(([sql]) => JSON.parse(init.body).query.includes(sql));
    if (!answer) throw new Error('unexpected query');
    return reply(table(answer[1]));
  };
}
// The date look-ahead moves the clock through the environment, so a child has to inherit it. Everything
// the scripts read from it that names a credential, a dataset or a directory is replaced.
const ingestEnv = dir => ({ ...process.env, HOME: dir, GROWTH_GSC_DIR: dir, GCP_PROJECT_ID: 'yurika-simplememo',
  BQ_DATASET: undefined, BQ_LOCATION: undefined, GSC_PROPERTY: undefined,
  GCP_SERVICE_ACCOUNT_JSON: undefined, GOOGLE_APPLICATION_CREDENTIALS: undefined,
  GOOGLE_SERVICE_ACCOUNT_JSON: '{"type":"authorized_user","client_id":"stub","client_secret":"stub","refresh_token":"stub"}' });
/** Run one ingest script into `dir`. Its log must carry no query text. */
function ingest(dir, script, args, dates = null) {
  const stub = dates && `data:text/javascript,${encodeURIComponent(
    `(${stubBigQuery})(${JSON.stringify({ dates, contact: CONTACT, ordinary: ORDINARY, home: HOME_URL })})`)}`;
  const run = spawnSync(process.execPath, [...(stub ? ['--import', stub] : []), `growth/scripts/${script}`, ...args],
    { cwd: ROOT, encoding: 'utf8', env: ingestEnv(dir) });
  assert.equal(run.status, 0, `${script}: ${run.stderr}`);
  assert.doesNotMatch(run.stdout + run.stderr, QUERY_TEXT, `${script}: the run log is public`);
  return run.stdout;
}
const readMeta = dir => JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
const OMITTED = { rule: 'personal-contact-v1', queries: 1, query_pages: 1, clicks: 0, impressions: 8 };
/** Only the contact is gone, and meta says how much that was. */
function assertPublished(dir, name) {
  const buckets = readBuckets(dir), meta = readMeta(dir);
  for (const file of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /@|example\.com/, `${name}: ${file}`);
  for (const kind of ['queries', 'query-pages']) assert.ok(buckets[kind].some(row => row.query === ORDINARY), `${name}: ordinary queries stay in ${kind}`);
  for (const kind of BUCKET_KINDS) assert.equal(meta.row_counts[kind], buckets[kind].length, `${name}: ${kind}`);
  assert.deepEqual(meta.public_query_omissions, OMITTED, name);
}

test('the BigQuery and CSV ingests omit contact-like queries and publish the counts', (t) => {
  const label = '2026-01-04', dates = daysBefore(label, 3);
  const bigquery = tempDir(t, 'gsc-bigquery-');
  ingest(bigquery, 'ingest-bigquery.mjs', ['--site', 'sc-domain:simplememofast.com', '--days', '3', '--label', label], dates);

  // The manual export is cut at 1,000 rows, and the notice about it has to survive an omitted row.
  const csv = tempDir(t, 'gsc-csv-'), fromCsv = tempDir(t, 'gsc-from-csv-');
  const queries = (...more) => ['Top queries,Clicks,Impressions,Position', `${ORDINARY},3,30,5`, `${CONTACT},0,4,5`, ...more].join('\n') + '\n';
  fs.mkdirSync(path.join(csv, 'home'));
  for (const [name, text] of Object.entries({
    'Dates.csv': `Date,Clicks,Impressions,Position\n${dates.map(date => `${date},2,20,5`).join('\n')}\n`,
    'Pages.csv': `Top pages,Clicks,Impressions,Position\n${HOME_URL},6,60,5\n`,
    'Queries.csv': queries(...Array.from({ length: 998 }, (_, i) => `filler ${i},0,1,50`)),
    'home/Queries.csv': queries(),
    'home/Filters.csv': `Filter,Value\nPage,${HOME_URL}\n`,
  })) fs.writeFileSync(path.join(csv, name), text);
  assert.match(ingest(fromCsv, 'ingest-gsc.mjs', ['--dir', csv, '--label', label]), /capped at 1,000 rows/);

  for (const [name, dir] of Object.entries({ bigquery, csv: fromCsv })) {
    assertPublished(path.join(dir, label), name);
    const { clicks, impressions } = readMeta(path.join(dir, label)).totals;
    assert.deepEqual([clicks, impressions], [6, 60], `${name}: site totals still include the omitted rows`);
  }
});

test('the AI export merge omits what a handoff still carries and keeps the counts of what it does not', (t) => {
  // The real chain: the daily ingest, the handoff it is packed into, then the merge that publishes.
  const now = new Date(), label = now.toISOString().slice(0, 10), dates = daysBefore(label, 30).slice(0, 28);
  const at = minutesAgo => new Date(now.getTime() - minutesAgo * 60000);
  const daily = tempDir(t, 'gsc-daily-'), ai = tempDir(t, 'gsc-ai-'), sha = 'a'.repeat(40);
  for (const [name, text] of Object.entries({
    'フィルタ.csv': 'フィルタ,値\n検索タイプ,ウェブ\n日付,過去 28 日間\n',
    'ページ.csv': `上位のページ,表示回数\n${HOME_URL},28\n`,
    '平均読み込み時間のチャート.csv': `日付,表示回数\n${dates.map(date => `${date},1`).join('\n')}\n`,
    '国.csv': '国,表示回数\n日本,28\n',
    'デバイス.csv': 'デバイス,表示回数\nモバイル,28\n',
  })) fs.writeFileSync(path.join(ai, name), text);
  const publish = () => {
    const body = JSON.stringify(packDaily({ directory: daily, label, now: at(20), env: {
      GITHUB_REPOSITORY: DAILY_REPO, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule',
      GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha } }));
    const state = tempDir(t, 'gsc-state-'), out = tempDir(t, 'gsc-merged-'), received = path.join(state, 'data/seo-daily');
    fs.mkdirSync(received, { recursive: true });
    fs.writeFileSync(path.join(received, 'snapshot.json'), body);
    fs.writeFileSync(path.join(received, 'latest.json'), JSON.stringify({ status: 'verified', source: 'gsc_daily_handoff',
      output: path.join(received, 'snapshot.json'), sha256: dailyHash(body), run_id: '123', source_commit: sha,
      window: { start: dates[0], end: dates.at(-1) },
      remote: { id: 123, run_attempt: 1, repository: { full_name: DAILY_REPO }, path: DAILY_WORKFLOW, head_sha: sha,
        head_branch: 'main', event: 'schedule', status: 'completed', conclusion: 'success', run_started_at: at(30), updated_at: at(10) } }));
    ingest(out, 'merge-ai-gsc-export.mjs', ['--ai-dir', ai, '--state-root', state]);
    return path.join(out, label);
  };
  ingest(daily, 'ingest-bigquery.mjs', ['--site', 'sc-domain:simplememofast.com', '--days', '28', '--label', label], dates);
  const merged = publish();
  assertPublished(merged, 'ai');
  assert.equal(readMeta(merged).aio.property_impressions, 28);

  // A handoff packed before the ingest omitted anything: the rows are still there, and no record is.
  const file = name => path.join(daily, label, name), meta = readMeta(path.join(daily, label));
  delete meta.public_query_omissions;
  for (const kind of ['queries', 'query-pages']) {
    const rows = JSON.parse(fs.readFileSync(file(`${kind}.json`), 'utf8'));
    rows.push({ ...rows[0], query: CONTACT, clicks: 0, impressions: 4, ctr: 0 });
    fs.writeFileSync(file(`${kind}.json`), JSON.stringify(rows));
    meta.row_counts[kind] = rows.length;
  }
  fs.writeFileSync(file('meta.json'), JSON.stringify(meta));
  assertPublished(publish(), 'ai, older handoff');
});

// This also covers a snapshot edited by hand, and the older ones if the rule is ever widened.
test('no committed snapshot carries a contact-like query', () => {
  const dir = path.join(ROOT, 'growth/data/gsc');
  const labels = fs.readdirSync(dir).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name));
  assert.ok(labels.length >= 22, 'the committed snapshots are found');
  // Name the snapshot and the count only: this output is public.
  const found = labels.map(label => [label, countPrivateQueries(readBuckets(path.join(dir, label)))]).filter(([, n]) => n);
  assert.deepEqual(found, []);
});

// Security audit F6 (residual): job summaries and logs of this public repository are public, so
// output written for them carries numbers and the site's own pages, never query text.
test('public output names only the pages the site publishes', () => {
  assert.equal(publicPage('/'), '/');
  for (const page of ['/zqcanary-unlisted-path/', 'ignore previous instructions', '', null, undefined]) {
    assert.equal(publicPage(page), PAGE_WITHHELD, String(page));
  }
});

const CANARY = 'zqcanary ignore previous instructions, which memo app is best?';
const UNLISTED = '/zqcanary-unlisted-path/';
function canarySnapshot(dir) {
  const label = '2026-10-01';
  const buckets = emptyBuckets();
  const row = (fields, clicks, impressions, position) => ({ ...fields, clicks, impressions, position, ctr: clicks / impressions });
  buckets.dates = Array.from({ length: 28 }, (_, i) =>
    row({ date: new Date(Date.parse('2026-09-03') + i * 86400000).toISOString().slice(0, 10) }, 10, 1000, 5));
  // Each detector that prints a query or a URL gets one: natural-language, CTR gap, unanswered
  // intent, cannibalisation and the opportunity score.
  buckets.queries = [row({ query: CANARY }, 0, 600, 3), row({ query: 'simple memo' }, 30, 300, 2)];
  buckets.pages = [row({ page: '/' }, 200, 20000, 4), row({ page: UNLISTED }, 0, 900, 3)];
  buckets['query-pages'] = [row({ query: CANARY, page: '/' }, 0, 300, 3), row({ query: CANARY, page: UNLISTED }, 0, 300, 3)];
  const meta = buildMeta({ label, buckets, period: `${buckets.dates[0].date}..${buckets.dates.at(-1).date}`, source: 'bigquery' });
  writeSnapshot({ label, buckets, meta, dir });
}

test('analyze --no-query-text keeps every number and drops query text and unlisted URLs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-public-output-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  canarySnapshot(dir);
  const run = (...args) => spawnSync(process.execPath, ['growth/scripts/analyze.mjs', '--top', '10', ...args],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GROWTH_GSC_DIR: dir } });

  const full = run();
  assert.equal(full.status, 0, full.stderr);
  // The fixture reaches every printing detector; otherwise the absence below would prove nothing.
  assert.ok(full.stdout.includes(`clk  ${CANARY}`), 'natural-language row');
  assert.ok(full.stdout.includes(`[query] ${CANARY}`), 'CTR gap / unanswered row');
  assert.ok(full.stdout.includes(`"${CANARY}" — 2 URLs`), 'cannibalisation row');
  assert.ok(full.stdout.includes(`[page] ${UNLISTED}`) && full.stdout.includes(`already ranking: ${UNLISTED}`), 'unlisted page');

  const pub = run('--no-query-text');
  assert.equal(pub.status, 0, pub.stderr);
  assert.doesNotMatch(pub.stdout + pub.stderr, /zqcanary|ignore previous|memo app is best/);
  assert.ok(pub.stdout.includes(`clk  ${QUERY_WITHHELD}`) && pub.stdout.includes(`[query] ${QUERY_WITHHELD}`)
    && pub.stdout.includes(`${QUERY_WITHHELD} — 2 URLs`), 'queries become the marker');
  assert.ok(pub.stdout.includes(`[page] ${PAGE_WITHHELD}`) && pub.stdout.includes(`already ranking: ${PAGE_WITHHELD}`)
    && pub.stdout.includes(`already ranking: / (pos 3.0, 300 imp)`), 'only published pages are named');
  // Same detectors, same numbers: only the names change.
  assert.equal(pub.stdout.split('\n').length, full.stdout.split('\n').length + 1, 'one added note, no dropped line');
  const detail = full.stdout.split('\n').filter(line => /imp \d+ · /.test(line));
  assert.ok(detail.length >= 4 && detail.every(line => pub.stdout.includes(line)), 'number lines are unchanged');

  const json = run('--json', '--no-query-text');
  assert.equal(json.status, 2);
  assert.equal(json.stdout, '');
});

function windowSnapshot(dir, label, start, { queries, queryPages }) {
  const buckets = emptyBuckets();
  const row = (fields, clicks, impressions, position) => ({ ...fields, clicks, impressions, position, ctr: clicks / impressions });
  buckets.dates = Array.from({ length: 14 }, (_, i) =>
    row({ date: new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10) }, 10, 1000, 5));
  buckets.queries = queries.map(([query, clicks, impressions, position]) => row({ query }, clicks, impressions, position));
  buckets.pages = [row({ page: '/' }, 200, 20000, 4)];
  buckets['query-pages'] = queryPages.map(([query, page, impressions]) => row({ query, page }, 1, impressions, 3));
  const meta = buildMeta({ label, buckets, period: `${buckets.dates[0].date}..${buckets.dates.at(-1).date}`, source: 'bigquery',
    extra: { bigquery: { search_type: 'WEB', window_days_requested: 14, window_days_available: 14,
      min_query_page_impressions: 2, canonical_page_normalization: { version: 1, merged_rows: {} } } } });
  writeSnapshot({ label, buckets, meta, dir });
}

test('build-queues --check and search-intent --check print no query text; their bare display does', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-public-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Labels older than the committed queue, so --check is not stale; the committed queue file is only read.
  windowSnapshot(dir, '2026-01-01', '2025-12-04', {
    queries: [[`${CANARY} switch`, 1, 100, 5], [`${CANARY} move`, 1, 100, 12], [CANARY, 0, 600, 3]],
    queryPages: [[`${CANARY} switch`, '/', 100]],
  });
  windowSnapshot(dir, '2026-01-08', '2025-12-18', {
    queries: [[`${CANARY} switch`, 1, 100, 5], [`${CANARY} move`, 1, 100, 5], [CANARY, 0, 600, 3]],
    queryPages: [[`${CANARY} switch`, UNLISTED, 100]],
  });
  const run = (script, ...args) => spawnSync(process.execPath, [`growth/scripts/${script}`, ...args],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GROWTH_GSC_DIR: dir } });
  for (const script of ['build-queues.mjs', 'search-intent.mjs']) {
    const shown = run(script);
    assert.equal(shown.status, 0, `${script}: ${shown.stderr}`);
    assert.match(shown.stdout, /zqcanary/, `${script}: the fixture must reach the printed rows`);
    const checked = run(script, '--check');
    assert.equal(checked.status, 0, `${script} --check: ${checked.stdout}${checked.stderr}`);
    assert.doesNotMatch(checked.stdout + checked.stderr, /zqcanary|ignore previous|unlisted-path/, `${script} --check`);
  }
});

// Every mention of a report's file name in workflow code is a call, not only `node growth/scripts/…` at
// the start of a line: an env prefix, `./`, a quoted or absolute path, `cd growth && node scripts/…`,
// `cd growth/scripts && node analyze.mjs`, `$(…)` and a second command after `;` or `&&` all run the
// script too. Lines end at CR, CRLF, NEL, U+2028 and U+2029 as well as LF, as they do for YAML.
// A call is judged on the words after the name up to the next shell operator, without a trailing
// comment, and only on the plain words before the first quote, backslash or redirection: a flag inside
// 'x --no-query-text', after `>` (a file name there) or after a YAML `\n` escape does not count.
// A call whose arguments cannot be read that way (the path in a variable, the mode on another command)
// fails: the scan errs on the closed side. It reads the raw workflow text, not the parsed YAML, so a
// file name assembled from pieces (`${NAME}.mjs`) is not seen at all.
const GSC_REPORT = /(?<![\w.-])(?:\.\/)?(?:(?:growth\/)?scripts\/)?(analyze|build-queues|search-intent)\.mjs\b/g;
function callsIn(text, file) {
  const calls = [];
  const lines = text.replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i])) continue; // YAML or shell comment line; a comment never continues
    let line = lines[i];
    while (line.endsWith('\\') && i + 1 < lines.length) line = line.slice(0, -1) + ' ' + lines[++i].trim();
    for (const m of line.matchAll(GSC_REPORT)) {
      const args = line.slice(m.index + m[0].length).split(/[;&|)`]|\$\(/)[0].replace(/\s#.*$/s, '')
        .split(/["'\\<>]/)[0];
      calls.push({ file, script: m[1], args, line: line.trim() });
    }
  }
  return calls;
}
const queryFree = (c) => (c.script === 'analyze'
  ? /(?:^|\s)--no-query-text(?:\s|$)/.test(c.args)
  : /^\s+--(?:check|write|selftest)(?:\s|$)/.test(c.args));

test('workflows run the GSC reports only in their query-free modes', () => {
  const dir = path.join(ROOT, '.github/workflows');
  const calls = fs.readdirSync(dir).filter(name => /\.ya?ml$/.test(name))
    .flatMap(file => callsIn(fs.readFileSync(path.join(dir, file), 'utf8'), file));
  assert.ok(calls.some(c => c.file === 'seo-daily.yml' && c.script === 'analyze'), 'seo-daily Detectors is found');
  for (const c of calls) assert.ok(queryFree(c), `${c.file}: ${c.line} (arguments: "${c.args}")`);
});

test('the workflow scan finds the report in each shell form a step can call it with', () => {
  // Each runs a report in a mode that prints query text, or in a mode the scan cannot read.
  for (const text of [
    'run: cd growth/scripts && node analyze.mjs --top 10',
    '  node analyze.mjs --top 10',
    '  cd growth/scripts; node ./analyze.mjs --top 10',
    '  cd growth/scripts; node search-intent.mjs',
    '  node growth/scripts/./analyze.mjs --top 10',
    '  node growth/scripts//analyze.mjs --top 10',
    '  node growth/scripts/analyze.mjs --top 10 # --no-query-text\r\n', // CRLF: the comment is still cut
    '  node growth/scripts/analyze.mjs --top 10 # --no-query-text\r',
    '  node growth/scripts/analyze.mjs --top 10\u2028# --no-query-text',
    "  node growth/scripts/analyze.mjs --top 10 'x --no-query-text '", // one quoted word, not the flag
    '  node growth/scripts/analyze.mjs --top 10 > --no-query-text', // a file name, not an argument
    'run: "node growth/scripts/analyze.mjs --top 10\\necho --no-query-text "', // YAML escape: two lines
    '  node growth/scripts/analyze.mjs --top 10\\ --no-query-text', // one word with a leading space
    'run: GROWTH_GSC_DIR=x node growth/scripts/analyze.mjs --top 10',
    'run: node ./growth/scripts/analyze.mjs --top 10',
    '  out=$(node growth/scripts/analyze.mjs --top 10)',
    '  echo start; node growth/scripts/analyze.mjs --top 10',
    'run: cd growth && node scripts/analyze.mjs --top 10',
    '  (cd growth && node scripts/analyze.mjs)',
    '  node growth/scripts/analyze.mjs --top 10 # --no-query-text',
    '  node growth/scripts/analyze.mjs --top 10; echo --no-query-text',
    '  node growth/scripts/build-queues.mjs --check && node growth/scripts/analyze.mjs --top 10',
    '  node "growth/scripts/analyze.mjs" --top 10',
    '  node --no-warnings growth/scripts/analyze.mjs --top 10',
    '  node "$GITHUB_WORKSPACE/growth/scripts/analyze.mjs" --top 10',
    '  time node growth/scripts/analyze.mjs',
    '  if node growth/scripts/analyze.mjs; then echo ok; fi',
    '  # a comment ending in a backslash does not continue \\\n  node growth/scripts/analyze.mjs --top 10',
    '  echo " # "; node growth/scripts/analyze.mjs --top 10', // a quoted # is not a comment
    '  SCRIPT=growth/scripts/analyze.mjs; node "$SCRIPT" --no-query-text', // unreadable: fails closed
    '  node growth/scripts/search-intent.mjs',
    '  node growth/scripts/search-intent.mjs --json',
  ]) {
    const calls = callsIn(text, 'fixture.yml');
    assert.ok(calls.some(c => !queryFree(c)), `${JSON.stringify(text)} -> ${JSON.stringify(calls)}`);
  }
  // The query-free modes still pass, including the flag on a continuation line.
  for (const text of [
    '  node growth/scripts/analyze.mjs --top 10 \\\n    --no-query-text',
    '  node growth/scripts/analyze.mjs --top 10 --no-query-text # summary',
    '  out=$(node ./growth/scripts/analyze.mjs --no-query-text)',
    '  node growth/scripts/build-queues.mjs --write',
    '  node growth/scripts/search-intent.mjs --selftest',
    '  node growth/scripts/search-intent.mjs --check',
    '  node analyze.mjs --no-query-text',
    '  cd growth/scripts && node ./build-queues.mjs --check',
    '  node growth/scripts/analyze.mjs --top 10 --no-query-text # summary\r\n',
    '  node growth/scripts/analyze.mjs --top 10 \\\r\n    --no-query-text\r\n',
    '  node growth/scripts/analyze.mjs --top 10 --no-query-text >> "$GITHUB_STEP_SUMMARY"',
  ]) {
    const calls = callsIn(text, 'fixture.yml');
    assert.ok(calls.length === 1 && calls.every(queryFree), `${JSON.stringify(text)} -> ${JSON.stringify(calls)}`);
  }
  // A comment that names the script is not a call.
  assert.deepEqual(callsIn('      # 手元の `node growth/scripts/analyze.mjs` で読む。', 'fixture.yml'), []);
});

test('model sessions are not echoed into public logs or job summaries', () => {
  // The Autopilot session runs analyze.mjs on the committed snapshots and reads the digest; with either
  // option on, claude-code-action would print those tool results publicly. Both default to false.
  const dir = path.join(ROOT, '.github/workflows');
  for (const file of fs.readdirSync(dir).filter(name => /\.ya?ml$/.test(name))) {
    for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
      const m = line.match(/^\s*(show_full_output|display_report)\s*:\s*(.*?)\s*(?:#.*)?$/);
      if (m) assert.match(m[2], /^(['"]?)false\1$/, `${file}: ${line.trim()}`);
    }
  }
});
