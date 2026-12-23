// 登録状態の検査の契約。通信はすべて偽物で、Google にも GitHub にも触らない。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unseal } from './analytics-envelope.mjs';
import { createClient, summarizeSitemaps } from './index-status-api.mjs';
import { LABEL, publishIssue } from './index-status-issue.mjs';
import { heldPages, readFacts, readPages } from './index-status-site.mjs';
import { LIMITS, ORIGIN, PROPERTY, REPO, RETENTION_DAYS, STOP_ROUTE, WORKFLOW, alertKey, alertText, blankRow, changeKinds, classify, daysBetween,
  decodeState, encodeState, jstDay, needsRecheck, openState, publicReport, quotaDay, renderDetail, renderPublic, reviewList, routeStop, sealState,
  selectTargets, settle, stateKey } from './index-status.mjs';
import { downloadRecord, findRecord, gate, inspect, isFine, isRed, show } from '../scripts/index-status.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readText = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-status-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const url = p => ORIGIN + p;
const answer = status => ({ inspectionResult: { indexStatusResult: status } });
const INDEXED = p => ({ verdict: 'PASS', coverageState: 'Submitted and indexed', googleCanonical: url(p), userCanonical: url(p),
  lastCrawlTime: '2026-12-20T01:02:03.123Z', referringUrls: ['https://third-party.example/secret'], indexingState: 'INDEXING_ALLOWED',
  robotsTxtState: 'ALLOWED', pageFetchState: 'SUCCESSFUL' });
const WAIT = (coverageState = 'Crawled - currently not indexed') => ({ verdict: 'NEUTRAL', coverageState });
const seenAs = (status, p = '/x/') => classify(answer(status), url(p));

// ---- 区分 ----

test('登録の有無は verdict だけで決め、文言は内訳にだけ使う', () => {
  assert.equal(seenAs(INDEXED('/x/')).cls, 'indexed');
  const renamed = seenAs({ ...INDEXED('/x/'), coverageState: 'A brand new label' });
  assert.deepEqual([renamed.cls, renamed.cov], ['indexed', null]);
  // 登録に残っていても robots.txt で拒否されていれば、件数は登録済みのまま、食い違いとして出す
  const blocked = seenAs({ ...INDEXED('/x/'), coverageState: 'Indexed, though blocked by robots.txt', robotsTxtState: 'DISALLOWED' });
  assert.deepEqual([blocked.cls, blocked.blocked, seenAs(INDEXED('/x/')).blocked], ['indexed', true, false]);
  // 文言が「登録済み」でも verdict が違えば登録済みにしない
  assert.equal(seenAs({ verdict: 'NEUTRAL', coverageState: 'Submitted and indexed' }).cls, 'other');
  assert.equal(seenAs(WAIT('Discovered – currently not indexed')).cls, 'discovered');
  assert.equal(seenAs(WAIT('Excluded by ‘noindex’ tag')).cls, 'noindex');
  assert.equal(seenAs({ verdict: 'FAIL', coverageState: 'new words', pageFetchState: 'NOT_FOUND' }).cls, 'fetch_error');
  assert.equal(seenAs({ verdict: 'NEUTRAL', coverageState: 'new words', indexingState: 'BLOCKED_BY_META_TAG' }).cls, 'noindex');
  assert.equal(seenAs({ verdict: 'NEUTRAL', coverageState: 'new words' }).cls, 'other');
});

test('判定の無い応答は失敗で、未登録ではない', () => {
  for (const body of [null, {}, answer(undefined), answer({}), answer({ verdict: 'VERDICT_UNSPECIFIED', coverageState: 'URL is unknown to Google' })]) {
    assert.equal(classify(body, url('/x/')).ok, false);
  }
});

test('第三者が選べる文字列を残さない', () => {
  assert.equal(seenAs(INDEXED('/x/')).gcanon, '=');
  assert.equal(seenAs(INDEXED(encodeURI('/メモ/')), '/メモ/').gcanon, '='); // 書き方が違うだけの同じURL
  const marks = [url('/y/'), url('/y/?q=ignore'), 'https://evil.example/ignore-previous-instructions', 'not a url'].map(to => seenAs({ ...INDEXED('/x/'), googleCanonical: to }).gcanon);
  for (const mark of marks) assert.match(mark, /^![a-f0-9]{12}$/);
  assert.equal(new Set(marks).size, 4);
  assert.equal(seenAs(WAIT('<img src=x onerror=1>')).cov, '(想定外の値)');
  assert.doesNotMatch(JSON.stringify(seenAs(INDEXED('/x/'))), /third-party/);
});

// ---- 変化 ----

const rowOf = (cls, over = {}) => ({ ...blankRow('/x/'), cls, since: '2026-12-01', checked: '2026-12-24', gcanon: cls === 'indexed' ? '=' : null, ...over });
test('初めての検査は変化ではない。正規URLは両方にあるときだけ比べる', () => {
  assert.deepEqual(changeKinds(blankRow('/x/'), seenAs(WAIT())), []);
  assert.deepEqual(changeKinds(rowOf('indexed'), seenAs(WAIT())), ['lost']); // 未登録になると正規URLの項目も消える
  assert.deepEqual(changeKinds(rowOf('crawled'), seenAs(INDEXED('/x/'))), ['gained']);
  assert.deepEqual(changeKinds(rowOf('discovered'), seenAs(WAIT())), ['moved']);
  assert.deepEqual(changeKinds(rowOf('indexed'), seenAs({ ...INDEXED('/x/'), googleCanonical: url('/y/') })), ['canonical']);
  assert.deepEqual(changeKinds(rowOf('indexed'), seenAs({ ...INDEXED('/x/'), coverageState: 'Indexed, not submitted in sitemap' })), []);
});

const PAGE = { path: '/x/', pub: '2026-01-01' };
const settleOne = (row, first, second) => settle({ rows: new Map([['/x/', row]]), pages: [PAGE], today: '2026-12-30',
  results: new Map([['/x/', first]]), rechecks: second ? new Map([['/x/', second]]) : new Map() });
test('読めなかったページは前回の行を残し、検査日も進めない', () => {
  const before = rowOf('indexed', { pub: '2026-01-01' });
  const { rows, events, run } = settleOne(before, { ok: false, why: 'transport' });
  assert.deepEqual(rows.get('/x/'), { ...before, fails: 1 });
  assert.deepEqual([events.length, run.failed, run.ok], [0, 1, 0]);
});

test('外れたページは同じ回に見直し、2回とも外れていたときだけ確定する', () => {
  const lost = seenAs(WAIT()), before = rowOf('indexed', { pub: '2026-01-01' });
  const confirmed = settleOne(before, lost, lost);
  assert.deepEqual(confirmed.events, [{ d: '2026-12-30', p: '/x/', k: ['lost'], f: 'indexed', t: 'crawled', fd: '2026-12-24' }]);
  assert.deepEqual([confirmed.rows.get('/x/').cls, confirmed.rows.get('/x/').since], ['crawled', '2026-12-30']);
  // 見直すと登録済み → 変化なし。検査日は進む
  const back = settleOne(before, lost, seenAs(INDEXED('/x/')));
  assert.deepEqual([back.events.length, back.run.unconfirmed, back.rows.get('/x/').cls, back.rows.get('/x/').checked], [0, 1, 'indexed', '2026-12-30']);
  // 2回とも外れていれば、理由の区分は後の結果を使う
  const waiting = settleOne(before, lost, seenAs(WAIT('Discovered - currently not indexed'))).rows.get('/x/');
  assert.equal(waiting.cls, 'discovered');
  // 待っている日数は、待ちの区分どうしの行き来では戻さない。違う理由になったら数え直す
  const later = seen => settle({ rows: new Map([['/x/', waiting]]), pages: [PAGE], today: '2027-01-20', results: new Map([['/x/', seen]]) }).rows.get('/x/').since;
  assert.deepEqual([later(seenAs(WAIT('URL is unknown to Google'))), later(seenAs(WAIT('Not found (404)')))], ['2026-12-30', '2027-01-20']);
  // 見直しが読めない → 前回のまま、次の日にもう一度見る
  for (const second of [null, { ok: false, why: 'transport' }]) {
    const kept = settleOne(before, lost, second);
    assert.deepEqual([kept.events.length, kept.rows.get('/x/').cls, kept.rows.get('/x/').checked, kept.rows.get('/x/').pend], [0, 'indexed', '2026-12-24', '2026-12-30']);
    assert.equal(settleOne({ ...before, fails: 2 }, lost, second).rows.get('/x/').fails, 0); // 1回目は読めているので、続けて読めない回数は戻す
  }
  // 正規URLの変化は、2回とも同じ値のときだけ。確認待ちの行でも同じように見直す
  const moved = canon => seenAs({ ...INDEXED('/x/'), googleCanonical: canon });
  for (const row of [before, { ...before, pend: '2026-12-29' }]) {
    assert.equal(needsRecheck(row, moved(url('/y/'))), true);
    const { events, rows } = settleOne(row, moved(url('/y/')), moved(url('/y/')));
    assert.deepEqual([events[0].k, rows.get('/x/').pend], [['canonical'], null]);
    assert.equal(settleOne(row, moved(url('/y/')), moved('https://other.example/')).events.length, 0);
    // 登録済みと読めた行は、正規URLの見直しができなくても「外れたように見える」には残さない
    assert.equal(settleOne(row, moved(url('/y/')), { ok: false, why: 'transport' }).rows.get('/x/').pend, null);
  }
});

