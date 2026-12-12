#!/usr/bin/env node
/**
 * Generate first-paint CSS for the routes in scripts/perf/critical-css.json
 * (see scripts/critical_css.py for what is delivered and why).
 *
 *   node scripts/perf/critical_css.cjs ROUTE.html [ROUTE.html ...]   # add or regenerate routes
 *   node scripts/perf/critical_css.cjs --all                          # regenerate every listed route
 *   node scripts/perf/critical_css.cjs --remove ROUTE.html            # stop delivering for a route
 *   then: python3 scripts/sync_shared_chrome.py --write && python3 scripts/build_site_translations.py --write
 *
 * Needs `playwright` (as the other scripts/perf browser checks) and a Chromium.
 * CHROME=/path/to/chrome selects the browser binary.
 *
 * Selection: a stylesheet rule is kept when one of its selectors (dynamic
 * pseudo-classes and pseudo-elements removed) matches an element whose top is
 * within 1.5 screens of the document top, at 412x823, 375x667, 820x1180 and
 * 1440x900. Rules whose selector the browser cannot evaluate, `html`, `body`,
 * `:root` and `*`, and every non-grouping at-rule (@font-face, @keyframes, ...)
 * are always kept. Kept rules are copied verbatim, in source order, from the
 * stylesheet file, inside their original @media/@supports/@layer/@container.
 *
 * Search-CSS profile routes, the editorial homepage and pages without canonical shared
 * links are refused: they have their own delivery.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../..');
const MANIFEST = path.join(ROOT, 'scripts/perf/critical-css.json');
const OUT_DIR = 'scripts/perf/critical-css';
const FOLD = 1.5;
const VIEWS = [
  { viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true },
  { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
];
const REFUSED = new Set(['index.html', 'zh/obsidian/shortcuts-not-working/index.html']);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const RENDERED = /<style data-critical-css="[A-Za-z0-9._-]+">\n[^<]*\n<\/style>\n<link rel="stylesheet" href="(\/[^"<>\s]+)" media="print" onload="this\.media='all'"><noscript>(<link (?:rel="stylesheet" href="\1"|href="\1" rel="stylesheet")\/?>)<\/noscript>/g;
// critical_css.py also adds one fragment re-scroll script, the offscreen-chapter block, a hero preload and the late-stylesheet loader; strip them too.
const normalize = html => html.replace(/<script data-critical-css-fragment>[^<]*<\/script>\n/, '').replace(/<style data-critical-css-defer>[^<]*<\/style>\n<script data-critical-css-defer>[^<]*<\/script>\n/, '').replace(/<link rel="preload" as="image" (?:href="[^"<>]*"|imagesrcset="[^"<>]*" imagesizes="[^"<>]*") type="image\/webp" fetchpriority="high" data-critical-css-hero="">\n/, '').replace(/<script data-critical-css-late>[^<]*<\/script>/, '').replace(/<script type="text\/plain" data-critical-css-late-href="(\/[^"<>\s]+)"><\/script>/g, (_, href) => `<link rel="stylesheet" href="${href}" media="print" onload="this.media='all'">`).replace(RENDERED, (_, href, tag) => tag);

/** Same token set as critical_css.structure_tokens (tag, class, id names). */
function tokensDigest(html) {
  let text = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const tokens = new Set();
  for (const m of text.matchAll(/<([A-Za-z][A-Za-z0-9-]*)/g)) tokens.add('tag:' + m[1].toLowerCase());
  for (const m of text.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) tokens.add('class:' + c);
  for (const m of text.matchAll(/\sid="([^"]*)"/g)) tokens.add('id:' + m[1]);
  // Python sorts by code point; JS default sort of strings by UTF-16 unit matches for these ASCII-ish names.
  return sha([...tokens].sort().join('\n'));
}

