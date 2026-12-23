#!/usr/bin/env node
// 登録状態の検査（.github/workflows/index-status.yml）の手順。読み方と止め方は docs/ops/index-status.md。
//   gate     停止スイッチと前回の記録。GitHub のトークンだけを持つ段で動く（読むだけ）
//   inspect  検査と報告。Google の鍵だけを持つ段で動く
//   show     受け手の鍵がある Mac で、最新のページごとの結果を表示する（--out <file> でファイルへ）
// ログ・サマリ・Issue に出すのは件数と固定の語だけ。例外の文は出さない（bigquery.mjs の文にはアドレスが入る）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as bq from '../lib/bigquery.mjs';
import { seal, unseal } from '../lib/analytics-envelope.mjs';
import { RECIPIENT_SPKI_SHA256 } from '../lib/acquisition-handoff.mjs';
import { padToBucket } from './export-analytics.mjs';
import { createClient, summarizeSitemaps } from '../lib/index-status-api.mjs';
import { heldPages, readFacts, readPages, shownPages } from '../lib/index-status-site.mjs';
import { DETAIL_FILE, LIMITS, ORIGIN, REPO, STATE_FILE, SUMMARY_FILE, WORKFLOW, appendHistory, decodeState, encodeState,
  jstDay, keepEvents, lastWeek, needsRecheck, openState, publicReport, quotaDay, renderDetail, renderPublic, reviewList, routeStop,
  sealState, selectTargets, settle, stateKey, whyText } from '../lib/index-status.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_FILE = 'public.md';
const SIZE_LIMIT = 20 * 1024 ** 2;
const DETAIL_UNIT = 1024 ** 2; // 成果物の大きさから中身を推せないよう、この単位にそろえる
const TIME_LIMIT = 25 * 60_000; // ワークフローの段の上限（35分）より短くし、途中まででも記録を残す
const RECIPIENT_KEY = path.join(os.homedir(), '.local/share/simplememo-analytics/keys/recipient-private.pem');
const fail = code => Object.assign(new Error(code), { code });
const safeCode = error => (/^[a-z][a-z_]{2,40}$/.test(error?.code ?? '') ? error.code : 'unexpected');
const gh = args => execFileSync('gh', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe'] });

// ---- 前回の記録 ----

const EVENTS = ['schedule', 'workflow_dispatch'];
export function acceptedRun(run) {
  return run?.repository?.full_name === REPO && run.head_repository?.full_name === REPO && run.path === WORKFLOW
    && run.head_branch === 'main' && run.status === 'completed' && EVENTS.includes(run.event)
    && Number.isSafeInteger(run.id) && run.id > 0 && /^[a-f0-9]{40}$/.test(run.head_sha ?? '');
}

/** 記録を残した一番新しい実行。結論は問わない（一部だけの日も記録は正しい）。一覧が読めないときは「無い」にしない。 */
export function findRecord({ gh: run = gh, self = null } = {}) {
  const json = args => { try { return JSON.parse(run(args)); } catch { throw fail('github_unreadable'); } };
  // 起動の種類ごとに読む。まとめて読むと、fork の main から出た PR の実行が先頭の100件を埋め、記録が「無い」ことになる。
  const listed = EVENTS.flatMap(event => {
    const list = json(['api', `repos/${REPO}/actions/workflows/${path.posix.basename(WORKFLOW)}/runs?branch=main&status=completed&event=${event}&per_page=100`]);
    if (!Number.isSafeInteger(list?.total_count) || !Array.isArray(list.workflow_runs)) throw fail('github_unreadable');
    return list.workflow_runs.filter(acceptedRun);
  });
  // 同じ実行のやり直しでは、前の試行が残した記録も候補に入れる。
  const runs = [...(self && self.attempt > 1 ? [{ id: self.id, head_sha: self.sha }] : []), ...listed].sort((a, b) => b.id - a.id);
  for (const candidate of runs) {
    const listing = json(['api', `repos/${REPO}/actions/runs/${candidate.id}/artifacts?per_page=100`]);
    if (!Array.isArray(listing?.artifacts) || listing.total_count !== listing.artifacts.length) throw fail('github_unreadable');
    const pattern = new RegExp(`^index-status-${candidate.id}-([1-9]\\d*)$`);
    const found = listing.artifacts.filter(a => !a?.expired && pattern.test(a?.name ?? ''))
      .map(a => ({ id: candidate.id, sha: candidate.head_sha, attempt: Number(pattern.exec(a.name)[1]), name: a.name, size: a.size_in_bytes }))
      .sort((a, b) => b.attempt - a.attempt)[0];
    if (!found) continue;
    if (!Number.isSafeInteger(found.size) || found.size > SIZE_LIMIT) throw fail('record_invalid');
    return found;
  }
  return null;
}

/** 新しい空のフォルダへ取り、1つのファイルだけを返す。 */
export function downloadRecord(record, file, { gh: run = gh, dir }) {
  const target = fs.mkdtempSync(path.join(dir, 'download-'));
  try { run(['run', 'download', String(record.id), '--repo', REPO, '--name', record.name, '--dir', target]); } catch { throw fail('github_unreadable'); }
  const full = path.join(target, file), stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > SIZE_LIMIT) throw fail('record_invalid');
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

// ---- gate ----

export function gate({ env = process.env, dir, stopDoc, gh: run = gh } = {}) {
  if (env.GITHUB_REPOSITORY !== REPO || env.GITHUB_REF !== 'refs/heads/main') throw fail('invalid_runtime');
  const mode = env.INDEX_STATUS_MODE;
  if (!['run', 'probe'].includes(mode)) throw fail('invalid_mode');
  const stop = routeStop(stopDoc ?? JSON.parse(fs.readFileSync(path.join(ROOT, 'data/emergency-stop.json'), 'utf8')));
  if (stop.stopped) return { run: false, mode, previous: 'none', note: `stopped scope=${stop.scope}` };
  if (mode === 'probe') return { run: true, mode, previous: 'none', note: 'probe' };
  const self = { id: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT), sha: env.GITHUB_SHA };
  const record = findRecord({ gh: run, self });
  // 古い回を後からやり直しても、新しい回の記録は巻き戻さない。
  if (record?.id > self.id) throw fail('newer_record');
  if (record) {
    const envelope = downloadRecord(record, STATE_FILE, { gh: run, dir });
    fs.writeFileSync(path.join(dir, 'previous.json'), JSON.stringify({ record, envelope }));
  }
  return { run: true, mode, previous: record ? 'found' : 'none', note: record ? `previous run=${record.id}` : 'no previous record' };
}

