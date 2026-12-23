// The Cloudflare article route: one article per run, published only after the owner approved its exact text.
// (pure functions, no I/O). scripts/autopilot-publish.mjs --route cloudflare applies them before anything is pushed.
//
// It is narrower than the Actions route: pages, their translations, images and the page registries. No scripts,
// workflows, styles, redirects, run ledgers or deletions. It names no repairs and never touches a containment.
// The owner reads the visible text and the outside links, not the markup, so markup that could act on a reader
// (a script, a frame, a form, an event handler) must already exist on main.

export const ARTICLE_ROUTE = Object.freeze({ name: 'cloudflare', stop: 'cloudflare', branchPrefix: 'claude/article-' });
const LOCALE = '(?:ar|en|es|id|ko|pt-BR|tr|zh|zh-Hant)';
const ALLOWED = [
  new RegExp(`^(?:${LOCALE}/)?(?:obsidian|blog|vs)/(?:[a-z0-9-]+/)*[a-z0-9-]+\\.html$`),
  /^assets\/img\/(?:[a-z0-9-]+\/)*[A-Za-z0-9-]+\.(?:png|jpg|webp)$/,
  /^data\/i18n\/(?:translations|overrides)\/[A-Za-z-]+\.json$/,
];
const ALLOWED_FILES = new Set(['data/i18n/pages.json', 'data/content-graph.json', 'growth/content/coverage-queue.json',
  'sitemap.xml', 'sitemap-ja.xml', 'sitemap-en.xml', 'sitemap-locales.xml']);

/** Why this route may not carry the change, or null. status: git's A, M, D, T. */
export function articlePathReason(file, status) {
  if (status !== 'A' && status !== 'M') return 'article_deletion';
  return ALLOWED_FILES.has(file) || ALLOWED.some(re => re.test(file)) ? null : 'article_path';
}

// The translation catalogs hold every page's units (about 10 MB each in 2026-12), so the per-file and total limits of
// lib/autopilot-paths.mjs refuse any article with its translations. Here they are measured by growth instead: one
// article adds well under 1 MB to each. Every other file keeps the shared limits.
const CATALOG = /^data\/i18n\/(?:translations|overrides)\/[A-Za-z-]+\.json$/;
export const MAX_CATALOG_BYTES = 16 * 1024 * 1024;
export const MAX_CATALOG_GROWTH = 1024 * 1024;
export const isCatalog = file => CATALOG.test(file);
/** size: the new blob; before: the same file on main, 0 when it is not there. */
export const catalogSizeReason = (size, before) => (!Number.isInteger(size) || !Number.isInteger(before)
  || size > MAX_CATALOG_BYTES || Math.abs(size - before) > MAX_CATALOG_GROWTH ? 'article_catalog_size' : null);

export function validateArticleRequest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { code: 'request_shape' };
  if (Object.keys(raw).some(key => !['action', 'title', 'body'].includes(key))) return { code: 'request_unknown_field' };
  if (raw.action !== 'pr') return { code: 'request_action' };
  const clean = text => text.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 200 || /[\u0000-\u001f\u007f]/.test(raw.title)) return { code: 'request_title' };
  if (typeof raw.body !== 'string' || raw.body.length > 30_000) return { code: 'request_body' };
  return { request: { action: 'pr', title: clean(raw.title), body: clean(raw.body) } };
}

const TAG = /<([a-zA-Z][a-zA-Z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const RISKY_TAGS = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button', 'textarea', 'select', 'base', 'portal', 'template']);
const decode = text => text.replace(/&#(x[0-9a-f]+|\d+);?|&(colon|tab|newline);/gi, (_, n, name) => (name
  ? { colon: ':', tab: '\t', newline: '\n' }[name.toLowerCase()]
  : String.fromCodePoint(Math.min(/^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n), 0x10ffff) || 32)));

const LOADING = new Set(['img', 'source', 'video', 'audio', 'track', 'picture', 'image', 'use']);
const OWN_HOST = /^(?:https:\/\/simplememofast\.com)?\/(?!\/)/;

/**
 * Every piece of markup in a page that could act on a reader, as comparable strings. Read strictly: a script or a
 * tag inside a comment counts too, because browsers end some comments earlier than a pattern would, and a tag this
 * reader cannot parse is itself an entry.
 */
export function activeMarkup(html) {
  const found = new Set();
  const squeeze = text => text.replace(/\s+/g, ' ').trim();
  const outside = html.replace(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi, (_, attrs, body) => {
    if (!/^\s*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')\s*$/i.test(attrs)) found.add(`script ${squeeze(attrs)} ${body.trim()}`);
    return ' ';
  });
  if (/<\/?script/i.test(outside)) found.add('script unclosed');
  for (const [, rawName, attrs] of outside.matchAll(TAG)) {
    const name = rawName.toLowerCase();
    const flat = squeeze(attrs);
    const values = decode(flat).replace(/[\u0000-\u0020]/g, '');
    if (RISKY_TAGS.has(name)) found.add(`${name} ${flat}`);
    if (name === 'meta' && /http-equiv/i.test(flat)) found.add(`meta ${flat}`);
    if (name === 'link' && !/\brel\s*=\s*["']?(?:canonical|alternate)\b/i.test(flat)) found.add(`link ${flat}`);
    // Quoted values are dropped first, so a word in an alt text is not an attribute name.
    const names = flat.replace(/"[^"]*"|'[^']*'/g, '"" ');
    if (/(?:^|[\s/"'])(?:on[a-z]+|srcdoc|formaction|ping)\s*=/i.test(names)) found.add(`handler ${name} ${flat}`);
    if (/(?:java|vb)script:/i.test(values) || /(?:href|src|action|to|values)=["']?data:/i.test(values)) found.add(`url ${name} ${flat}`);
    if (LOADING.has(name)) for (const [, a, b, c] of flat.matchAll(/(?:^|\s)(?:src|srcset|poster|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      const value = decode(a ?? b ?? c ?? '').trim();
      if (value && !value.startsWith('#') && !value.split(',').every(part => OWN_HOST.test(part.trim()))) found.add(`outside ${name} ${value}`);
    }
  }
  for (const [text] of outside.replace(TAG, ' ').matchAll(/<[a-zA-Z][\s\S]{0,80}/g)) found.add(`unparsed ${squeeze(text)}`);
  return found;
}

/** True when the page holds active markup that no page of main holds. known: a Set from activeMarkup over main. */
export const addsActiveMarkup = (html, known) => [...activeMarkup(html)].some(item => !known.has(item));
