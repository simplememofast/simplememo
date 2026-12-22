#!/usr/bin/env node
/**
 * ページの HTML に直接書いてあるスクリプトが、知らないうちに増えないようにする。
 *
 *   node scripts/check-inline-scripts.mjs --check
 *   node scripts/check-inline-scripts.mjs --write      # 増えた物を読んで確かめてから、台帳を合わせる
 *   node scripts/check-inline-scripts.mjs --selftest
 *
 * 見る物は2つ。どちらも data/inline-scripts.json に載っている物だけを通す。
 *   - `<script>` の中身。1文字でも違えば別の物と数える（台帳には sha256）
 *   - `onclick` などの属性・`javascript:` のリンク・`srcdoc`。書いてあるとおりの文で数える
 *
 * ページは2,500を超えるが、種類は数十しか無い。だから増えたときには必ず理由があり、
 * 1つずつ読める。ページの数は見ない（同じ物を使うページが増えても、台帳は変わらない）。
 *
 * `src` のある物・JSON-LD・中身が空の目印（functions/lib/ga-loaders.js が中身を入れる）は数えない。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assert, run as runScenarios } from './lib/selftest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = path.join(ROOT, 'data/inline-scripts.json');
const { collectHtmlFiles } = createRequire(import.meta.url)('./lib/site-files');

const TAG = /<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const SCRIPT_END = /<\/script\s*>/gi;

function attributesOf(text) {
  return [...text.matchAll(ATTRIBUTE)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '']);
}

/** 1ページぶん。`scripts` は中身、`attributes` は `名前="値"` の文。 */
export function inlineCode(html) {
  const scripts = []; const attributes = [];
  // コメントの中は動かない。位置は使わないので、消してから読む。
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  TAG.lastIndex = 0;
  for (let tag = TAG.exec(text); tag; tag = TAG.exec(text)) {
    const attrs = attributesOf(tag[2]);
    for (const [name, value] of attrs) {
      if (/^on[a-z]+$/.test(name) || name === 'srcdoc' || /^\s*javascript:/i.test(value)) {
        attributes.push(`${name}="${value}"`);
      }
    }
    if (tag[1].toLowerCase() !== 'script') continue;
    SCRIPT_END.lastIndex = TAG.lastIndex;
    const end = SCRIPT_END.exec(text);
    const body = text.slice(TAG.lastIndex, end ? end.index : text.length);
    TAG.lastIndex = end ? SCRIPT_END.lastIndex : text.length;
    const has = new Map(attrs);
    if (has.has('src') || has.get('type') === 'application/ld+json' || !body.trim()) continue;
    scripts.push(body);
  }
  return { scripts, attributes };
}

const digest = (body) => crypto.createHash('sha256').update(body).digest('hex');
const opening = (body) => body.trim().split('\n')[0].trim().slice(0, 80);

/** 種類ごとに、最初に見つけたページを1つ覚える。`pages` は [名前, HTML] の並び。 */
export function collect(pages) {
  const scripts = new Map(); const attributes = new Map();
  for (const [page, html] of pages) {
    const found = inlineCode(html);
    for (const body of found.scripts) {
      const sha256 = digest(body);
      if (!scripts.has(sha256)) scripts.set(sha256, { opening: opening(body), page });
    }
    for (const attribute of found.attributes) if (!attributes.has(attribute)) attributes.set(attribute, page);
  }
  return { scripts, attributes };
}

export function compare(found, ledger) {
  const problems = [];
  const known = new Set(ledger.attributes);
  for (const [sha256, { opening: head, page }] of found.scripts) {
    if (!Object.hasOwn(ledger.scripts, sha256)) problems.push(`台帳に無いスクリプト: ${page} — ${head}`);
  }
  for (const [attribute, page] of found.attributes) {
    if (!known.has(attribute)) problems.push(`台帳に無い属性: ${page} — ${attribute.slice(0, 160)}`);
  }
  for (const [sha256, head] of Object.entries(ledger.scripts)) {
    if (!found.scripts.has(sha256)) problems.push(`どのページにも無いスクリプトが台帳に残っている: ${sha256.slice(0, 12)} — ${head}`);
  }
  for (const attribute of known) {
    if (!found.attributes.has(attribute)) problems.push(`どのページにも無い属性が台帳に残っている: ${attribute.slice(0, 160)}`);
  }
  return problems;
}

export function toLedger(found, comment) {
  const scripts = [...found.scripts].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    $comment: comment,
    scripts: Object.fromEntries(scripts.map(([sha256, { opening: head }]) => [sha256, head])),
    attributes: [...found.attributes.keys()].sort(),
  };
}