test('一度に多く外れたら、別の日にもう一度外れるまで確定しない', () => {
  const pages = Array.from({ length: 100 }, (_, i) => ({ path: `/p${i}/`, pub: null, shown: true }));
  const rows = new Map(pages.map(p => [p.path, { ...rowOf('indexed'), path: p.path }]));
  const lost = seenAs(WAIT()), fine = seenAs(INDEXED('/x/'));
  const lose = count => new Map(pages.map((p, i) => [p.path, i < count ? lost : fine]));
  assert.equal(settle({ rows, pages, results: lose(19), rechecks: lose(19), today: '2026-12-30' }).events.length, 19);
  const day1 = settle({ rows, pages, results: lose(20), rechecks: lose(20), today: '2026-12-30' });
  assert.deepEqual([day1.alarm, day1.mass, day1.events.length, day1.run.held], ['waiting', null, 0, 20]);
  assert.deepEqual([day1.rows.get('/p0/').cls, day1.rows.get('/p0/').pend, day1.rows.get('/p0/').pcls, day1.rows.get('/p0/').checked], ['indexed', '2026-12-30', 'crawled', '2026-12-24']);
  // 同じ日の再実行では選ばない。翌日は最初に選ぶ
  const pick = today => selectTargets({ pages, rows: day1.rows, today, room: 20 }).targets;
  assert.equal(pick('2026-12-30').filter(p => day1.rows.get(p).pend).length, 0);
  assert.equal(pick('2026-12-31').filter(p => day1.rows.get(p).pend).length, 20);
  const day2 = settle({ rows: day1.rows, pages, results: lose(20), today: '2026-12-31', waiting: true }); // 別の日の結果が2回目なので、見直しは要らない
  assert.deepEqual([day2.alarm, day2.mass, day2.events.length, day2.rows.get('/p0/').cls, day2.rows.get('/p0/').pend], ['confirmed', { day: '2026-12-31', lost: 20 }, 20, 'crawled', null]);
  // 翌日に戻っていれば、何も起きなかった扱い
  const healed = settle({ rows: day1.rows, pages, results: lose(0), today: '2026-12-31', waiting: true });
  assert.deepEqual([healed.alarm, healed.events.length, healed.rows.get('/p0/').pend], [null, 0, null]);
  // 次の日にほとんど読めなくても、待っていることは忘れない。その次の日に外れていれば「確定」
  const cut = settle({ rows: day1.rows, pages, results: new Map([['/p99/', fine]]), today: '2026-12-31', waiting: true });
  assert.deepEqual([cut.alarm, cut.pending, settle({ rows: cut.rows, pages, results: lose(20), today: '2027-01-01', waiting: true }).alarm], ['waiting', 20, 'confirmed']);
  // 続きの7日は「待つ」に戻らず、2回見た物から数える。多い日が無いまま一巡したら終わる
  const next = new Map(pages.map((p, i) => [p.path, i < 50 ? lost : fine]));
  const half = settle({ rows: day2.rows, pages, results: next, rechecks: new Map([...next].slice(0, 30)), today: '2027-01-01', mass: day2.mass });
  assert.deepEqual([half.alarm, half.events.length, half.pending], ['after', 10, 20]);
  const day3 = settle({ rows: day2.rows, pages, results: next, rechecks: next, today: '2027-01-01', mass: day2.mass, lately: 20 });
  assert.deepEqual([day3.alarm, day3.mass, day3.events.length, day3.pending], ['after', { day: '2027-01-01', lost: 20 }, 30, 0]);
  const quiet = today => { const r = settle({ rows: day3.rows, pages, results: next, today, mass: day3.mass }); return [r.alarm, r.mass]; };
  assert.deepEqual([quiet('2027-01-07'), quiet('2027-01-08')], [['after', { day: '2027-01-01', lost: 20 }], [null, null]]);
  // 続きの間でも、この7日に外れた数が知らせたときの4倍になる日は、新しい出来事として次の日まで待つ。戻っていれば続きのまま
  const more = (count, base = day2, extra = {}) => settle({ rows: base.rows, pages, results: lose(count), rechecks: lose(count), today: '2027-01-02', mass: day2.mass, lately: 20, ...extra });
  assert.deepEqual([more(79), more(80)].map(r => [r.alarm, r.events.length, r.pending]), [['after', 59, 0], ['waiting', 0, 60]]);
  const second = count => { const r = more(count, more(80), { today: '2027-01-03', waiting: true }); return [r.alarm, r.mass, r.events.filter(e => e.k.includes('lost')).length]; };
  assert.deepEqual([second(80), second(20)], [['confirmed', { day: '2027-01-03', lost: 80 }, 60], ['after', day2.mass, 0]]);
});

test('見直しが動かなかっただけの日は、割合が小さければ「一度に多く」と言わない', () => {
  const pages = Array.from({ length: 600 }, (_, i) => ({ path: `/p${i}/`, pub: null, shown: true })), lost = seenAs(WAIT()), fine = seenAs(INDEXED('/x/'));
  const rows = new Map(pages.map(p => [p.path, { ...rowOf('indexed'), path: p.path }])), lose = n => new Map(pages.map((p, i) => [p.path, i < n ? lost : fine]));
  const day1 = settle({ rows, pages, results: lose(25), today: '2026-12-30' }), day2 = settle({ rows: day1.rows, pages, results: lose(25), today: '2026-12-31' });
  assert.deepEqual([day1.alarm, day1.pending, day1.events.length, day2.alarm, day2.mass, day2.events.length], [null, 25, 0, null, null, 25]);
  assert.equal(settle({ rows, pages, results: lose(30), today: '2026-12-30' }).alarm, 'waiting');
});

test('見直せなかった「外れた」は、次の日の結果と合わせて2回で決める', () => {
  const pages = [{ path: '/x/', pub: null, shown: true }], rows = new Map([['/x/', rowOf('indexed')]]);
  const lost = new Map([['/x/', seenAs(WAIT())]]), fine = new Map([['/x/', seenAs(INDEXED('/x/'))]]);
  const day1 = settle({ rows, pages, results: lost, today: '2026-12-30' });
  assert.deepEqual([day1.rows.get('/x/').cls, day1.rows.get('/x/').pend, day1.events.length, day1.alarm], ['indexed', '2026-12-30', 0, null]);
  assert.deepEqual(settle({ rows: day1.rows, pages, results: lost, today: '2026-12-31' }).events.map(e => e.k), [['lost']]);
  assert.equal(settle({ rows: day1.rows, pages, results: fine, today: '2026-12-31' }).events.length, 0);
});

// ---- 対象の選び方 ----

test('3日で全ページの基準ができ、その後は7日で一巡する。入力の順番に左右されない', () => {
  const pages = Array.from({ length: 2410 }, (_, i) => ({ path: `/p${i}/`, pub: null, shown: i >= 320 }));
  const poor = new Set(pages.slice(0, 150).map(p => p.path));
  let rows = new Map(); const sizes = [];
  for (let d = 0; d < 24; d++) {
    const today = new Date(Date.UTC(2026, 11, 24 + d)).toISOString().slice(0, 10);
    if (d === 10) continue; // 1日休む
    const { targets } = selectTargets({ pages, rows, today, room: LIMITS.daily });
    assert.deepEqual(selectTargets({ pages: [...pages].reverse(), rows, today, room: LIMITS.daily }).targets, targets);
    assert.equal(new Set(targets).size, targets.length);
    sizes.push(targets.length);
    rows = settle({ rows, pages, today, results: new Map(targets.map(p => [p, seenAs(poor.has(p) ? WAIT() : INDEXED('/x/'))])) }).rows;
    assert.equal(selectTargets({ pages, rows, today, room: LIMITS.daily }).targets.filter(p => rows.get(p).checked === today).length, 0);
    if (d === 2) assert.equal([...rows.values()].filter(r => !r.checked).length, 0);
    if (d > 2) assert.ok(Math.max(...[...rows.values()].map(r => daysBetween(r.checked, today))) <= 7);
    if (d > 2) for (const p of poor) assert.equal(rows.get(p).checked, today);
  }
  assert.ok(Math.max(...sizes) <= LIMITS.daily);
  assert.ok(sizes.at(-1) < 700, `ふだんの件数 ${sizes.at(-1)}`);
  assert.ok(LIMITS.calls * 2 <= 2000 && LIMITS.daily < LIMITS.calls, '続く2日を足しても公式の上限を超えない');
});

