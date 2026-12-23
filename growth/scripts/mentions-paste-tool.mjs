#!/usr/bin/env node
/**
 * 固定6語の観測を、AI を使わずに人が行うための道具（1枚の HTML）を書き出す。
 *
 *   node growth/scripts/mentions-paste-tool.mjs --out <リポジトリの外のパス.html>
 *
 * 使い方は docs/ops/no-ai-runbook.md。date-lookahead.yml が毎日作って成果物に入れるので、普段は手で動かさない。
 * HTML は外へ通信しない（CSP で全部止める）。過去の記録を埋め込むので、作った時刻より後の記録は知らない。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { queriesFromReadme } from './check-mentions.mjs';
import { MAX_GAP_DAYS, MIN_RESULTS, buildSnapshot, classify, extract, gapFor, pasteProblems, summarize, urlKey } from '../lib/mentions-paste.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'growth/data/mentions');
const LIB = path.join(ROOT, 'growth/lib/mentions-paste.mjs');

/** 道具に持たせる物: 作った時刻・固定語・過去の記録の要点・欠測の台帳。 */
export function toolData(dir = DIR, now = new Date()) {
  const queries = queriesFromReadme(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'));
  const snapshots = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  if (!queries.length || !snapshots.length) throw new Error('固定語か過去の記録を読めない');
  return { made: now.toISOString(), queries, history: summarize(snapshots), gaps: JSON.parse(fs.readFileSync(path.join(dir, 'gaps.json'), 'utf8')) };
}

const STYLE = `
:root{color-scheme:light dark;font:16px/1.75 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif}
body{max-width:52rem;margin:0 auto;padding:1.5rem 1rem 6rem}
h1{font-size:1.5rem}h2{font-size:1.15rem;margin:2.5rem 0 .5rem}h3{font-size:1rem;margin:0}
section{border:1px solid #8886;border-radius:8px;padding:.75rem 1rem;margin:.75rem 0}
textarea{display:block;box-sizing:border-box;width:100%;height:3rem;margin:.5rem 0;font:inherit;resize:none}
section.ok{border-color:#2a8a4a}section.bad{border-color:#c43}
table{border-collapse:collapse;width:100%}td{border-top:1px solid #8886;padding:.5rem .5rem .5rem 0;vertical-align:top}td small{overflow-wrap:anywhere;opacity:.75}
button{font:inherit;padding:.5rem 1.25rem}code{user-select:all;background:#8882;padding:.1em .4em;border-radius:4px}
.warn{border-left:4px solid #c43;padding-left:.75rem;font-weight:700}#message{white-space:pre-wrap}[hidden]{display:none}`;

const BODY = `
<h1>6つの検索の記録をつくる</h1>
<p>毎週の「6つの検索語の観測」を、AI を使わずに記録します。貼り付けた画面はこのページの中だけで読み、題名と URL のほかは捨てます。どこへも送りません。</p>
<p id="deadline"></p>
<p id="made"></p>
<p><label><input type="checkbox" id="latest"> <a href="https://github.com/simplememofast/simplememo/tree/main/growth/data/mentions" target="_blank" rel="noreferrer noopener">GitHub の記録のフォルダ</a>を開き、いちばん新しい日付が <b id="previous"></b> だと確かめた</label></p>
<h2>1. 検索して、画面を貼り付ける</h2>
<p><b>Google にログインした、ふだんのウィンドウで行います。</b>シークレット ウィンドウやログアウトした画面では、結果の行き先の URL が隠れて読めません。</p>
<p>「検索を開く」を押し、検索結果の画面で全部選んで（⌘A / Ctrl+A）コピーし（⌘C / Ctrl+C）、下の欄に貼り付けます。1ページ目だけで、結果のページは開きません。</p>
<div id="words"></div>
<h2>2. 初めて見るページを分ける</h2>
<p id="fresh-none">まだありません。</p>
<table id="fresh"></table>
<h2>3. 記録を作る</h2>
<p id="why" hidden><label>前回から${MAX_GAP_DAYS}日を超えています。遅れた理由（分からなければ「不明」と書く）<textarea id="why-text"></textarea></label></p>
<p><button id="make">記録を作る</button></p>
<p id="message" role="status"></p>
<div id="upload" hidden>
<h2>4. 保存して、GitHub に入れる</h2>
<ol>
<li>ダウンロードのフォルダに同じ名前の古いファイルがあれば、先に消します。それから、ボタンを1つずつ押して保存します。<br><span id="files"></span></li>
<li><a href="https://github.com/simplememofast/simplememo/upload/main/growth/data/mentions" target="_blank" rel="noreferrer noopener">GitHub の置き場所</a>を開き、保存したファイルを<b id="count"></b>枠の中へ入れます。名前に「(1)」が付いた物は入れません（検査で落ちます）。</li>
<li class="warn">下の選択で「Create a new branch for this commit and start a pull request」を選びます。「Commit directly to the main branch」のままだと、検査を通らずに本番へ出ます。</li>
<li>ブランチ名を消して、これに変えます: <code id="branch"></code></li>
<li>「Propose changes」、続けて「Create pull request」を押します。</li>
<li>10分ほどで「Merged」になれば終わりです。赤いときは、<a href="https://github.com/simplememofast/simplememo/blob/main/docs/ops/no-ai-runbook.md" target="_blank" rel="noreferrer noopener">手順書</a>の「もう止まっているとき」と同じ読み方をします。</li>
</ol>
</div>`;

/** 画面の動き。HTML の中では、上に埋め込んだ mentions-paste.mjs の関数をそのまま使う。 */
function screen() {
  const { made, queries, history, gaps } = JSON.parse(document.getElementById('data').textContent);
  const $ = (id) => document.getElementById(id), make = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text ?? '' }, props);
  const pages = queries.map((q) => ({ q, rows: [], at: null, problems: ['まだ貼り付けていない'] })), chosen = new Map();
  const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const japan = (time) => `${new Date(time).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' })}（日本時間）`;
  $('previous').textContent = history.previous.date;
  $('deadline').textContent = `前回の記録は ${history.previous.date}。${japan(Date.parse(`${history.previous.date}T00:00:00Z`) + (MAX_GAP_DAYS + 1) * 86400e3)}までに次が無いと、サイトの更新が止まります。`;
  const old = Date.now() - Date.parse(made) > 2 * 86400e3;
  $('made').textContent = `この道具は ${japan(made)}に作られた物で、それより後の記録を知りません。${old ? '古いので、Date Lookahead の最新の回から取り直してください。' : ''}`;
  $('made').className = old ? 'warn' : '';

  const CHOICES = [['comparison:false', '比較記事・競合・一般の参照先'], ['mention:true', '自社のページ、または自社を紹介しているページ'], ['mention:false', '名前が似た別物・自社と無関係']];
  const rowsOf = (page) => page.rows.map((r) => ({ ...r, ...classify(page.q, r.url, history.known) }));
  /** 初めて見るページ。同じ物が2つの語に出ても、分けるのは画面に出した1回だけ。 */
  const freshRows = () => {
    const fresh = new Map();
    for (const r of pages.flatMap(rowsOf)) if (r.basis === 'new' && !fresh.has(urlKey(r.url))) fresh.set(urlKey(r.url), r);
    return fresh;
  };
  const choiceOf = (key, r) => chosen.get(key) ?? `${r.kind}:${r.us}`;
  /** 作った後に貼り直しや分け直しをしたら、案内を消す。直す前のファイルを、直した物のつもりで上げてしまうため。 */
  const changed = () => {
    if ($('upload').hidden) return;
    $('upload').hidden = true;
    $('message').textContent = '直したので、さっき作った記録は古くなりました。保存してあれば消し、もう一度「記録を作る」を押してください。';
  };
  function drawFresh() {
    const fresh = freshRows();
    $('fresh-none').hidden = fresh.size > 0;
    $('fresh').replaceChildren(...[...fresh].map(([key, r]) => {
      const line = make('tr'), what = make('td', r.title), choice = make('td'), select = make('select');
      select.setAttribute('aria-label', `${r.title} の分類`);
      select.append(...CHOICES.map(([value, text]) => make('option', text, { value })));
      select.value = choiceOf(key, r);
      select.addEventListener('change', () => { chosen.set(key, select.value); changed(); });
      what.append(document.createElement('br'), make('small', r.url));
      choice.append(select); line.append(what, choice);
      return line;
    }));
  }
  const draws = pages.map((page, i) => {
    const box = make('section'), result = make('p', ''), input = make('textarea', '', { placeholder: 'ここに貼り付け（⌘V / Ctrl+V）' });
    const few = make('label', '', { hidden: true }), tick = make('input', '', { type: 'checkbox' });
    few.append(tick, ' 画面に出ている結果は、本当にこれだけだった');
    tick.addEventListener('change', () => { page.few = tick.checked; draws.forEach((draw) => draw()); changed(); });
    input.setAttribute('aria-label', `「${page.q}」の検索結果`);
    // 貼った HTML は画面に差し込まない（差し込むと中の画像を読みに行く）。文字列として読み、題名と URL だけ残す。
    input.addEventListener('paste', (event) => {
      event.preventDefault();
      Object.assign(page, extract(event.clipboardData.getData('text/html')), { at: now(), few: false });
      tick.checked = false;
      draws.forEach((draw) => draw()); drawFresh(); changed();
    });
    input.addEventListener('input', () => { input.value = ''; });
    box.append(make('h3', `${i + 1}. ${page.q}`), make('a', '検索を開く', { href: `https://www.google.com/search?q=${encodeURIComponent(page.q)}`, target: '_blank', rel: 'noreferrer noopener' }), input, result, few);
    $('words').append(box);
    return () => {
      if (!page.at) return;
      const others = pages.filter((p) => p !== page && p.at), first = page.rows[0], last = page.rows.at(-1);
      page.problems = pasteProblems(page.q, page, others);
      // 件数のほかに問題が無いときだけ、「本当に少ない」と答えられる。
      few.hidden = page.rows.length >= MIN_RESULTS || pasteProblems(page.q, { ...page, few: true }, others).length > 0;
      box.className = page.problems.length ? 'bad' : 'ok';
      result.textContent = page.problems.length ? page.problems.join('。')
        : `${page.rows.length}件を読みました。${first ? `最初は「${first.title}」、最後は「${last.title}」。` : ''}${page.long ? `URL が長すぎる${page.long}件は除きました。` : ''}`
          + (page.more ? '' : '次のページへのリンクが見つかりません。画面のいちばん下まで選んだか確かめ、途中までだったら貼り直してください。');
    };
  });

  /** 1回押すと1つ保存するボタン。まとめて保存すると、2つ目をブラウザが止めることがある。 */
  const saver = (name, value) => {
    const button = make('button', `${name} を保存`, { type: 'button' });
    button.addEventListener('click', () => make('a', '', { href: URL.createObjectURL(new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' })), download: name }).click());
    return button;
  };
  $('why-text').addEventListener('input', changed);
  $('make').addEventListener('click', () => {
    try {
      if (!$('latest').checked) throw new Error(`はじめに、上の「GitHub の記録のフォルダ」を開き、いちばん新しい日付が ${history.previous.date} だと確かめて、印を付けてください。違う日付なら、この道具は古いので取り直します。`);
      const bad = pages.filter((p) => p.problems.length);
      if (bad.length) throw new Error(bad.map((p) => `「${p.q}」: ${p.problems.join('。')}`).join('\n'));
      const times = pages.map((p) => p.at).sort(), date = times.at(-1).slice(0, 10), fresh = freshRows();
      const decided = (r) => { if (r.basis !== 'new') return r; const [kind, us] = choiceOf(urlKey(r.url), fresh.get(urlKey(r.url))).split(':'); return { ...r, kind, us: us === 'true' }; };
      const snapshot = buildSnapshot({ pages: pages.map((p) => ({ ...p, rows: rowsOf(p).map(decided) })), queries, history, from: times[0], to: times.at(-1) });
      $('why').hidden = Date.parse(date) - Date.parse(history.previous.date) <= MAX_GAP_DAYS * 86400e3;
      const gap = gapFor(history, date, $('why-text').value);
      $('files').replaceChildren(saver(`${date}.json`, snapshot), ...(gap ? [' ', saver('gaps.json', { ...gaps, acknowledged: [...gaps.acknowledged, gap] })] : []));
      $('count').textContent = gap ? '2つとも' : '';
      $('branch').textContent = `claude/mentions-watch-${date.replaceAll('-', '')}`;
      $('upload').hidden = false;
      $('message').textContent = '記録ができました。まだ保存していません。下の 4 へ進んでください。';
    } catch (error) { $('upload').hidden = true; $('message').textContent = error.message; }
  });
}

export function render(data) {
  const lib = fs.readFileSync(LIB, 'utf8');
  if (/<\/script/i.test(lib + screen)) throw new Error('埋め込めない文字列がある');
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width"><title>6つの検索の記録をつくる</title><style>${STYLE}</style></head>
<body>${BODY}
<script type="application/json" id="data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
<script type="module">
${lib}
(${screen})();
</script></body></html>
`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const at = process.argv.indexOf('--out'), out = at > 0 && process.argv[at + 1] ? path.resolve(process.argv[at + 1]) : null;
  if (!out || !path.relative(ROOT, out).startsWith('..')) {
    console.error('使い方: node growth/scripts/mentions-paste-tool.mjs --out <リポジトリの外のパス.html>');
    process.exit(2);
  }
  fs.writeFileSync(out, render(toolData()));
  console.log(`書き出した: ${out}`);
}
