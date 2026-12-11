// Run from any directory with node scripts/check-link-depth.mjs.
// Only count rendered anchors to sitemap pages. A language switch is a valid
// site-wide path, but readers should never need one within their own locale.
import { readFileSync } from 'node:fs';
import { linkedPages, pageKey } from './lib/seo-site.js';

const origin = 'https://simplememofast.com';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const registry = JSON.parse(read('data/i18n/pages.json'));
const homes = registry.pages.find(group => group.source === 'index.html').pages;
const roots = new Map(Object.entries(homes).map(([lang, file]) => [lang, pageKey('/' + file)]));

function locations(file) {
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, '');
  const urls = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(match => new URL(match[1]));
  if (!urls.length || urls.some(url => url.origin !== origin)) throw Error('Invalid sitemap: ' + file);
  return urls.map(url => decodeURIComponent(url.pathname));
}

const graph = new Map();
for (const sitemap of locations('sitemap.xml')) {
  for (const path of locations(sitemap.slice(1))) {
    const file = path.slice(1) + (path.endsWith('/') ? 'index.html' : '.html');
    const key = pageKey(path);
    if (graph.has(key)) throw Error('Duplicate page: ' + key);
    const lang = [...roots].find(([, root]) =>
      root !== '/' && (root === key || key.startsWith(root + '/')))?.[0] ?? 'ja';
    graph.set(key, { path, lang, links: linkedPages(read(file), path, origin) });
  }
}

function check(start, lang) {
  if (!graph.has(start)) throw Error('Missing homepage: ' + start);
  const include = page => !lang || page.lang === lang;
  const distance = new Map([[start, 0]]);
  const queue = [start];
  for (const key of queue) {
    for (const next of graph.get(key).links) {
      if (!graph.has(next) || distance.has(next) || !include(graph.get(next))) continue;
      distance.set(next, distance.get(key) + 1);
      queue.push(next);
    }
  }
  const counts = {};
  for (const [key, page] of graph) {
    if (!include(page)) continue;
    const depth = distance.get(key) ?? Infinity;
    counts[depth] = (counts[depth] ?? 0) + 1;
    if (depth > 3) {
      console.error(start, '→', page.path, depth);
      process.exitCode = 1;
    }
  }
  console.log(lang ?? 'site', counts);
}

check('/');
for (const [lang, root] of roots) check(root, lang);