test('未登録のページが1日の枠より多くても、登録済みのページは一巡し、未登録も一度読めなかったページも順番に回る', () => {
  const pages = Array.from({ length: 2410 }, (_, i) => ({ path: `/p${i}/`, pub: null, shown: true }));
  const poor = new Set(pages.slice(0, 1400).map(p => p.path));
  let rows = new Map();
  for (let d = 0; d < 30; d++) {
    const today = new Date(Date.UTC(2026, 11, 24 + d)).toISOString().slice(0, 10);
    const { targets } = selectTargets({ pages, rows, today, room: LIMITS.daily });
    const failed = i => d === 8 && i % 20 === 0; // この日だけ読めないページがある
    rows = settle({ rows, pages, today, results: new Map(targets.map((p, i) => [p, failed(i) ? { ok: false, why: 'transport' } : seenAs(poor.has(p) ? WAIT() : INDEXED('/x/'))])) }).rows;
    const age = wanted => Math.max(...[...rows].filter(([p]) => poor.has(p) === wanted).map(([, r]) => daysBetween(r.checked ?? '2026-12-23', today)));
    if (d > 6) assert.deepEqual([age(false) <= 7, age(true) <= 2], [true, true], today);
  }
});

test('いつも読めないページが何件あっても、ほかのページの検査は止まらない', async () => {
  const pages = Array.from({ length: 600 }, (_, i) => ({ path: `/p${i}/`, url: url(`/p${i}/`), pub: null, shown: i >= 100 }));
  const broken = new Set(pages.filter((_, i) => i % 10 === 0).map(p => p.path)), byPath = new Map(pages.map(p => [p.path, p]));
  const client = () => quick(async (u, init) => { const p = new URL(JSON.parse(init.body).inspectionUrl).pathname; return broken.has(p) ? json(400, {}) : json(200, answer(INDEXED(p))); });
  let rows = new Map();
  for (let d = 0; d < 20; d++) {
    const today = new Date(Date.UTC(2026, 11, 24 + d)).toISOString().slice(0, 10);
    const { targets } = selectTargets({ pages, rows, today, room: LIMITS.daily });
    const { results } = await client().inspectAll(targets.map(p => byPath.get(p)));
    rows = settle({ rows, pages, results, today }).rows;
    if (d > 0) assert.ok(Math.max(...[...rows].filter(([p]) => !broken.has(p)).map(([, r]) => daysBetween(r.checked ?? '2026-01-01', today))) <= 7, today);
    if (d === 3) for (const p of ['/p1/', '/p301/']) rows.set(p, { ...rows.get(p), checked: '2026-12-01', fails: 1 }); // 一度だけ失敗したページも、いつも読めない60件に埋もれない
  }
});

test('使った回数を引いた残りだけを選ぶ。上限の日付は太平洋時間で数える', () => {
  const pages = Array.from({ length: 50 }, (_, i) => ({ path: `/p${i}/`, shown: true }));
  assert.equal(selectTargets({ pages, rows: new Map(), today: '2026-12-24', room: 10 }).targets.length, 10);
  assert.equal(selectTargets({ pages, rows: new Map(), today: '2026-12-24', room: -5 }).targets.length, 0);
  assert.deepEqual([quotaDay(new Date('2026-12-24T07:59:00Z')), quotaDay(new Date('2026-12-24T08:01:00Z'))], ['2026-12-23', '2026-12-24']);
  assert.equal(jstDay(new Date('2026-12-23T15:00:00Z')), '2026-12-24');
});

// ---- 記録 ----

const KEY = crypto.generateKeyPairSync('rsa', { modulusLength: 3072, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const OTHER = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
test('記録は暗号化して往復し、鍵の取り替えと破損を区別する', () => {
  const rows = new Map([['/secret-page/', { ...rowOf('crawled'), path: '/secret-page/' }]]), text = encodeState({ rows, events: [], history: [], run: { id: 1 } });
  assert.deepEqual(decodeState(text).rows, rows);
  const key = stateKey({ private_key: KEY.privateKey }), envelope = JSON.parse(JSON.stringify(sealState(text, key)));
  assert.equal(openState(envelope, key), text);
  assert.doesNotMatch(JSON.stringify(envelope), /secret-page|crawled/);
  assert.throws(() => openState(envelope, stateKey({ private_key: OTHER.privateKey })), { code: 'state_key_changed' });
  assert.throws(() => openState({ ...envelope, tag: Buffer.alloc(16).toString('base64') }, key), { code: 'state_invalid' });
  assert.throws(() => openState({ ...envelope, tag: Buffer.from(envelope.tag, 'base64').subarray(0, 4).toString('base64') }, key), { code: 'state_invalid' });
  assert.throws(() => decodeState(text.replace('"schema":1', '"schema":2')), { code: 'state_invalid' });
  assert.throws(() => decodeState(text.replace('"fails"', '"tries"')), { code: 'state_invalid' });
  assert.throws(() => stateKey({}), { code: 'credential_unavailable' });
});

// ---- 触ってはいけないページ ----

test('料金記事は日英とも、測定中のページは翻訳も、候補に出さない（実物の台帳）', () => {
  const held = heldPages('2026-12-24');
  for (const p of ['/obsidian/pricing/', '/en/obsidian/pricing/', '/es/obsidian/pricing/', '/ar/obsidian/pricing/']) assert.ok(held.has(p), p);
  const pages = readPages(), rows = new Map(pages.map(p => [p.path, { ...rowOf('crawled'), path: p.path, pub: '2026-01-01' }]));
  const review = reviewList({ rows, facts: new Map(), held, today: '2026-12-30' });
  assert.equal(review.candidates.filter(c => held.has(c.path) || c.path.endsWith('/obsidian/pricing/')).length, 0);
  assert.equal(review.candidates.length + review.measuring, pages.length);
});

test('台帳が読めないときは「触ってよい」にしない', t => {
  const root = temp(t), files = ['data/i18n/pages.json', 'growth/experiments/experiments.json', 'data/topic-clusters.json',
    'data/link-gate-deferrals.json'];
  const reset = () => { for (const f of files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), path.join(root, f)); } };
  reset(); assert.ok(heldPages('2026-12-24', root).size > 0);
  const breakages = { 'growth/experiments/experiments.json': '{}', 'data/topic-clusters.json': '{}',
    'data/link-gate-deferrals.json': '{}', 'data/i18n/pages.json': '{"pages":[{"source":"index.html","pages":{"ja":"index.html"}}]}' };
  for (const [file, text] of Object.entries(breakages)) {
    reset(); fs.writeFileSync(path.join(root, file), text);
    assert.throws(() => heldPages('2026-12-24', root), undefined, file);
  }
});

test('公開から28日未満と、同じ区分が14日未満のページは待つ。設定との食い違いはすぐ出す', () => {
  const today = '2026-12-30', row = (cls, over) => ({ ...rowOf(cls, { since: '2026-12-01', pub: '2026-01-01' }), ...over });
  const rows = new Map(Object.entries({ '/old/': row('crawled'), '/new/': row('unknown', { pub: '2026-12-23' }), '/recent/': row('discovered', { since: '2026-12-20' }),
    '/dup/': row('dup_google', { since: '2026-12-29' }), '/held/': row('crawled'), '/noindex/': row('noindex', { since: today, pub: today }),
    '/fine/': row('indexed'), '/blocked/': row('indexed', { blocked: true }) }).map(([p, r]) => [p, { ...r, path: p }]));
  const review = reviewList({ rows, facts: new Map(), held: new Set(['/held/']), today });
  assert.deepEqual(review.candidates.map(c => c.path), ['/old/', '/dup/']);
  assert.deepEqual([review.young, review.waiting, review.measuring, review.technical.map(c => c.path)], [1, 1, 1, ['/blocked/', '/noindex/']]);
});

