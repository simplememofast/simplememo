/**
 * 登録状態の検査が、リポジトリから読む物（サイトマップ・ページの数値・触ってはいけないページ）。
 * 読めない・形が違うときは必ず例外にする。空の一覧を「問題なし」として返さない。
 */
import fs from 'node:fs';
import path from 'node:path';
import { OPEN_STATUSES, ROOT } from './ledger.mjs';
import { listSnapshots, loadSnapshot, toPath } from './gsc.mjs';
import { linkedPages, pageKey } from '../../scripts/lib/seo-site.js';
import { ORIGIN } from './index-status.mjs';

const PRICING = '/obsidian/pricing/';
const fail = code => Object.assign(new Error(code), { code });
const reader = root => file => fs.readFileSync(path.join(root, file), 'utf8');

/** sitemap.xml が指すサイトマップの全ページ。url は掲載どおり、path は復号したもの。 */
export function readPages(root = ROOT) {
  const read = reader(root), registry = JSON.parse(read('data/i18n/pages.json'));
  const homes = Object.entries(registry.pages.find(g => g.source === 'index.html')?.pages ?? {})
    .map(([lang, file]) => [lang, pageKey(`/${file}`)]).filter(([, home]) => home !== '/');
  if (!homes.length) throw fail('pages_unreadable');
  const locations = file => {
    const urls = [...read(file).replace(/<!--[\s\S]*?-->/g, '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1].replace(/&amp;/g, '&'));
    if (!urls.length || urls.some(u => new URL(u).origin !== ORIGIN)) throw fail('sitemap_invalid');
    return urls;
  };
  const pages = [], seen = new Set();
  for (const map of locations('sitemap.xml').map(u => new URL(u).pathname.slice(1))) {
    for (const url of locations(map)) {
      const page = decodeURIComponent(new URL(url).pathname);
      if (seen.has(page)) throw fail('sitemap_invalid');
      seen.add(page);
      const key = pageKey(page), lang = homes.find(([, home]) => key === home || key.startsWith(`${home}/`))?.[0] ?? 'ja';
      pages.push({ url, path: page, map, lang, file: page.slice(1) + (page.endsWith('/') ? 'index.html' : '.html') });
    }
  }
  return pages;
}

/** 検索結果に出た記録が一度でもあるページ。記録が1つも読めないときは「全部なし」にせず落とす。 */
export function shownPages() {
  const shown = new Set(listSnapshots().flatMap(label => loadSnapshot(label).pages).filter(r => r.impressions > 0).map(r => toPath(r.page)));
  if (!shown.size) throw fail('snapshots_unreadable');
  return shown;
}

/**
 * ページの数値: 公開日（JSON-LD の datePublished）・同じ言語の本文から張られたリンクの数・本文の字数。
 * リンクの数え方は seo-check と同じ linkedPages を使う。共通の帯（nav・header・footer）は除く。
 */
export function readFacts(pages, root = ROOT) {
  const read = reader(root), facts = new Map(), byKey = new Map(), outgoing = [];
  for (const page of pages) {
    const html = read(page.file);
    const body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(nav|header|footer)\b[\s\S]*?<\/\1\s*>/gi, ' ');
    const main = body.match(/<main\b[\s\S]*?<\/main\s*>/i)?.[0] ?? body;
    const fact = { pub: html.match(/"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/)?.[1] ?? null, links: 0,
      chars: main.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().length };
    facts.set(page.path, fact);
    byKey.set(pageKey(page.path), { page, fact });
    outgoing.push([page, linkedPages(body, page.path, ORIGIN)]);
  }
  for (const [from, keys] of outgoing) for (const key of keys) {
    const to = byKey.get(key);
    if (to && to.page !== from && to.page.lang === from.lang) to.fact.links++;
  }
  return facts;
}

/**
 * 「人が見るとよいページ」に出してはいけないページ: 測定中の実験（翻訳も）・ハブの保留・料金記事。
 * 料金記事の翻訳グループは、実験が閉じても常に外す（英語版は実験台帳に載っていない）。
 */
export function heldPages(today, root = ROOT) {
  const read = reader(root), json = file => JSON.parse(read(file));
  const web = file => `/${file}`.replace(/index\.html$/, '').replace(/\.html$/, '');
  const groups = json('data/i18n/pages.json').pages.map(g => Object.values(g.pages).map(web));
  const group = page => groups.find(g => g.includes(page)) ?? [page];
  const held = new Set(), add = pages => { for (const p of pages) held.add(p); };

  const experiments = json('growth/experiments/experiments.json').experiments;
  if (!Array.isArray(experiments)) throw fail('holds_unreadable');
  for (const e of experiments.filter(x => OPEN_STATUSES.includes(x.status))) {
    for (const page of [e.page, ...(e.pages ?? []), e.measurement_scope?.page]) if (typeof page === 'string' && page.startsWith('/')) add(group(page));
  }
  const hubs = json('data/topic-clusters.json').hold;
  if (!hubs || typeof hubs !== 'object') throw fail('holds_unreadable');
  for (const [lang, files] of Object.entries(hubs)) add(Object.keys(files).map(f => web(lang === 'ja' || f.startsWith(`${lang}/`) ? f : `${lang}/${f}`)));
  const deferrals = json('data/link-gate-deferrals.json').deferrals;
  if (!Array.isArray(deferrals)) throw fail('holds_unreadable');
  for (const d of deferrals.filter(x => x.until >= today)) add(group(d.page));
  const pricing = group(PRICING);
  if (!pricing.includes(PRICING) || !pricing.includes(`/en${PRICING}`)) throw fail('holds_unreadable');
  add(pricing);
  return held;
}
