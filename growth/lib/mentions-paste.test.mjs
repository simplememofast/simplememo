// 固定6語の観測を人が行う道具の契約。通信はしない。貼り付ける画面は、過去の記録から作った模擬の検索結果。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './gsc.mjs';
import { companyMentions } from './company-mentions.mjs';
import { MAX_GAP_DAYS as CHECK_MAX, normalizeMentionQuery, validate } from '../scripts/check-mentions.mjs';
import { render, toolData } from '../scripts/mentions-paste-tool.mjs';
import { MAX_GAP_DAYS, MAX_URL, MIN_RESULTS, ROUTE, buildSnapshot, classify, extract, gapFor, normalizeQuery, pasteProblems, summarize, urlKey } from './mentions-paste.mjs';

// 実際の記録で試す。後から増える記録で前提が変わらないよう、この日までに固定する。
const UNTIL = '2026-12-22', DIR = path.join(ROOT, 'growth/data/mentions');
const files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f <= `${UNTIL}.json`).sort();
const past = files.map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))), history = summarize(past);
const { queries, gaps } = toolData(), acknowledged = gaps.acknowledged.filter((a) => a.to <= UNTIL);
const plus = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400e3).toISOString().slice(0, 10);
const last = history.previous.date, next = plus(last, 7);

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Google の検索結果の形をまねた HTML。前後に、記録へ残ってはいけない物を置く。 */
const page = (q, rows) => `<meta charset="utf-8"><div>
<a href="https://accounts.google.com/SignOutOptions?continue=https://www.google.com/" aria-label="Google アカウント: 山田 花子 (hanako@example.invalid)"><img alt="山田 花子"></a><span>hanako@example.invalid</span>
<a href="https://www.google.com/search?q=${encodeURIComponent(q)}&amp;udm=2">画像</a>
<a href="https://ads.example.invalid/lp" data-rw="https://www.google.com/aclk?sa=l"><h3>広告1</h3></a><a href="https://www.google.com/aclk?adurl=https://ads.example.invalid/"><h3>広告2</h3></a><a href="https://www.googleadservices.com/pagead/aclk"><h3>広告3</h3></a>
<a href="https://mail.google.com/mail/u/0/#inbox/abc"><h3>本人あてのメール</h3></a><a href="https://docs.google.com/document/d/abc/edit"><h3>本人の書類</h3></a>
<div>AI による概要</div><a href="https://overview.example.invalid/">出典</a><div>他の人はこちらも質問</div><a href="https://faq.example.invalid/">続きを読む</a><a href="/imgres?imgurl=https://img.example.invalid/a.png"><img></a>
${rows.map((r, i) => `<div><a title="a > b" href="${i % 2 ? `/url?q=${encodeURIComponent(r.url)}&amp;sa=U&amp;ved=abc` : esc(r.url)}"><br><h3 class="LC20lb">${esc(r.title)}</h3><cite>example</cite></a><a href="https://translate.google.com/translate?u=${encodeURIComponent(r.url)}"><h3>訳す</h3></a></div>`).join('\n')}
<a href="https://www.google.com/search?q=${encodeURIComponent('関連する別の語')}">関連する検索</a><a href="/search?q=${encodeURIComponent(q)}&amp;start=10&amp;sa=N">次へ</a><span>東京都 - IP アドレスに基づく</span></div>`;
const before = past.at(-1).queries.map((q) => [...q.new_mentions, ...q.competitor_listicles]);
const pasted = queries.map((q, i) => ({ q, ...extract(page(q, before[i])) }));
const pages = pasted.map((p) => ({ ...p, rows: p.rows.map((r) => ({ ...r, ...classify(p.q, r.url, history.known) })) }));
const at = (date, over = {}) => ({ pages, queries, history, from: `${date}T01:00:00Z`, to: `${date}T01:09:00Z`, ...over });