// ---- inspect ----

function readPrevious({ dir, previous, key }) {
  if (previous === 'none') return null;
  if (previous !== 'found') throw fail('invalid_runtime');
  let stored;
  try { stored = JSON.parse(fs.readFileSync(path.join(dir, 'previous.json'), 'utf8')); } catch { throw fail('state_invalid'); }
  const state = decodeState(openState(stored.envelope, key));
  const { record } = stored;
  if (state.run?.id !== record.id || state.run.attempt !== record.attempt || state.run.sha !== record.sha) throw fail('state_invalid');
  return state;
}

function sealDetail(payload, publicKeyBase64, recipient) {
  try {
    const envelope = seal(padToBucket(payload, DETAIL_UNIT), Buffer.from(publicKeyBase64 ?? '', 'base64').toString('utf8'));
    return envelope.recipient_sha256 === recipient ? envelope : null;
  } catch { return null; }
}

/** 緑で終えてよい回。多く外れた後の続きの日は、見出しだけ「要確認」のままにし、同じことで毎朝赤くしない。 */
export const isFine = ({ status, code }) => ['ok', 'access_pending'].includes(status) || code === 'mass_after';
/** 実行を赤くするか。何も読まずに終わった回（report が無い）は緑。ただし、赤い回のやり直し（last が前の試行の結果）を緑に見せない。 */
export const isRed = ({ report, last }) => !isFine(report ?? last ?? { status: 'ok' });