/* ---------- minimal CSS splitter (strings, comments, nesting aware) ---------- */
function skip(css, i) { // whitespace and comments
  for (;;) {
    while (i < css.length && /\s/.test(css[i])) i++;
    if (css.startsWith('/*', i)) { const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 2; continue; }
    return i;
  }
}
function find(css, i, stops) { // first char in stops at depth 0, outside strings/comments
  let depth = 0, q = '';
  for (; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (css.startsWith('/*', i)) { const e = css.indexOf('*/', i + 2); i = (e < 0 ? css.length : e + 2) - 1; continue; }
    if (depth === 0 && stops.includes(c)) return i;
    if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
  }
  return css.length;
}
function blockEnd(css, open) { // index of matching }
  let depth = 0, q = '';
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (css.startsWith('/*', i)) { const e = css.indexOf('*/', i + 2); i = (e < 0 ? css.length : e + 2) - 1; continue; }
    if (c === '{') depth++; else if (c === '}' && --depth === 0) return i;
  }
  throw new Error('unbalanced block');
}
const GROUP = /^@(?:-webkit-)?(?:media|supports|layer|container|document)\b/i;
function parse(css, i = 0, end = css.length) {
  const nodes = [];
  for (;;) {
    i = skip(css, i);
    if (i >= end) return nodes;
    if (css[i] === '}') return nodes;
    const stop = find(css, i, '{;}');
    if (stop >= end || css[stop] === '}') { // trailing declaration-less junk
      throw new Error('unexpected token at ' + i);
    }
    const prelude = css.slice(i, stop).trim();
    if (css[stop] === ';') { // statement at-rule
      if (!/^@charset\b/i.test(prelude)) nodes.push({ kind: 'statement', start: i, end: stop + 1 });
      i = stop + 1; continue;
    }
    const close = blockEnd(css, stop);
    if (GROUP.test(prelude)) nodes.push({ kind: 'group', start: i, open: stop, end: close + 1, children: parse(css, stop + 1, close) });
    else nodes.push({ kind: prelude.startsWith('@') ? 'at' : 'rule', start: i, end: close + 1 });
    i = close + 1;
  }
}
function select(css, nodes, keep, prefix = '') {
  let out = '';
  nodes.forEach((n, idx) => {
    const id = prefix + idx;
    if (!keep.has(id)) return;
    if (n.kind === 'group') {
      const inner = select(css, n.children, keep, id + '.');
      if (inner) out += css.slice(n.start, n.open).trim() + '{' + inner + '}\n';
    } else out += css.slice(n.start, n.end).trim() + '\n';
  });
  return out;
}
function shape(nodes) { return nodes.map(n => (n.kind === 'group' ? shape(n.children) : 0)); }

/* ---------- in-page collection ---------- */
const COLLECT = (fold) => {
  const DYN = /::?(?:before|after|marker|placeholder|selection|first-line|first-letter|backdrop|file-selector-button|-webkit-[a-z-]+|-moz-[a-z-]+)|:(?:hover|focus-visible|focus-within|focus|active|visited|target|checked|disabled|enabled|placeholder-shown|invalid|valid|link|any-link)(?![\w-])/g;
  const limit = innerHeight * fold;
  const inFold = el => (el.getBoundingClientRect().top + scrollY) < limit || el.matches('.capture-home .pricing-cards');
  const res = {};
  const shapeOf = rules => [...rules].map(r => (r.cssRules && !(r instanceof CSSStyleRule) && !(r instanceof CSSKeyframesRule) && !(r instanceof CSSPageRule) ? shapeOf(r.cssRules) : 0));
  for (const sh of document.styleSheets) {
    const n = sh.ownerNode;
    if (!n || n.tagName !== 'LINK' || !sh.href || new URL(sh.href).origin !== location.origin) continue;
    const keep = [];
    const walk = (rules, prefix) => {
      let any = false;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i], id = prefix + i;
        if (r.cssRules && !(r instanceof CSSStyleRule) && !(r instanceof CSSKeyframesRule) && !(r instanceof CSSPageRule)) {
          if (walk(r.cssRules, id + '.')) { keep.push(id); any = true; }
          continue;
        }
        if (!(r instanceof CSSStyleRule)) { keep.push(id); any = true; continue; }
        let k = false;
        for (let s of r.selectorText.split(/,(?![^(]*\))/)) {
          s = s.trim().replace(DYN, '').trim();
          if (!s || /^(?:html|body|:root|\*)$/.test(s)) { k = true; break; }
          try { for (const el of document.querySelectorAll(s)) if (inFold(el)) { k = true; break; } } catch (e) { k = true; }
          if (k) break;
        }
        if (k) { keep.push(id); any = true; }
      }
      return any;
    };
    try { walk(sh.cssRules, ''); res[new URL(sh.href).pathname] = { keep, shape: shapeOf(sh.cssRules) }; } catch (e) { res[new URL(sh.href).pathname] = null; }
  }
  return res;
};

function serve(overlay) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.json': 'application/json', '.mp4': 'video/mp4' };
  return http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    let file = path.join(ROOT, p);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) { p = path.join(p, 'index.html'); file = path.join(ROOT, p); }
    else if (!fs.existsSync(file) && fs.existsSync(file + '.html')) { p += '.html'; file += '.html'; }
    if (overlay.has(p)) { res.writeHead(200, { 'content-type': types['.html'] }); return res.end(overlay.get(p)); }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}
const urlFor = rel => '/' + rel.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');