test('題名と URL だけを取り出し、アカウント・本人あての物・広告・質問・Google のリンクは残さない', () => {
  pasted.forEach((p, i) => {
    assert.deepEqual(p.rows.map((r) => urlKey(r.url)), [...new Set(before[i].map((r) => urlKey(r.url)))], p.q);
    assert.deepEqual(pasteProblems(p.q, p, pasted.filter((o) => o !== p)), [], p.q);
    assert.deepEqual([p.asked, p.hidden, p.long, p.more], [p.q, 0, 0, true]);
  });
  assert.doesNotMatch(JSON.stringify(pasted), /山田|hanako|本人|広告|訳す|example\.invalid|google\./);
  const [row] = extract(`<a href='https://a.example/x?id=1&amp;utm_source=g&amp;srsltid=Z#:~:text=y'><h3>題&#8203;名\u{E0149}\u{E0147}\n<b>2</b>${'長'.repeat(400)}</h3></a>`).rows;
  assert.equal(row.url, 'https://a.example/x?id=1');
  assert.ok(row.title.startsWith('題 名 2 長') && [...row.title].length === 300);
  assert.equal(extract('<a href="https://play.google.com/store/apps/details?id=x"><h3>x</h3></a>').rows.length, 1);
  assert.deepEqual(extract('<a href="/search?q=x&amp;udm=2"><h3>画像</h3></a><a href="https://maps.google.co.jp/?q=x"><h3>地図</h3></a>').rows, []);
  assert.deepEqual(extract('<a href="javascript:alert(1)"><h3>x</h3></a><a href="https://u:p@a.example/"><h3>x</h3></a><a><h3>x</h3></a><abbr href="https://a.example"><h3>x</h3></abbr>').rows, []);
  const long = extract(`<a href="https://a.example/${'x'.repeat(MAX_URL)}"><h3>x</h3></a>`);
  assert.deepEqual([long.rows.length, long.long], [0, 1]);
});

test('一部だけ・別の語・使い回しの画面は拒む', () => {
  const [first, second] = pasted;
  assert.match(pasteProblems(first.q, extract('')).join(), /調べた語を読めない.*0件/);
  assert.match(pasteProblems(first.q, second).join(), /「.+」の結果が貼られている/);
  assert.match(pasteProblems(first.q, first, [first]).join(), /同じ結果/);
  const short = { ...first, rows: first.rows.slice(0, MIN_RESULTS - 1) };
  assert.match(pasteProblems(first.q, short).join(), /件しか/);
  assert.deepEqual(pasteProblems(first.q, { ...short, few: true }), [], '人が画面で確かめたときだけ、少ないまま使える');
  assert.match(pasteProblems(second.q, { ...short, few: true }).join(), /の結果が貼られている/);
});

// 実物の画面で起きた形（2026-10 の未ログインの画面18枚は、結果のリンクが全部これだった）。
test('行き先の URL が隠れた画面は、1件でも拒んで、ログインを案内する', () => {
  const q = queries[0], html = page(q, before[0]);
  const all = extract(html.replace(/href="(?:https:\/\/(?!www\.google|accounts|ads|overview|faq|translate|mail|docs)[^"]*|\/url\?q=[^"]*)"/g, 'href="https://www.google.com/goto?url=CAESabc_-"'));
  assert.equal(all.rows.length, 0);
  assert.ok(all.hidden >= MIN_RESULTS);
  assert.deepEqual(pasteProblems(q, all).map((x) => /ログイン/.test(x)), [true], '件数の案内（コピーし直す）は出さない。何度やっても直らない');
  const one = extract(`${html}<a href="/goto?url=CAESabc"><h3>隠れた1件</h3></a>`);
  assert.equal(one.hidden, 1);
  assert.match(pasteProblems(q, one).join(), /1件ある/);
});

test('Google が語を直した画面と、関連する検索にその語があるだけの画面は、別の語の結果として拒む', () => {
  const fixed = page('simple memo fast', before[1]).replace('AI による概要', `次の検索結果を表示しています。元の検索キーワード: <a href="/search?q=simplememofast&amp;nfpr=1&amp;sa=X">simplememofast</a>`);
  assert.equal(extract(fixed).asked, 'simple memo fast');
  assert.match(pasteProblems('simplememofast', extract(fixed)).join(), /「simple memo fast」の結果.*元の検索キーワード/);
  const related = page(queries[4], before[4]).replaceAll(encodeURIComponent('関連する別の語'), encodeURIComponent(queries[2]));
  assert.match(pasteProblems(queries[2], extract(related)).join(), /の結果が貼られている/);
});

test('前に見た URL は分類を引き継ぎ、題名だけでは自社と決めない', () => {
  const known = summarize([{ date: '2026-01-01', queries: [{ q: 'x', new_mentions: [{ url: 'https://a.example/%E3%81%82', mentions_us: true }], competitor_listicles: [] }] }]).known;
  assert.deepEqual(classify('Captio 代替', 'https://a.example/あ', known), { kind: 'mention', us: true, basis: 'history' });
  assert.deepEqual(classify('Captio 代替', 'https://note.com/simplememo/n/abc', {}), { kind: 'mention', us: true, basis: 'own' });
  assert.deepEqual(classify('Captio 代替', 'https://note.com/simplememo-fan/n/abc', {}), { kind: 'comparison', us: false, basis: 'new' });
  assert.deepEqual(classify('simplememofast', 'https://mirror.example/simplememofast', {}), { kind: 'mention', us: false, basis: 'new' });
  assert.equal(classify('simplememofast', 'https://x.com/simplememofast?lang=ja', {}).basis, 'own');
  assert.equal(classify('simplememofast', 'https://x.com/simplememofastX', {}).basis, 'new');
});