/** 1回の検査。書き出しは writeOut() にまとめて渡す（途中で落ちたときに半端な記録を残さない）。 */
export async function inspect({ env = process.env, now = new Date(), dir, api = bq, clientOptions = {}, recipient = RECIPIENT_SPKI_SHA256,
  site = { readPages, shownPages, readFacts, heldPages } }) {
  const today = jstDay(now), quota = quotaDay(now);
  const run = { id: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT), sha: env.GITHUB_SHA };
  const base = { now, run: { planned: 0, ok: 0, failed: 0, unconfirmed: 0, skipped: 0, calls: 0 }, review: null, sitemaps: null };
  const report = (status, code, state, extra = {}) => publicReport({ ...base, status, code, pages: [],
    rows: state?.rows ?? new Map(), events: state?.events ?? [], history: state?.history ?? [], ...extra });

  let credentials, state = null, rebuilt = null;
  try { credentials = api.loadServiceAccount(); } catch { return { report: report('failed', 'credential_unavailable', null) }; }
  const key = stateKey(credentials);
  try { state = readPrevious({ dir, previous: env.INDEX_STATUS_PREVIOUS, key }); }
  catch (error) {
    if (safeCode(error) !== 'state_key_changed') return { report: report('failed', 'state_invalid', null) };
    rebuilt = 'key_changed';
  }

  const used = state?.calls?.day === quota ? state.calls.count : 0;
  // 1日の分を使い切った後の再実行。何も読まずに終わり、前の報告と記録を残す（空の回で「正常」に書き換えない）。
  if (used >= LIMITS.daily) return { report: null, last: state.run.id === run.id ? state.last : null };

  const pages = site.readPages(), shown = site.shownPages();
  for (const page of pages) page.shown = shown.has(page.path);
  const client = createClient({ api, used, deadline: Date.now() + TIME_LIMIT, ...clientOptions });
  try { await client.permission(); }
  catch (error) {
    const code = safeCode(error);
    // 一度も検査できたことが無いうちの「権限なし」は、設定待ちであって故障ではない。基準ができた後なら故障。
    const pending = !state && !rebuilt && ['api_disabled', 'permission_denied'].includes(code);
    return { report: report(pending ? 'access_pending' : 'failed', code, state, { pages }) };
  }

  let sitemaps = null; // 一覧は表に出すだけ。読めなくても検査は続ける（続けられない理由なら、検査の側で止まる）
  try { sitemaps = summarizeSitemaps(await client.sitemaps(), pages); } catch { /* 表に「読めなかった」と出す */ }

  const facts = site.readFacts(pages);
  for (const page of pages) page.pub = facts.get(page.path).pub;
  for (const [page, fact] of facts) fact.shown = shown.has(page);
  const previousRows = state?.rows ?? new Map(), byPath = new Map(pages.map(p => [p.path, p]));
  const { targets, wanted } = selectTargets({ pages, rows: previousRows, today, room: LIMITS.daily - used });
  const { results, stop } = await client.inspectAll(targets.map(p => byPath.get(p)));
  // 見直しの枠は「外れた」を先に使う。いつも読めないページで止まった日（unstable）も、見直しはする。
  const gone = ([, seen]) => Number(seen.cls !== 'indexed');
  const doubtful = [...results].filter(([p, seen]) => previousRows.has(p) && needsRecheck(previousRows.get(p), seen))
    .sort((a, b) => gone(b) - gone(a)).map(([p]) => byPath.get(p));
  const again = (stop && stop !== 'unstable') || !doubtful.length ? { results: new Map() } : await client.inspectAll(doubtful.slice(0, LIMITS.recheck));

  const past = keepEvents(state?.events ?? [], today), lately = lastWeek(past, today).filter(e => e.k.includes('lost')).length;
  const done = settle({ rows: previousRows, pages, results, rechecks: again.results, today, mass: state?.mass ?? null,
    waiting: state?.waiting ?? false, lately });
  const events = [...past, ...done.events];
  // 1ページも読めなかった日は、推移に載せない（前の日の数を、その日に測ったことにしない）。
  const history = done.run.ok ? appendHistory(state?.history ?? [], done.rows, today) : state?.history ?? [];
  let review = null;
  try { review = reviewList({ rows: done.rows, facts, held: site.heldPages(today), today }); } catch { /* 下で holds_unreadable にする */ }

  const planned = targets.length, counts = { planned, ok: done.run.ok, failed: done.run.failed, unconfirmed: done.run.unconfirmed,
    skipped: planned - results.size, calls: client.calls, why: {} };
  for (const seen of results.values()) if (!seen.ok) counts.why[seen.why] = (counts.why[seen.why] ?? 0) + 1;
  const detail = { status: 'ok', code: null }, set = (status, code) => Object.assign(detail, { status, code });
  // 読めた割合は、その日の全部の回を合わせて見る。同じ日の再実行には、読めなかったページばかりが残る。
  const read = [...done.rows.values()].filter(r => r.checked === today || r.pend === today).length, missed = planned - counts.ok;
  if (missed && !counts.ok && !read) set('failed', stop ?? 'low_success');
  else if (['waiting', 'confirmed'].includes(done.alarm)) set('mass_loss', `mass_${done.alarm}`);
  else if (read < (read + missed) * LIMITS.okRate) set('partial', stop ?? 'low_success');
  else if (!review) set('partial', 'holds_unreadable');
  else if (done.alarm) set('mass_loss', 'mass_after');
  const build = () => publicReport({ ...base, ...detail, run: { ...counts, wanted }, rows: done.rows, pages, events, history, review,
    sitemaps, rebuilt, mass: done.mass });
  const all = [...done.rows.values()], held = all.filter(r => r.pend), stuck = all.filter(r => r.fails >= 3).sort((a, b) => b.fails - a.fails);
  const unknownTexts = [...new Set(all.filter(r => r.cls === 'other').map(r => r.cov))].sort();
  let sealed = sealDetail({ kind: 'index-status', run, markdown: renderDetail(build(), { pages, held, stuck, events, review, unknownTexts }),
    rows: all, events }, env.ANALYTICS_RECIPIENT_PUBLIC_KEY_BASE64, recipient);
  if (!sealed && isFine(detail)) set('partial', 'recipient_unavailable');
  const text = encodeState({ updated: now.toISOString(), run, calls: { day: quota, count: used + client.calls }, mass: done.mass,
    waiting: done.alarm === 'waiting', last: detail, events, history, rows: done.rows });
  return { report: build(), state: sealState(text, key), detail: sealed };
}