async function main() {
  const args = process.argv.slice(2);
  const manifest = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};
  if (args[0] === '--remove') { for (const r of args.slice(1)) delete manifest[r]; return write(manifest); }
  const routes = args[0] === '--all' ? Object.keys(manifest) : args;
  if (!routes.length) throw new Error('usage: critical_css.cjs ROUTE.html ... | --all | --remove ROUTE.html');
  const profiles = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/perf/search-css-profiles.json'), 'utf8'));
  const overlay = new Map();
  const canon = {};
  for (const r of routes) {
    if (REFUSED.has(r) || profiles[r]) throw new Error(`${r}: has its own CSS delivery`);
    const source = fs.readFileSync(path.join(ROOT, r), 'utf8');
    const canonical = /data-(?:install-path|note-flight)=/.test(source) ? require('node:child_process').execFileSync('python3', [
      '-B', '-c', 'import install_path,note_flight,sys;route=sys.argv[1];sys.stdout.write(install_path.normalize(note_flight.normalize(sys.stdin.read(),route),route))', r,
    ], { cwd: path.join(ROOT, 'scripts'), input: source, encoding: 'utf8' }) : source;
    const html = normalize(canonical);
    if (html.includes('data-critical-css')) throw new Error(`${r}: modified first-paint block`);
    canon[r] = html; overlay.set(r, html);
  }
  const server = serve(overlay); await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const cssCache = {};
  const failures = [];
  try {
    for (const r of routes) {
      const head = canon[r].split('</head>')[0];
      const tags = [...head.matchAll(/<link (?:rel="stylesheet" href="\/(assets\/css\/[A-Za-z0-9._-]+\.css)\?v=([0-9a-f]{10})"|href="\/(assets\/css\/[A-Za-z0-9._-]+\.css)\?v=([0-9a-f]{10})" rel="stylesheet")\/?>/g)];
      if (!tags.length) { failures.push(`${r}: no canonical shared stylesheet`); continue; }
      const keep = {};
      for (const v of VIEWS) {
        const ctx = await browser.newContext({ ...v, reducedMotion: 'no-preference' });
        await ctx.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        const page = await ctx.newPage();
        await page.goto(base + urlFor(r), { waitUntil: 'load', timeout: 60000 });
        await page.waitForTimeout(300);
        const got = await page.evaluate(`(${COLLECT})(${FOLD})`);
        await ctx.close();
        for (const [p, v2] of Object.entries(got)) {
          if (!v2) { keep[p] = null; continue; }
          if (keep[p] === null) continue;
          keep[p] ||= { ids: new Set(), shape: v2.shape };
          v2.keep.forEach(id => keep[p].ids.add(id));
        }
      }
      const sheets = [];
      let bad = null;
      for (const [, s1, v1, s2, v2] of tags) {
        const src = s1 || s2, v = v1 || v2;
        const file = path.join(ROOT, src);
        const css = fs.readFileSync(file, 'utf8');
        const sourceSha = sha(fs.readFileSync(file));
        if (sourceSha.slice(0, 10) !== v) { bad = `${src}: ?v= does not match its content`; break; }
        const k = keep['/' + src];
        if (!k) { bad = `${src}: rules not readable`; break; }
        cssCache[src] ||= parse(css);
        if (JSON.stringify(shape(cssCache[src])) !== JSON.stringify(k.shape)) { bad = `${src}: source and browser rule lists differ`; break; }
        let crit = select(css, cssCache[src], k.ids).trim();
        if (crit.includes('<')) { bad = `${src}: unsafe selection`; break; }
        if (!crit) crit = '/* no first-screen rules */'; // still deferred; nothing of it shows on the first screen
        const critSha = sha(crit);
        const rel = `${OUT_DIR}/${critSha.slice(0, 16)}.css`;
        fs.mkdirSync(path.join(ROOT, OUT_DIR), { recursive: true });
        fs.writeFileSync(path.join(ROOT, rel), crit);
        sheets.push({ source: src, source_sha256: sourceSha, critical: rel, critical_sha256: critSha });
      }
      if (bad) { failures.push(`${r}: ${bad}`); delete manifest[r]; continue; }
      manifest[r] = { tokens_sha256: tokensDigest(canon[r]), sheets };
      console.log(`${r}: ${sheets.length} stylesheets, ${sheets.reduce((n, s) => n + fs.statSync(path.join(ROOT, s.critical)).size, 0)} bytes inline`);
    }
  } finally { await browser.close(); server.close(); }
  write(manifest);
  if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
}
function write(manifest) {
  const sorted = Object.fromEntries(Object.keys(manifest).sort().map(k => [k, manifest[k]]));
  fs.writeFileSync(MANIFEST, JSON.stringify(sorted, null, 1) + '\n');
  // Drop inline files no route references any more.
  const used = new Set(Object.values(sorted).flatMap(e => e.sheets.map(s => s.critical)));
  const dir = path.join(ROOT, OUT_DIR);
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (!used.has(`${OUT_DIR}/${f}`)) fs.unlinkSync(path.join(dir, f));
}
main().catch(e => { console.error(e.stack || e); process.exit(1); });