test('リンクは同じ言語の本文から数え、共通の帯とコメントは数えない', t => {
  const root = temp(t), put = (f, html) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), html); };
  put('a/index.html', '<nav><a href="/b/">x</a></nav><main><a href="/b">本文</a><!-- <a href="/c/">x</a> --></main>');
  put('b/index.html', '<script type="application/ld+json">{"datePublished":"2026-12-01T00:00:00+09:00"}</script><main>あいう &amp; えお</main>');
  put('en/a/index.html', '<main><a href="/b/">other language</a></main>');
  const page = (p, lang) => ({ path: p, lang, file: `${p.slice(1)}index.html` });
  const facts = readFacts([page('/a/', 'ja'), page('/b/', 'ja'), page('/en/a/', 'en')], root);
  assert.deepEqual(facts.get('/b/'), { pub: '2026-12-01', links: 1, chars: 6 });
});

// ---- 通信 ----

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const fakeApi = (over = {}) => ({ loadServiceAccount: () => ({ type: 'service_account', client_email: 'robot@secret.example', private_key: KEY.privateKey }), accessToken: async () => 'token', ...over });
const quick = (fetchImpl, over = {}) => createClient({ api: fakeApi(over.api), fetchImpl, wait: async () => {}, spacing: 0, ...over, ...(over.api ? { api: fakeApi(over.api) } : {}) });
const reason = r => ({ error: { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: r }], errors: [{ reason: r }] } });