/** 記録・詳細・件数を一度に書く。state があるときだけ、ワークフローが成果物として残す。 */
function writeOut(out, { report, state, detail }) {
  fs.mkdirSync(out, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(out, name), text);
  write(SUMMARY_FILE, `${JSON.stringify(report, null, 1)}\n`);
  write(PUBLIC_FILE, renderPublic(report));
  if (detail) write(DETAIL_FILE, JSON.stringify(detail));
  if (state) write(STATE_FILE, JSON.stringify(state));
}

/** 書き出し・次の段への出力・要約・1行の記録。赤くするかもここで決める。 */
function conclude(result, { out, output }) {
  const red = isRed(result), level = red ? 'error' : 'notice';
  if (red) process.exitCode = 1;
  if (!result.report) return console.log(`::${level} title=Index status::1日の分は使い切っている。何も読まずに終わる${red ? `（前の試行の結果のまま: status=${result.last.status} code=${result.last.code}）` : ''}`);
  writeOut(out, result);
  output([['report', 'true'], ['state', Boolean(result.state)]]);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderPublic(result.report));
  const { status, code, run } = result.report;
  console.log(`::${level} title=Index status::status=${status} code=${code ?? 'none'} planned=${run.planned} ok=${run.ok} failed=${run.failed}${whyText(run)} skipped=${run.skipped} calls=${run.calls}`);
}

async function probe({ api = bq, clientOptions = {} } = {}) {
  const client = createClient({ api, ...clientOptions });
  const level = await client.permission();
  console.log(`::notice title=Index status probe::permission=${level}`); // この後の検査だけが断られたときに、どこまで通ったかを残す
  const sitemaps = await client.sitemaps(), begin = Date.now(), seen = await client.inspect(`${ORIGIN}/`);
  return `permission=${level} sitemaps=${sitemaps.length} inspect=${seen.ok ? 'ok' : seen.why} seconds=${((Date.now() - begin) / 1000).toFixed(1)}`;
}

// ---- show（Mac） ----

export function show({ gh: run = gh, keyFile = RECIPIENT_KEY, dir }) {
  const record = findRecord({ gh: run });
  if (!record) throw fail('no_record');
  if (!fs.existsSync(keyFile)) throw fail('recipient_key_missing');
  const payload = unseal(downloadRecord(record, DETAIL_FILE, { gh: run, dir }), fs.readFileSync(keyFile, 'utf8'));
  if (payload.kind !== 'index-status' || payload.run?.id !== record.id || payload.run.attempt !== record.attempt) throw fail('record_invalid');
  return payload.markdown;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [command, ...rest] = process.argv.slice(2);
  const output = pairs => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, pairs.map(([k, v]) => `${k}=${v}\n`).join('')); };
  const workDir = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'index-status');
  try {
    if (command === 'gate') {
      fs.mkdirSync(workDir, { recursive: true });
      const out = gate({ dir: workDir });
      output(['run', 'mode', 'previous'].map(k => [k, out[k]]));
      console.log(`::notice title=Index status gate::${out.note}`);
    } else if (command === 'inspect' && process.env.INDEX_STATUS_MODE === 'probe') {
      const line = await probe();
      console.log(`::notice title=Index status probe::${line}`);
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
    } else if (command === 'inspect') {
      conclude(await inspect({ dir: workDir }), { out: path.join(workDir, 'out'), output });
    } else if (command === 'show') {
      const target = rest[0] === '--out' ? path.resolve(rest[1] ?? '') : null;
      if (rest.length && (!target || rest.length !== 2)) throw fail('usage');
      if (target && !path.relative(ROOT, target).startsWith('..')) throw fail('out_inside_repository');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-status-'));
      try {
        const markdown = show({ dir });
        if (!target) console.log(markdown);
        else try { fs.writeFileSync(target, markdown, { mode: 0o600, flag: 'wx' }); }
        catch (error) { throw fail({ EEXIST: 'out_exists', ENOENT: 'out_folder_missing' }[error.code] ?? 'unexpected'); }
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    } else throw fail('usage');
  } catch (error) {
    console.error(`::error title=Index status::${safeCode(error)}`);
    // 想定外の例外は、文を出さずに場所だけ出す。
    if (safeCode(error) === 'unexpected') console.error(String(error?.stack ?? '').split('\n').filter(l => /^\s+at /.test(l)).slice(0, 4).join('\n').replaceAll(ROOT, '.'));
    process.exitCode = 1;
  }
}