test('作った記録は、CI の検査と会社ループの両方を通る', (t) => {
  const snapshot = buildSnapshot(at(next));
  assert.deepEqual(validate([...past, snapshot], queries, new Date(`${next}T02:00:00Z`), acknowledged).problems, []);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mentions-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const f of ['README.md', ...files]) fs.copyFileSync(path.join(DIR, f), path.join(directory, f));
  fs.writeFileSync(path.join(directory, 'gaps.json'), JSON.stringify({ acknowledged }));
  fs.writeFileSync(path.join(directory, `${next}.json`), JSON.stringify(snapshot));
  assert.equal(companyMentions({ directory, now: new Date(`${next}T02:00:00Z`) }).status, 'ready');
  const rows = snapshot.queries.flatMap((q) => [...q.new_mentions, ...q.competitor_listicles]);
  assert.equal(rows.length, pages.reduce((n, p) => n + p.rows.length, 0));
  for (const r of rows) for (const text of [r.title, r.context]) assert.ok(text.length <= 300 && !/[\r\n]/.test(text));
  assert.ok(rows.every((r) => r.verified === false && r.already_observed));
  assert.ok(snapshot.queries.every((q) => q.search_observation.next_page_link_seen === true && !('few_results_confirmed_by_person' in q.search_observation)));
  const part = buildSnapshot(at(next, { pages: pages.map((p, i) => (i ? p : { ...p, rows: [], more: false, few: true })) }));
  assert.deepEqual(validate([...past, part], queries, new Date(`${next}T02:00:00Z`), acknowledged).problems, []);
  assert.deepEqual([part.queries[0].search_observation.next_page_link_seen, part.queries[0].search_observation.few_results_confirmed_by_person], [false, true]);
});

test('経路が違う回とは比べず、同じ経路の回ができたら、それと比べる', () => {
  const first = buildSnapshot(at(next));
  assert.ok(first.queries.every((q) => q.search_observation.search_route === ROUTE && q.search_observation.comparable_with_previous === false));
  assert.match(first.diff_from_last, /同一条件の増減比較は不可/);
  const machine = { ...past.at(-1), date: plus(next, 7) }, then = summarize([...past, first, machine]);
  const second = buildSnapshot(at(plus(next, 14), { history: then }));
  assert.match(second.diff_from_last, new RegExp(`前回 ${machine.date} から7日後。同じ経路の直近は ${next}。`));
  assert.ok(second.queries.every((q) => !('comparable_with_previous' in q.search_observation)));
});

test('6語がそろわない・同じ日・日をまたいだ貼り付けでは作らず、10日を超えたら理由を求める', () => {
  assert.throws(() => buildSnapshot(at(next, { pages: pages.slice(1) })), /そろっていない/);
  assert.throws(() => buildSnapshot(at(last)), /もうある/);
  assert.throws(() => buildSnapshot(at(next, { from: `${plus(next, -2)}T00:00:00Z` })), /貼り直す/);
  assert.equal(gapFor(history, plus(last, MAX_GAP_DAYS)), null);
  const late = plus(last, MAX_GAP_DAYS + 1);
  assert.throws(() => gapFor(history, late, ' '), /理由/);
  const gap = gapFor(history, late, '原因は\n不明');
  assert.deepEqual(gap, { from: last, to: late, days: MAX_GAP_DAYS + 1, why: '原因は 不明' });
  assert.deepEqual(validate([...past, buildSnapshot(at(late))], queries, new Date(`${late}T02:00:00Z`), [...acknowledged, gap]).problems, []);
});

test('決まりは検査の側と同じで、道具は通信せず、毎日の先読みが配る', () => {
  assert.equal(MAX_GAP_DAYS, CHECK_MAX);
  for (const q of [...queries, '"Captio 代替"']) assert.equal(normalizeQuery(q), normalizeMentionQuery(q));
  const html = render({ made: '2026-12-23T00:00:00Z', queries, history, gaps: { acknowledged: ['</script><b>'] } });
  assert.match(html, /default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'/);
  assert.equal(html.split('</script>').length, 3);
  assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|document\.write|\bfetch\(|XMLHttpRequest|sendBeacon|<img|<link|\bimport\b[^\n]*from/);
  const inside = spawnSync(process.execPath, [path.join(ROOT, 'growth/scripts/mentions-paste-tool.mjs'), '--out', path.join(ROOT, 'docs/x.html')]);
  assert.equal(inside.status, 2);
  assert.match(fs.readFileSync(path.join(ROOT, '.github/workflows/date-lookahead.yml'), 'utf8'), /mentions-paste-tool\.mjs --out "\$RUNNER_TEMP\/mentions-paste-tool\.html"/);
});