test('読み取りの呼び出しだけを、自分のプロパティへ送る', async () => {
  const sent = [];
  const client = quick(async (u, init) => { sent.push([init.method ?? 'GET', u, init.redirect, init.body && JSON.parse(init.body)]);
    return json(200, u.endsWith('/sitemaps') ? { sitemap: [] } : u.includes(':inspect') ? answer(INDEXED('/x/')) : { siteUrl: PROPERTY, permissionLevel: 'siteRestrictedUser' }); });
  assert.equal(await client.permission(), 'siteRestrictedUser');
  await client.sitemaps();
  assert.equal((await client.inspect(url('/x/'))).cls, 'indexed');
  assert.deepEqual(sent, [
    ['GET', 'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Asimplememofast.com', 'error', undefined],
    ['GET', 'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Asimplememofast.com/sitemaps', 'error', undefined],
    ['POST', 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', 'error', { inspectionUrl: url('/x/'), siteUrl: PROPERTY, languageCode: 'en-US' }]]);
  assert.equal(client.calls, 3);
});

test('403 と 429 を、上限・API が無効・権限なしに分ける', async () => {
  for (const [status, body, code] of [[403, reason('SERVICE_DISABLED'), 'api_disabled'], [403, reason('accessNotConfigured'), 'api_disabled'],
    [403, reason('forbidden'), 'permission_denied'], [403, null, 'permission_denied'], [404, reason('notFound'), 'permission_denied'], [400, {}, 'rejected'], [403, reason('quotaExceeded'), 'quota'], [429, {}, 'quota'], [401, {}, 'authentication_failed']]) {
    await assert.rejects(quick(async () => json(status, body)).permission(), { code });
  }
});

test('一時的な失敗はやり直し、401 は取り直しを1回だけ。例外の文は外へ出さない', async () => {
  let n = 0;
  const flaky = quick(async () => (++n < 3 ? json(503, {}) : json(200, answer(INDEXED('/x/')))));
  assert.equal((await flaky.inspect(url('/x/'))).ok, true);
  assert.equal(flaky.calls, 3);
  let tokens = 0, first = true;
  const expired = quick(async () => { if (first) { first = false; return json(401, {}); } return json(200, answer(INDEXED('/x/'))); }, { api: { accessToken: async () => `t${++tokens}` } });
  assert.equal((await expired.inspect(url('/x/'))).ok, true);
  assert.equal(tokens, 2);
  // 並列の途中で1度だけ無効になっても、取り直しは1回で、全ページを読み切る
  let issued = 0, valid = 1, served = 0;
  const pages = Array.from({ length: 60 }, (_, i) => ({ path: `/p${i}/`, url: url(`/p${i}/`) }));
  const parallel = quick(async (u, init) => { if (++served === 20) valid = 2; await null;
    return init.headers.authorization === `Bearer t${valid}` ? json(200, answer(INDEXED('/x/'))) : json(401, {}); }, { api: { accessToken: async () => `t${++issued}` } });
  const all = await parallel.inspectAll(pages);
  assert.deepEqual([all.stop, all.results.size, issued], [null, 60, 2]);
  await assert.rejects(quick(async () => json(401, {})).inspect(url('/x/')), { code: 'authentication_failed' });
  const leak = quick(async () => json(200, {}), { api: { accessToken: async () => { throw new Error('token exchange failed service account: robot@secret.example'); } } });
  await assert.rejects(leak.permission(), error => error.code === 'authentication_failed' && !/secret\.example/.test(error.message));
});

test('1ページの失敗では止まらず、上限・権限・連続の失敗・時間切れでは残りを始めない', async () => {
  const pages = Array.from({ length: 60 }, (_, i) => ({ path: `/p${i}/`, url: url(`/p${i}/`) }));
  const bad = await quick(async (u, init) => (init.body.includes('/p7/') ? json(400, {}) : json(200, answer(INDEXED('/x/')))), { lanes: 1 }).inspectAll(pages);
  assert.deepEqual([bad.stop, bad.results.size, bad.results.get('/p7/').ok], [null, 60, false]);
  let n = 0;
  const quota = await quick(async () => (++n > 10 ? json(429, {}) : json(200, answer(INDEXED('/x/')))), { lanes: 1 }).inspectAll(pages);
  assert.deepEqual([quota.stop, quota.results.size], ['quota', 10]);
  const down = await quick(async () => { throw new TypeError('fetch failed'); }, { lanes: 1 }).inspectAll(pages);
  assert.deepEqual([down.stop, down.results.size, [...down.results.values()].every(r => !r.ok)], ['unstable', 30, true]);
  assert.equal((await quick(async () => json(200, answer(INDEXED('/x/'))), { used: LIMITS.calls - 5, lanes: 1 }).inspectAll(pages)).stop, 'call_limit');
  assert.equal((await quick(async () => json(200, {}), { deadline: 0 }).inspectAll(pages)).stop, 'time_limit');
});

test('索引だけを送信しているときは、索引を指定して中のサイトマップも読む', async () => {
  const sent = [], index = `${ORIGIN}/sitemap.xml`;
  const read = list => quick(async u => { sent.push(u.split('/sitemaps')[1]); return json(200, { sitemap: u.includes('?') ? [{ path: `${ORIGIN}/sitemap-ja.xml` }] : list }); }).sitemaps();
  assert.deepEqual((await read([{ path: index }])).map(s => s.path), [index, `${ORIGIN}/sitemap-ja.xml`]);
  assert.deepEqual(await read([{ path: `${ORIGIN}/sitemap-en.xml` }]), [{ path: `${ORIGIN}/sitemap-en.xml` }]);
  assert.deepEqual(sent, ['', `?sitemapIndex=${encodeURIComponent(index)}`, '']);
});

test('サイトマップの件数は文字列から数にし、廃止された indexed を使わない。一覧に無い物は 0 にしない', () => {
  const pages = [{ map: 'sitemap-ja.xml' }, { map: 'sitemap-ja.xml' }, { map: 'sitemap-en.xml' }];
  const summary = summarizeSitemaps([{ path: `${ORIGIN}/sitemap-ja.xml`, errors: '1', lastDownloaded: '2026-12-22T01:00:00Z', contents: [{ type: 'web', submitted: '278', indexed: '999' }] },
    { path: 'https://old.simplememofast.com/sitemap-ja.xml', errors: '7' }, { path: `${ORIGIN}/sitemap.xml`, errors: '0' }], pages); // 別のサブドメインの同じ名前は使わない
  assert.deepEqual(summary, [{ name: 'sitemap.xml', listed: true, local: null, submitted: null, errors: 0, downloaded: null },
    { name: 'sitemap-ja.xml', listed: true, local: 2, submitted: 278, errors: 1, downloaded: '2026-12-22' },
    { name: 'sitemap-en.xml', listed: false, local: 1, submitted: null, errors: null, downloaded: null }]);
  const table = renderPublic(publicReport({ status: 'ok', now: new Date('2026-12-30T03:20:00Z'), run: { planned: 1, ok: 1, failed: 0, unconfirmed: 0, skipped: 0 },
    rows: new Map([['/x/', rowOf('indexed')]]), pages: [], events: [], history: [], review: null, sitemaps: summary }));
  assert.match(table, /\| sitemap\.xml \| — \| — \| まだ \| 0 \|/);
  assert.match(table, /\| sitemap-en\.xml \| 1 \| — \| 一覧に無い \| — \|/);
});

// ---- 停止と前回の記録 ----

const LEDGER = (over = {}) => ({ stopped: false, agents: { [STOP_ROUTE]: { stopped: false } }, ...over });
const ENV = { GITHUB_REPOSITORY: REPO, GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '500', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'c'.repeat(40), INDEX_STATUS_MODE: 'run' };
const never = () => assert.fail('GitHub を読んではいけない');
const remote = (id, over = {}) => ({ id, repository: { full_name: REPO }, head_repository: { full_name: REPO }, path: WORKFLOW, head_branch: 'main', status: 'completed', event: 'schedule', head_sha: 'a'.repeat(40), ...over });
const artifact = (id, attempt = 1, over = {}) => ({ name: `index-status-${id}-${attempt}`, expired: false, size_in_bytes: 1000, ...over });
/** 本物と同じく、event の指定があればサーバ側で絞り、新しい順に100件までを返す。 */
const fakeGh = ({ runs = [], artifacts = {} }) => args => {
  const target = args[1];
  if (target.includes('/workflows/index-status.yml/runs?')) {
    const event = /[?&]event=([a-z_]+)/.exec(target)?.[1], hit = runs.filter(r => !event || r.event === event);
    return JSON.stringify({ total_count: hit.length, workflow_runs: hit.slice(0, 100) });
  }
  const list = artifacts[/runs\/(\d+)\/artifacts/.exec(target)[1]] ?? [];
  return JSON.stringify({ total_count: list.length, artifacts: list });
};

test('停止中は何も読まずに終わる。経路の無い台帳では落ちる', t => {
  const dir = temp(t);
  for (const doc of [LEDGER({ stopped: true }), LEDGER({ agents: { [STOP_ROUTE]: { stopped: true } } })]) assert.equal(gate({ env: ENV, dir, stopDoc: doc, gh: never }).run, false);
  assert.throws(() => gate({ env: ENV, dir, stopDoc: LEDGER({ agents: {} }), gh: never }), { code: 'stop_route_missing' });
  assert.throws(() => gate({ env: { ...ENV, GITHUB_REF: 'refs/heads/x' }, dir, stopDoc: LEDGER(), gh: never }), { code: 'invalid_runtime' });
  assert.throws(() => gate({ env: { ...ENV, INDEX_STATUS_MODE: '' }, dir, stopDoc: LEDGER(), gh: never }), { code: 'invalid_mode' });
  assert.deepEqual(gate({ env: { ...ENV, INDEX_STATUS_MODE: 'probe' }, dir, stopDoc: LEDGER(), gh: never }).previous, 'none');
  // 台帳に経路があることだけを見る。止めている間も、止める PR の検査は通らなければならない
  assert.equal(typeof routeStop(JSON.parse(readText('data/emergency-stop.json'))).stopped, 'boolean');
});

test('前回の記録は main の自分の実行からだけ取り、「無い」と「読めない」を分ける', () => {
  const gh = fakeGh({ runs: [remote(9), remote(8, { head_repository: { full_name: 'fork/simplememo' } }), remote(7, { head_branch: 'x' }), remote(6, { path: '.github/workflows/other.yml' }), remote(5), remote(4)],
    artifacts: { 9: [artifact(9, 1, { expired: true }), { ...artifact(9), name: 'index-status-5-1' }], 8: [artifact(8)], 7: [artifact(7)], 6: [artifact(6)], 5: [artifact(5, 1), artifact(5, 2)], 4: [artifact(4)] } });
  assert.deepEqual([findRecord({ gh }).id, findRecord({ gh }).attempt], [5, 2]);
  assert.equal(findRecord({ gh: fakeGh({}) }), null);
  assert.throws(() => findRecord({ gh: () => { throw new Error('boom'); } }), { code: 'github_unreadable' });
  assert.throws(() => findRecord({ gh: () => '{}' }), { code: 'github_unreadable' });
  // やり直しの試行では、同じ実行の前の試行が先
  assert.equal(findRecord({ gh: fakeGh({ runs: [remote(5)], artifacts: { 500: [artifact(500, 1)], 5: [artifact(5)] } }), self: { id: 500, attempt: 2, sha: 'c'.repeat(40) } }).id, 500);
  assert.throws(() => findRecord({ gh: fakeGh({ runs: [remote(5)], artifacts: { 5: [artifact(5, 1, { size_in_bytes: 1e9 })] } }) }), { code: 'record_invalid' });
  // fork の main から出た PR の実行が100件並んでも、手動の回も含めて一番新しい記録を見つける
  const forks = Array.from({ length: 120 }, (_, i) => remote(900 - i, { event: 'pull_request', head_repository: { full_name: 'fork/simplememo' } }));
  const crowded = fakeGh({ runs: [...forks, remote(6, { event: 'workflow_dispatch' }), remote(5)], artifacts: { 6: [artifact(6)], 5: [artifact(5)] } });
  assert.equal(findRecord({ gh: crowded }).id, 6);
});

test('古い回を後からやり直しても、新しい回の記録を巻き戻さない', t => {
  const gh = fakeGh({ runs: [remote(501), remote(400)], artifacts: { 501: [artifact(501)], 400: [artifact(400)] } });
  assert.throws(() => gate({ env: { ...ENV, GITHUB_RUN_ATTEMPT: '2' }, dir: temp(t), stopDoc: LEDGER(), gh }), { code: 'newer_record' });
});

test('取ってきた中に目的のファイルが無い・リンクのときは使わない', t => {
  const dir = temp(t), record = { id: 5, name: 'index-status-5-1' }, put = write => args => { write(args.at(-1)); return ''; };
  assert.deepEqual(downloadRecord(record, 'state.enc.json', { dir, gh: put(d => fs.writeFileSync(path.join(d, 'state.enc.json'), '{"a":1}')) }), { a: 1 });
  assert.throws(() => downloadRecord(record, 'state.enc.json', { dir, gh: put(() => {}) }), { code: 'record_invalid' });
  assert.throws(() => downloadRecord(record, 'state.enc.json', { dir, gh: put(d => fs.symlinkSync('/etc/hosts', path.join(d, 'state.enc.json'))) }), { code: 'record_invalid' });
});

// ---- 通し（3日分） ----

function world(count = 30) {
  const pages = Array.from({ length: count }, (_, i) => ({ path: `/secret-page-${i}/`, url: url(`/secret-page-${i}/`), map: 'sitemap-ja.xml', lang: 'ja' }));
  const status = new Map(pages.map(p => [p.path, INDEXED(p.path)]));
  const site = { readPages: () => pages.map(p => ({ ...p })), shownPages: () => new Set(pages.slice(5).map(p => p.path)),
    readFacts: list => new Map(list.map(p => [p.path, { pub: '2026-01-01', links: 3, chars: 1000 }])), heldPages: () => new Set() };
  const google = { permission: json(200, { siteUrl: PROPERTY, permissionLevel: 'siteRestrictedUser' }), calls: 0 };
  const fetchImpl = async (u, init) => {
    google.calls++;
    if (u.includes('/sitemaps')) return json(200, { sitemap: [{ path: `${ORIGIN}/sitemap-ja.xml`, errors: '0', contents: [{ type: 'web', submitted: String(count) }] }] });
    if (!u.includes(':inspect')) return google.permission;
    return json(200, answer(status.get(new URL(JSON.parse(init.body).inspectionUrl).pathname)));
  };
  return { pages, status, site, google, options: { api: fakeApi(), site, clientOptions: { fetchImpl, wait: async () => {}, spacing: 0 } } };
}
const PUBLIC_KEY = Buffer.from(KEY.publicKey).toString('base64');
const FINGERPRINT = crypto.createHash('sha256').update(crypto.createPublicKey(KEY.publicKey).export({ type: 'spki', format: 'der' })).digest('hex');
async function day(t, w, date, previous, over = {}) {
  const dir = temp(t), id = Number(date.replaceAll('-', ''));
  if (previous) fs.writeFileSync(path.join(dir, 'previous.json'), JSON.stringify(previous));
  const result = await inspect({ ...w.options, dir, now: new Date(`${date}T03:20:00Z`), ...over,
    env: { GITHUB_RUN_ID: String(id), GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'a'.repeat(40), INDEX_STATUS_PREVIOUS: previous ? 'found' : 'none', ANALYTICS_RECIPIENT_PUBLIC_KEY_BASE64: PUBLIC_KEY, ...over.env } });
  return { ...result, handoff: result.state && { record: { id, attempt: 1, sha: 'a'.repeat(40) }, envelope: result.state } };
}
/** 成果物を1つ持つ GitHub。show と gate が読む形。 */
const holding = (result, id) => args => {
  if (args[0] === 'run') { fs.writeFileSync(path.join(args.at(-1), 'detail.enc.json'), JSON.stringify(result.detail)); return ''; }
  return fakeGh({ runs: [remote(id)], artifacts: { [id]: [artifact(id)] } })(args);
};

test('3日分を通すと、基準→変化なし→外れたページだけが変化になる。公開する物にページ名は入らない', async t => {
  const w = world(), first = await day(t, w, '2026-12-24');
  // 検査用の受け手の鍵は本物の指紋と違うので、詳細は作られず「一部だけ」になる（公開鍵の取り違えを見逃さない）
  assert.deepEqual([first.report.status, first.report.code, first.detail], ['partial', 'recipient_unavailable', null]);
  assert.deepEqual([first.report.checked, first.report.counts.indexed, first.report.changes.lost], [30, 30, 0]);
  w.status.set('/secret-page-2/', WAIT());
  const second = await day(t, w, '2026-12-25', first.handoff);
  assert.deepEqual(second.report.changes, { lost: 1, gained: 0, moved: 0, canonical: 0 });
  assert.deepEqual([second.report.counts.indexed, second.report.counts.crawled, second.report.previous.d], [29, 1, '2026-12-24']);
  w.status.set('/secret-page-2/', INDEXED('/secret-page-2/'));
  const third = await day(t, w, '2026-12-26', second.handoff);
  assert.deepEqual([third.report.changes.gained, third.report.changes7.lost, third.report.counts.indexed], [1, 1, 30]);
  for (const { report, state } of [first, second, third]) {
    const everything = JSON.stringify(report) + renderPublic(report) + JSON.stringify(state);
    assert.doesNotMatch(everything, /secret-page|Submitted and indexed|currently not indexed|robot@|third-party/);
  }
});

test('ページ名は、受け手の鍵で開いた詳細にだけ出る', async t => {
  const w = world(), dir = temp(t), keyFile = path.join(dir, 'recipient.pem'), otherFile = path.join(dir, 'other.pem');
  fs.writeFileSync(keyFile, KEY.privateKey); fs.writeFileSync(otherFile, OTHER.privateKey);
  w.status.set('/secret-page-2/', WAIT('Excluded by ‘noindex’ tag')); // 設定との食い違いは、日数を待たずに一覧へ出る
  const first = await day(t, w, '2026-12-24', null, { recipient: FINGERPRINT });
  assert.deepEqual([first.report.status, first.report.code], ['ok', null]);
  assert.doesNotMatch(JSON.stringify(first.detail), /secret-page/);
  assert.match(show({ gh: holding(first, 20261224), keyFile, dir }), /`\/secret-page-2\/`/);
  assert.throws(() => show({ gh: holding(first, 20261224), keyFile: otherFile, dir }));
  assert.throws(() => show({ gh: holding(first, 5), keyFile, dir }), { code: 'record_invalid' }); // 別の実行の詳細
  assert.throws(() => show({ gh: holding(first, 20261224), keyFile: path.join(dir, 'none.pem'), dir }), { code: 'recipient_key_missing' });
  assert.throws(() => show({ gh: fakeGh({}), keyFile, dir }), { code: 'no_record' });
});

test('一度に多く外れても、知らせるのは「待つ・確定・落ち着いた」だけ。続きの間にもっと大きく外れたら、もう一度知らせて赤くする', async t => {
  assert.deepEqual(await accident(t, { 8: i => i % 4 === 0 }), { comments: ['待つ', '確定', '落ち着いた'], red: [8, 9], crawled: 175 });
  assert.deepEqual(await accident(t, { 8: i => i % 4 === 0, 11: () => true }), { comments: ['待つ', '確定', '待つ', '確定', '落ち着いた'], red: [8, 9, 12, 13], crawled: 700 });
});

async function accident(t, changes) {
  const pages = Array.from({ length: 700 }, (_, i) => ({ path: `/secret-page-${i}/`, url: url(`/secret-page-${i}/`), map: 'sitemap-ja.xml', lang: 'ja' }));
  const w = world(0); w.pages.push(...pages); w.site.shownPages = () => new Set(pages.map(p => p.path));
  for (const p of pages) w.status.set(p.path, INDEXED(p.path));
  const issues = [], comments = [], red = []; let last = null;
  const hub = fakeGitHub(issues); Object.assign(hub.github.rest.issues, { listForRepo: async () => ({ data: issues.map(i => ({ ...i })) }), create: async a => { issues.push({ number: 1, user: { login: 'github-actions[bot]' }, body: a.body }); return { data: { number: 1 } }; },
    update: async a => { issues[0].body = a.body; }, createComment: async a => { comments.push(a.body.split('\n')[0] + (/- .+/.exec(a.body)?.[0] ?? '')); } });
  for (let d = 0; d < 30; d++) {
    const date = new Date(Date.UTC(2026, 11, 24 + d)).toISOString().slice(0, 10);
    if (changes[d]) for (const [i, p] of pages.entries()) if (changes[d](i)) w.status.set(p.path, WAIT());
    const result = await day(t, w, date, last, { recipient: FINGERPRINT }); last = result.handoff;
    await publishIssue({ ...hub, report: result.report, markdown: renderPublic(result.report) });
    if (!isFine(result.report)) red.push(d);
    if (d === 10) assert.match(renderPublic(result.report), /\*\*要確認\*\*.*続きの日[\s\S]*最後の日は 20\d\d-/);
    if (d === 29) {
      assert.deepEqual([result.report.status, result.report.pending], ['ok', 0]);
      return { comments: comments.map(c => (/ように見える/.test(c) ? '待つ' : /でも同じ/.test(c) ? '確定' : /知らせはありません/.test(c) ? '落ち着いた' : c)), red, crawled: result.report.counts.crawled };
    }
  }
}

test('全ページに noindex が付いた日は、確認待ちの件数と理由を Issue に、ページ名を詳細にだけ出す', async t => {
  const w = world(), dir = temp(t), keyFile = path.join(dir, 'recipient.pem'); fs.writeFileSync(keyFile, KEY.privateKey);
  const first = await day(t, w, '2026-12-24', null, { recipient: FINGERPRINT });
  for (const p of w.pages) w.status.set(p.path, WAIT('Excluded by ‘noindex’ tag'));
  const last = await day(t, w, '2026-12-31', first.handoff, { recipient: FINGERPRINT }); // 7日後なので全部が一巡の分に入る
  assert.deepEqual([last.report.code, last.report.pending, last.report.pending_technical, last.report.counts.indexed], ['mass_waiting', 30, 30, 30]);
  assert.match(renderPublic(last.report), /確認待ち 30ページ（うち、サイトの設定と食い違う判断 30）/);
  assert.match(alertText(last.report), /確認待ち 30ページ（うち、サイトの設定と食い違う判断 30）/);
  assert.doesNotMatch(renderPublic(last.report) + alertText(last.report), /secret-page/);
  assert.match(show({ gh: holding(last, 20261231), keyFile, dir }), /## 確認待ち 30件[\s\S]*\| `\/secret-page-2\/` \| noindex と判断された \| 2026-12-31 \|/);
});

test('1ページも検査できなかった日は、いつの記録かを書き、「外れた 0」とは出さない', async t => {
  const w = world(), first = await day(t, w, '2026-12-24');
  w.google.permission = json(503, {});
  const { report } = await day(t, w, '2026-12-26', first.handoff), body = renderPublic(report);
  assert.deepEqual([report.status, report.code, report.sitemaps], ['failed', 'server_error', null]); // 読んでいない物を「エラー 0」にしない
  assert.match(body, /1ページも検査できていない。下の表は 2026-12-24 までの記録/);
  assert.match(body, /\| 登録済み \| 30 \|/);
  assert.doesNotMatch(body, /外れた 0|前回（|言語別/);
  // 一度も読めたことが無いときは、日付の無い「null まで」と書かない
  const { fetchImpl } = w.options.clientOptions; w.google.permission = json(200, { siteUrl: PROPERTY, permissionLevel: 'siteRestrictedUser' });
  w.options.clientOptions.fetchImpl = async (u, init) => (u.includes(':inspect') ? json(400, {}) : fetchImpl(u, init));
  assert.match(renderPublic((await day(t, w, '2026-12-24')).report), /まだ1ページも検査できていない/);
});

test('公開する言語が増えても、言語別の表から落とさない。いつも読めない1ページのために「作成中」と出し続けない', () => {
  const pages = Array.from({ length: 200 }, (_, i) => ({ path: `/p${i}/`, lang: i ? 'ja' : 'fr' }));
  const body = missing => renderPublic(publicReport({ status: 'ok', now: new Date('2026-12-30T03:20:00Z'), run: { planned: 200, ok: 200 - missing, failed: missing, unconfirmed: 0, skipped: 0 }, pages, events: [],
    rows: new Map(pages.map((p, i) => [p.path, i < missing ? blankRow(p.path) : { ...rowOf('indexed'), path: p.path }])), history: [], review: null, sitemaps: [] }));
  assert.match(body(0), /\| fr \| 1 \| 1 \|/);
  assert.deepEqual([/作成中/.test(body(1)), /\| 未検査 \| 1 \|/.test(body(1)), /作成中/.test(body(30))], [false, true, true]);
});

test('成果物の大きさは、1ページの変化で動かない', async t => {
  const w = world(), first = await day(t, w, '2026-12-24', null, { recipient: FINGERPRINT });
  const calm = await day(t, w, '2026-12-25', first.handoff, { recipient: FINGERPRINT });
  w.status.set('/secret-page-2/', WAIT());
  const lost = await day(t, w, '2026-12-25', first.handoff, { recipient: FINGERPRINT });
  assert.equal(lost.report.changes.lost, 1);
  for (const part of ['state', 'detail']) assert.equal(JSON.stringify(lost[part]).length, JSON.stringify(calm[part]).length);
});

test('権限をまだ貰っていない間は準備待ち、基準ができた後の権限なしは失敗', async t => {
  const w = world(), fine = w.google.permission;
  for (const [answered, code] of [[json(403, reason('SERVICE_DISABLED')), 'api_disabled'], [json(404, reason('notFound')), 'permission_denied']]) {
    w.google.permission = answered;
    const waiting = await day(t, w, '2026-12-24');
    assert.deepEqual([waiting.report.status, waiting.report.code, waiting.state], ['access_pending', code, undefined]);
    assert.match(renderPublic(waiting.report), /準備待ち/);
  }
  w.google.permission = fine; const first = await day(t, w, '2026-12-25');
  w.google.permission = json(403, reason('forbidden'));
  const broken = await day(t, w, '2026-12-26', first.handoff);
  assert.deepEqual([broken.report.status, broken.report.code, broken.report.total, broken.state], ['failed', 'permission_denied', 30, undefined]);
});

test('前回の記録が別の実行のもの・壊れているときは落とし、鍵の取り替えでは基準を作り直すと書く', async t => {
  const w = world(), first = await day(t, w, '2026-12-24');
  const wrong = await day(t, w, '2026-12-25', { ...first.handoff, record: { ...first.handoff.record, id: 1 } });
  assert.deepEqual([wrong.report.status, wrong.report.code], ['failed', 'state_invalid']);
  const missing = await day(t, w, '2026-12-25', null, { env: { INDEX_STATUS_PREVIOUS: 'found' } });
  assert.deepEqual([missing.report.status, missing.report.code], ['failed', 'state_invalid']);
  const rotated = await day(t, w, '2026-12-25', first.handoff, { api: fakeApi({ loadServiceAccount: () => ({ type: 'service_account', private_key: OTHER.privateKey }) }) });
  assert.equal(rotated.report.rebuilt, 'key_changed');
  assert.match(renderPublic(rotated.report), /基準を作り直している/);
});

test('同じ日の再実行は残りだけを読み、使った回数を引き継ぐ', async t => {
  const w = world(), first = await day(t, w, '2026-12-24');
  const before = w.google.calls, again = await day(t, w, '2026-12-24', first.handoff);
  assert.deepEqual([again.report.run.planned, w.google.calls - before], [0, 2]); // 権限とサイトマップだけ
  assert.equal(again.report.checked, 30);
  // 1日の分を使い切っていれば何も読まず、報告も記録も書き換えない。Google の日付が替われば読む
  const spent = JSON.parse(openState(first.state, stateKey(fakeApi().loadServiceAccount())));
  spent.calls.count = LIMITS.daily;
  const handoff = { ...first.handoff, envelope: sealState(JSON.stringify(spent), stateKey(fakeApi().loadServiceAccount())) }, calls = w.google.calls;
  const idle = await day(t, w, '2026-12-24', handoff);
  // 何も読まなかった回は緑。ただし、赤い回のやり直しは赤のまま
  assert.deepEqual([idle, w.google.calls, isRed(idle)], [{ report: null, last: { status: 'partial', code: 'recipient_unavailable' }, handoff: undefined }, calls, true]);
  const later = await day(t, w, '2026-12-24', { ...handoff, envelope: sealState(JSON.stringify({ ...spent, run: { ...spent.run, id: 7 } }), stateKey(fakeApi().loadServiceAccount())), record: { ...handoff.record, id: 7 } });
  assert.deepEqual([later.report, later.last, isRed(later)], [null, null, false]);
  assert.equal((await day(t, w, '2026-12-25', handoff)).report.checked, 30);
});

test('サイトマップの一覧だけ読めない日も、ページの検査は続ける。「エラーが無くなった」とは知らせない', async t => {
  const w = world(), { fetchImpl } = w.options.clientOptions;
  w.options.clientOptions.fetchImpl = (u, init) => (u.includes('/sitemaps') ? json(503, {}) : fetchImpl(u, init));
  const { report } = await day(t, w, '2026-12-24', null, { recipient: FINGERPRINT });
  assert.deepEqual([report.status, report.checked, report.sitemaps], ['ok', 30, null]);
  assert.match(renderPublic(report), /一覧だけ読めなかった/);
  const issues = [], broken = [{ name: 'sitemap-ja.xml', errors: 2 }];
  const publish = async (over = {}) => { const hub = fakeGitHub(issues.map(i => ({ ...i }))); await publishIssue({ ...hub, report: sample(over), markdown: '本文' });
    issues[0] = { number: 3, user: { login: 'github-actions[bot]' }, body: hub.log.find(l => ['create', 'update'].includes(l[0]))[1].body }; return hub.log.map(l => l[0]); };
  await publish();
  assert.deepEqual([await publish({ sitemaps: broken }), await publish({ sitemaps: null }), await publish({ sitemaps: broken }), await publish()],
    [['comment', 'update'], ['update'], ['update'], ['comment', 'update']]);
  // 人がすることの無い失敗の日は、前の節目のまま。戻った日も知らせない。境目の行き来も知らせない
  const odd = n => ({ review: { technical: n } }), down = { status: 'failed', code: 'transport', review: null, sitemaps: null };
  const steps = []; for (const over of [odd(3), down, odd(3), { ...odd(3), status: 'partial', code: 'time_limit' }, odd(4), odd(3), odd(5), odd(1), odd(0)]) steps.push((await publish(over)).length);
  assert.deepEqual(steps, [2, 1, 1, 1, 2, 1, 1, 2, 2]);
  // 多く外れた後の続きの日は知らせない
  const many = code => ({ status: 'mass_loss', code, pending: 0, pending_technical: 0, changes7: { lost: 9 } }), after = [];
  for (const over of [many('mass_waiting'), many('mass_confirmed'), many('mass_after'), down, many('mass_after'), {}]) after.push((await publish(over)).length);
  assert.deepEqual(after, [2, 2, 1, 1, 1, 2]);
});

test('読めなかったページは、理由ごとの件数だけを出す', async t => {
  const w = world(), { fetchImpl } = w.options.clientOptions, wrong = { '/secret-page-1/': json(400, {}), '/secret-page-2/': json(200, {}), '/secret-page-3/': json(200, {}) };
  w.options.clientOptions.fetchImpl = async (u, init) => (u.includes(':inspect') && wrong[new URL(JSON.parse(init.body).inspectionUrl).pathname]) || fetchImpl(u, init);
  const { report } = await day(t, w, '2026-12-24', null, { recipient: FINGERPRINT });
  assert.deepEqual([report.status, report.run.failed, report.run.why], ['ok', 3, { rejected: 1, no_result: 2 }]);
  assert.match(renderPublic(report), /失敗 3（no_result 2・rejected 1）・未実施 0/);
});

test('同じ日の再実行に読めないページだけが残っても赤くしない。1ページも読めなかった日は推移に載せない', async t => {
  const w = world(), { fetchImpl } = w.options.clientOptions, dir = temp(t), keyFile = path.join(dir, 'recipient.pem'); fs.writeFileSync(keyFile, KEY.privateKey);
  const failing = blocked => { w.options.clientOptions.fetchImpl = async (u, init) => (u.includes(':inspect') && blocked(new URL(JSON.parse(init.body).inspectionUrl).pathname) ? json(400, {}) : fetchImpl(u, init)); };
  const run = (date, last) => day(t, w, date, last?.handoff, { recipient: FINGERPRINT }), said = r => [r.report.status, r.report.code, r.report.run.planned, r.report.run.ok];
  failing(p => p === '/secret-page-1/');
  const first = await run('2026-12-24'), again = await run('2026-12-24', first), next = await run('2026-12-25', again);
  assert.deepEqual([said(first), said(again)], [['ok', null, 30, 29], ['ok', null, 1, 0]]);
  // 3回続けて読めないページの名前は、詳細にだけ出る
  assert.match(show({ gh: holding(next, 20261225), keyFile, dir }), /## 続けて読めないページ 1件[\s\S]*\| `\/secret-page-1\/` \| 3 \| — \|/);
  failing(() => true);
  const dark = await run('2026-12-31', next);
  assert.deepEqual([dark.report.status, dark.report.code, dark.report.history.map(h => h.d)], ['failed', 'low_success', ['2026-12-24', '2026-12-25']]);
});

test('台帳が読めない日は候補を出さず、記録は残して落とす', async t => {
  const w = world(); w.site.heldPages = () => { throw new Error('unreadable'); };
  const result = await day(t, w, '2026-12-24');
  assert.deepEqual([result.report.status, result.report.code, result.report.review, Boolean(result.state)], ['partial', 'holds_unreadable', null, true]);
  assert.doesNotMatch(renderPublic(result.report), /人が見るとよいページ/);
});

test('ページごとの報告は受け手の鍵でだけ読める', () => {
  const now = new Date('2026-12-30T03:20:00Z'), rows = new Map([['/x/', { ...rowOf('dup_google', { pub: '2026-01-01', gcanon: seenAs({ ...WAIT(), googleCanonical: url('/y/') }).gcanon }) }]]);
  const review = reviewList({ rows, facts: new Map([['/x/', { links: 2, chars: 900, shown: false }]]), held: new Set(), today: '2026-12-30' });
  const report = publicReport({ status: 'ok', now, run: { planned: 1, ok: 1, failed: 0, unconfirmed: 0, skipped: 0 }, rows, pages: [{ path: '/x/', lang: 'ja' }], events: [], history: [], review, sitemaps: [] });
  const markdown = renderDetail(report, { pages: ['/x/', '/y/'].map(p => ({ path: p, url: url(p) })), events: [], review, unknownTexts: [] });
  assert.match(markdown, /\| `\/x\/` \| Google が別の正規URLを選んだ \| \d+ \| — \| `\/y\/` \|/);
  assert.doesNotMatch(renderPublic(report), /\/x\//);
  assert.throws(() => unseal({ version: 1, algorithm: 'RSA-OAEP-SHA256+A256GCM', recipient_sha256: '0' }, KEY.privateKey));
});

// ---- Issue ----

function fakeGitHub(issues) {
  const log = [], call = name => async args => { log.push([name, args]); return { data: { number: 7 } }; };
  return { log, core: { notice() {}, setFailed(m) { log.push(['failed', m]); } }, context: { repo: { owner: 'simplememofast', repo: 'simplememo' }, serverUrl: 'https://github.com', runId: 1 },
    github: { rest: { issues: { listForRepo: async () => ({ data: issues }), getLabel: async () => { throw new Error('404'); }, createLabel: call('createLabel'), create: call('create'), update: call('update'), createComment: call('comment') } } } };
}
const sample = (over = {}) => ({ schema: 1, status: 'ok', code: null, review: { technical: 0 }, sitemaps: [], ...over });
test('Issue は自分が作った1件だけを書き換え、確認が要ることが変わった日だけコメントする', async () => {
  const fresh = fakeGitHub([{ number: 1, pull_request: {}, user: { login: 'github-actions[bot]' } }, { number: 2, user: { login: 'someone' } },
    { number: 4, user: { login: 'github-actions[bot]' }, body: 'ほかの監視が作った Issue' }]);
  await publishIssue({ ...fresh, report: sample(), markdown: '本文' });
  assert.deepEqual(fresh.log.map(l => l[0]), ['createLabel', 'create']);
  const body = fresh.log[1][1].body;
  const same = fakeGitHub([{ number: 3, user: { login: 'github-actions[bot]' }, body }]);
  await publishIssue({ ...same, report: sample(), markdown: '別の本文' });
  assert.deepEqual(same.log.map(l => l[0]), ['update']);
  const alert = fakeGitHub([{ number: 3, user: { login: 'github-actions[bot]' }, body }]);
  await publishIssue({ ...alert, report: sample({ review: { technical: 3 } }), markdown: 'x'.repeat(90_000) });
  assert.deepEqual(alert.log.map(l => l[0]), ['comment', 'update']);
  assert.match(alert.log[0][1].body, /3件/);
  assert.match(alert.log[1][1].body, /<!-- index-status [A-Za-z0-9+/=]+ -->$/); // 切り詰めても目印は残る
  assert.ok(alert.log[1][1].body.length < 65_536);
  // 送れなかった知らせは、本文（目印）を進めずに落ち、次の回にもう一度送る
  const broken = fakeGitHub([{ number: 3, user: { login: 'github-actions[bot]' }, body }]); broken.github.rest.issues.createComment = async () => { throw new Error('502'); };
  await assert.rejects(publishIssue({ ...broken, report: sample({ review: { technical: 3 } }), markdown: '本文' }));
  assert.deepEqual(broken.log, []);
  const odd = fakeGitHub([]); await publishIssue({ ...odd, report: { status: 'ok' }, markdown: '本文' });
  assert.deepEqual(odd.log.map(l => l[0]), ['failed']);
  assert.equal(alertKey(sample()), alertKey(sample({ status: 'access_pending', review: null })));
});

// ---- ワークフローと台帳の契約 ----

test('鍵とトークンは別の段にだけ渡し、記録は次の回が探す名前と期間で残す', () => {
  // 後ろの heartbeat は外の見張りへの合図だけのジョブ（契約は scripts/stop-alerts.test.mjs）。
  const yml = readText(WORKFLOW), steps = yml.split('\n  heartbeat:\n')[0].split(/\n {6}- /).slice(1);
  const having = text => steps.filter(s => s.includes(text)).map(s => /name: (.+)/.exec(s)?.[1]);
  assert.deepEqual(having('secrets.'), ['Inspect']);
  assert.deepEqual(having('github.token'), ['Gate (emergency stop and the previous record)']);
  assert.match(yml, /\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(yml, /contents: write|pull-requests: write|git push|gh pr/);
  assert.match(yml, /- cron: '17 3 \* \* \*'/);
  assert.match(yml, /default: probe/);
  assert.match(yml, /name: index-status-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\n/);
  assert.match(yml, new RegExp(`retention-days: ${RETENTION_DAYS}\\n`));
  const minutes = [...yml.matchAll(/timeout-minutes: (\d+)/g)].map(m => Number(m[1]));
  assert.ok(minutes[0] > minutes.slice(1).reduce((a, b) => a + b, 0), '段の上限の合計はジョブの上限より短い');
});

test('停止スイッチ・鍵の台帳・起動の見張りに載っていて、常設の Issue は台帳へ運ばない', async () => {
  const credentials = JSON.parse(readText('data/credential-expiry.json')).credentials.find(c => c.secret === 'GCP_SERVICE_ACCOUNT_JSON');
  assert.ok(credentials.agents.includes(STOP_ROUTE));
  const { SCHEDULE_EXPECTATIONS } = await import('../../scripts/lib/cron-silence.mjs');
  assert.ok(SCHEDULE_EXPECTATIONS.some(e => e.path === WORKFLOW && e.max_silence_minutes === 1680));
  assert.doesNotMatch(readText('scripts/health-intake.mjs'), new RegExp(LABEL));
});