const COMMENT = [
  'ページの HTML に直接書いてあるスクリプトと、onclick などの属性の、今ある種類の全部。',
  'scripts は中身の sha256 と冒頭の1行、attributes は書いてあるとおりの文。',
  '手で書かない。増えた物を読んで確かめてから `node scripts/check-inline-scripts.mjs --write`。',
];

function sitePages() {
  const files = collectHtmlFiles(ROOT, { skipDirs: ['node_modules', '.git', 'screenshots'], skipFiles: [] }).sort();
  return files.map((file) => [path.relative(ROOT, file), fs.readFileSync(file, 'utf8')]);
}

const readLedger = () => JSON.parse(fs.readFileSync(LEDGER, 'utf8'));

const SCENARIOS = [
  ['直接書いたスクリプトと属性を拾う', () => {
    const { scripts, attributes } = inlineCode('<script>a()</script><img alt="x > y" onload="b()"><a onclick=c()>x</a>'
      + "<p ONCLICK='d()'></p><img/onerror=e()>");
    assert(scripts.join() === 'a()', scripts.join());
    assert(attributes.join('|') === 'onload="b()"|onclick="c()"|onclick="d()"|onerror="e()"', attributes.join('|'));
  }],
  ['`javascript:` のリンクと srcdoc も拾う', () => {
    const { attributes } = inlineCode('<a href=" JavaScript:x()">x</a><iframe srcdoc="<b>y</b>"></iframe>');
    assert(attributes.length === 2, attributes.join('|'));
  }],
  ['`<script src>` に付いた属性は拾い、中身は数えない', () => {
    const { scripts, attributes } = inlineCode('<script src="/js/a.js" onerror="f()"></script>');
    assert(scripts.length === 0 && attributes.join() === 'onerror="f()"', JSON.stringify({ scripts, attributes }));
  }],
  ['JSON-LD・空の目印・コメント・文の中の「on=」は数えない', () => {
    const { scripts, attributes } = inlineCode('<script type="application/ld+json">{"a":1}</script>'
      + '<script type="text/plain" data-ga4="x"></script><!-- <script>old()</script><b onclick="x"> -->'
      + '<meta content="turn it on = yes"><p>onclick="文章"</p>');
    assert(scripts.length + attributes.length === 0, JSON.stringify({ scripts, attributes }));
  }],
  ['スクリプトの文字列の中のタグを、属性として数えない', () => {
    const { scripts, attributes } = inlineCode('<script>x.innerHTML = \'<b onclick="y()">\'</script>');
    assert(scripts.length === 1 && !attributes.length, JSON.stringify({ scripts, attributes }));
  }],
  ['**1文字違えば台帳に無い物になり、ページの名前が出る**', () => {
    const ledger = toLedger(collect([['a.html', '<script>a(1)</script>']]), []);
    const problems = compare(collect([['a.html', '<script>a(1)</script>'], ['b/c.html', '<script>a(2)</script>']]), ledger);
    assert(problems.length === 1 && problems[0].includes('b/c.html'), problems.join('\n'));
  }],
  ['**台帳に無い属性も落ちる**', () => {
    const problems = compare(collect([['a.html', '<b onclick="x()">']]), toLedger(collect([]), []));
    assert(problems.length === 1 && problems[0].includes('onclick="x()"'), problems.join('\n'));
  }],
  ['使われなくなった記録も落ちる（消したはずの物が、黙って戻れないように）', () => {
    const ledger = toLedger(collect([['a.html', '<script>a()</script><b onclick="x()">']]), []);
    assert(compare(collect([]), ledger).length === 2, '残った記録を見ていない');
  }],
  ['同じ物を使うページが増えても、台帳は変わらない', () => {
    const one = '<script>a()</script><b onclick="x()">';
    assert(compare(collect([['a.html', one], ['b.html', one]]), toLedger(collect([['a.html', one]]), [])).length === 0, '増えた扱いになる');
  }],
];

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--selftest')) process.exit(runScenarios(SCENARIOS) === 0 ? 0 : 1);

  const found = collect(sitePages());
  if (process.argv.includes('--write')) {
    fs.writeFileSync(LEDGER, `${JSON.stringify(toLedger(found, COMMENT), null, 2)}\n`);
    console.log(`data/inline-scripts.json を書いた（スクリプト ${found.scripts.size} 種、属性 ${found.attributes.size} 種）`);
    process.exit(0);
  }
  const problems = compare(found, readLedger());
  if (problems.length) {
    console.error('ページに直接書いたスクリプトが、台帳と違う:');
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('\n増えた物を読んで確かめ、意図した変更なら次を同じコミットに入れる:');
    console.error('  node scripts/check-inline-scripts.mjs --write');
    process.exit(1);
  }
  console.log(`ページに直接書いたスクリプト: ${found.scripts.size} 種、属性: ${found.attributes.size} 種 — すべて台帳どおり`);
}
