#!/usr/bin/env node
/**
 * Generate — and decode back — the desktop QR codes under assets/img/.
 *
 *   npm i --no-save qrcode jsqr
 *   node scripts/generate-qr-codes.mjs [--check]
 *
 * The codes exist because roughly a third of App Store clicks come from
 * desktop, where the badge opens a page the visitor cannot install from
 * (21 of 60 in the 2026-07-13..08-09 GA4 window). See
 * growth/reports/2026-08-10-desktop-dead-end.md.
 *
 * They are generated rather than hand-placed for the same reason the GSC
 * snapshots are committed: an artefact nobody can reproduce is one nobody can
 * check. `--check` re-derives the module matrix from the SVG that actually
 * shipped and decodes it with an independent decoder, so an encoder fault or a
 * bad write shows up rather than being taken on trust.
 *
 * CI decodes the shipped SVGs against their actual referring pages and the CPP
 * map. Install qrcode@1.5.4 and jsqr@1.4.0 before generating or checking.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import siteFiles from './lib/site-files.js';
import localizedSources from './lib/localized-sources.js';

const require = createRequire(import.meta.url);
const { collectHtmlFiles, toUrlPath } = siteFiles;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets/img');
const APP_ID = 'id6758438948';

/**
 * Provider token from App Store Connect's own campaign-link generator
 * (Analytics → Acquisition → Campaigns → +). Not a secret — it ships in every
 * public campaign link — and NOT the vendor number, which is a different
 * identifier used for sales reports. Without it, App Analytics recorded nothing
 * for any `ct` token: the Campaigns page read "not enough data" across 90 days.
 */
const PROVIDER_TOKEN = '128498560';

/**
 * Pages carrying a desktop QR. `en: true` adds a US storefront code.
 * `intl` adds a separate US code when generated translations use a different
 * custom product page from the English article. `placement` defaults to
 * `qr` — the code that sits under the page's closing CTA — and a page may
 * repeat with another placement to carry a second code elsewhere.
 */
export const QR_PAGES = [
  { slug: 'vs-logseq',                   en: true },
  { slug: 'obsidian',                    en: true },
  // The desktop guide cohort shares one campaign per storefront. A new route
  // can only reuse the code while all pages resolve to the same approved CPP.
  { slug: 'obsidian-guides',             en: true },
  { slug: 'obsidian-examples',           en: true },
  { slug: 'memo-examples',               en: true },
  { slug: 'blog-best-memo-apps-2026',    en: true },
  { slug: 'vs-dynalist',                 en: true },
  { slug: 'blog-free-memo-apps-ranking', en: true, intl: true },
  { slug: 'blog-offline-memo-apps',      en: true },
  { slug: 'method-second-brain',         en: true },
  { slug: 'vs-capacities',               en: true },
  { slug: 'apple-watch',                 en: true },
  { slug: 'obsidian-logseq',             en: true },
  { slug: 'obsidian-getting-started',    en: true },
  { slug: 'obsidian-compare',           en: true },
  { slug: 'obsidian-vault',             en: true },
  { slug: 'obsidian-plugins',           en: true },
  { slug: 'obsidian-plugins-dataview',  en: true },
  { slug: 'obsidian-pricing',            en: true },
  { slug: 'obsidian-sync',               en: true },
  { slug: 'obsidian-sync-icloud',        en: true },
  { slug: 'obsidian-sync-official',      en: true },
  // Added 2026-08-11 on request. Fewer search clicks than the original nine
  // (6 against 20-38 in the 2026-08-11 snapshot), so expect little volume — but a
  // QR costs nothing and this is the page the whole measurement workstream feeds
  // into. Someone reading a launch-speed benchmark is already comparison shopping.
  { slug: 'blog-fastest-memo-app-benchmark', en: true },
  // Added 2026-08-12 ahead of the 2026-08-18 PR TIMES release, which points
  // readers at /siri/. This page gets two codes rather than the usual one: press
  // release traffic skews desktop and lands on the hero, and /siri/ is long
  // enough that the closing CTA is a full article away. A visitor who arrives
  // from the release already wanting the app should not have to read to the end
  // to find a way in. Separate placements so App Store Connect can say which of
  // the two is actually scanned — the only place a QR is visible at all.
  { slug: 'siri', en: true },
  { slug: 'siri', en: true, placement: 'hero-qr' },
  // /download/ — the one page whose entire job is to hand a desktop reader a
  // way onto their phone, so the QR is the primary element rather than a
  // fallback under a badge. Ships both languages in one document.
  { slug: 'download', en: true },
  // /autopilot/ — the landing page the press release points at. Release traffic
  // skews desktop, and a reader who gets to the bottom of the ledger has already
  // decided whether the app is worth a look. The page has been translated since
  // 2026-10-08; the translations carry the second code.
  { slug: 'autopilot', en: true },
  // Preserve the older campaign labels when bringing these two codes under verification.
  { slug: 'ai-tags', en: true, campaigns: { jp: 'ai-tags-qr-ja', en: 'ai-tags-qr-en' } },
  // Added 2026-11-12 with the homepage redesign. Search visits to the site are split
  // roughly evenly between desktop and mobile, and the homepage had no way onto a phone
  // for a desktop reader. The same code sits in the hero and the closing CTA (desktop
  // widths only). Japanese only: the English homepage is unchanged in this release.
  { slug: 'home', en: false },
];

/** Campaign token follows the site convention: <slug>-<lang>__<placement>. */
export const storeUrl = (slug, lang, placement = 'qr', ppid = null, campaign = `${slug}-${lang}__${placement}`) =>
  `https://apps.apple.com/${lang === 'jp' ? 'jp' : 'us'}/app/${APP_ID}`
  + `?pt=${PROVIDER_TOKEN}&ct=${encodeURIComponent(campaign)}&mt=8`
  + (ppid ? `&ppid=${ppid}` : '');

/**
 * `qr-<slug>-<lang>.svg`, with the placement in the middle when it is not the
 * default: `hero-qr` → `qr-siri-hero-ja.svg`. The trailing `qr` is dropped
 * because the prefix already carries it, and so the twelve codes that shipped
 * before placements existed keep the filenames the pages reference.
 */
const fileFor = (slug, lang, placement = 'qr') => {
  const where = placement.replace(/-?qr$/, '');
  return `qr-${slug}${where ? `-${where}` : ''}-${lang === 'jp' ? 'ja' : lang}.svg`;
};

/** Match the real page path, not a filename slug: some EN codes moved to /en/. */
export function cppForQr(pagePath, map) {
  const sourcePath = localizedSources.sourceRouteOf(pagePath);
  const cpp = map.cpps.find((row) => row.match.some((re) => new RegExp(re).test(sourcePath)));
  if (!cpp?.ppid || cpp.asc_visible === false) return null;
  if (cpp.asc_state !== 'APPROVED' || cpp.asc_visible !== true
      || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cpp.ppid)) {
    throw new Error(`${pagePath}: QR requires a valid, approved, visibly enabled CPP observation`);
  }
  return cpp.ppid;
}

export function qrReferences(html, pagePath) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return [...clean.matchAll(/<img\b[^>]*>/gi)].flatMap(([tag]) => {
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!src) return [];
    const url = new URL(src, `https://simplememofast.com${pagePath}`);
    return url.origin === 'https://simplememofast.com'
      && /^\/assets\/img\/qr-[^/]+\.svg$/.test(url.pathname)
      ? [path.posix.basename(url.pathname)] : [];
  });
}

export function buildTargets(pages, map, definitions = QR_PAGES) {
  const owners = new Map();
  for (const { pagePath, html } of pages) {
    for (const file of qrReferences(html, pagePath)) {
      if (!owners.has(file)) owners.set(file, []);
      owners.get(file).push(pagePath);
    }
  }
  const targets = definitions.flatMap(({ slug, en, intl, placement, campaigns }) =>
    ['jp', ...(en ? ['en'] : []), ...(intl ? ['intl'] : [])].map((lang) => {
      const file = fileFor(slug, lang, placement);
      const sources = owners.get(file);
      if (!sources?.length) throw new Error(`${file}: no referring HTML page`);
      const ppids = [...new Set(sources.map((p) => cppForQr(p, map)))];
      if (ppids.length !== 1) throw new Error(`${file}: shared by pages with conflicting CPP routes`);
      return { file, sources, ppid: ppids[0], url: storeUrl(slug, lang, placement, ppids[0], campaigns?.[lang]) };
    })
  );
  for (const file of owners.keys()) {
    if (!targets.some((t) => t.file === file)) throw new Error(`${file}: referenced QR missing from generator`);
  }
  return targets;
}

export function siteTargets() {
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cpp-map.json'), 'utf8'));
  const pages = collectHtmlFiles(ROOT, {
    skipDirs: ['node_modules', 'scripts', 'docs', 'screenshots', 'admin', 'tools', 'growth'],
    tolerateReadErrors: false,
  }).map((f) => ({ pagePath: toUrlPath(ROOT, f), html: fs.readFileSync(f, 'utf8') }));
  return buildTargets(pages, map);
}

/* ── generate ──────────────────────────────────────────────────────────── */

async function generate(targets) {
  const QRCode = require('qrcode');
  for (const { file, url } of targets) {
    const svg = await QRCode.toString(url, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      // Four modules is the spec's quiet zone. An earlier revision of these
      // codes used 1 to make the code look larger in the same box; scanners
      // tolerate it unevenly, and the CSS padding around the image is not a
      // substitute because the SVG travels without it.
      margin: 4,
      width: 264,
    });
    fs.writeFileSync(path.join(OUT, file), svg);
    console.log(`  wrote ${file}`);
  }
}

/* ── check ─────────────────────────────────────────────────────────────── */

/** SVG path of horizontal runs → boolean module matrix. */
export function matrixFromSvg(svg) {
  const size = Number(svg.match(/viewBox="0 0 (\d+)/)[1]);
  const d = svg.match(/<path stroke="[^"]*" d="([^"]*)"/)[1];
  const m = Array.from({ length: size }, () => new Uint8Array(size));
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MmhH])\s*([-\d.\s]*)/g)) {
    const n = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (cmd === 'M') { [x, y] = n; }
    else if (cmd === 'm') { x += n[0]; y += n[1]; }
    else if (cmd === 'h') { for (let i = 0; i < n[0]; i++) m[Math.floor(y)][x + i] = 1; x += n[0]; }
    else if (cmd === 'H') { for (let i = x; i < n[0]; i++) m[Math.floor(y)][i] = 1; x = n[0]; }
  }
  return { m, size };
}

/** Modules → RGBA. Extra white padding keeps a thin quiet zone from being
 *  mistaken for a content fault; the quiet zone is measured separately. */
export function toRgba(m, size, scale = 8, pad = 4) {
  const w = (size + pad * 2) * scale;
  const data = new Uint8ClampedArray(w * w * 4).fill(255);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!m[r][c]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = (((r + pad) * scale + dy) * w + ((c + pad) * scale + dx)) * 4;
          data[px] = data[px + 1] = data[px + 2] = 0;
        }
      }
    }
  }
  return { data, w };
}

const MIN_QUIET_ZONE = 4;

async function check(targets) {
  const jsQR = require('jsqr');
  let bad = 0;
  for (const { file, url } of targets) {
    const p = path.join(OUT, file);
    if (!fs.existsSync(p)) { console.log(`  MISSING   ${file}`); bad++; continue; }
    const { m, size } = matrixFromSvg(fs.readFileSync(p, 'utf8'));
    const { data, w } = toRgba(m, size);
    const res = jsQR(data, w, w);

    let quiet = 0;
    while (quiet < size && !m[quiet].some(Boolean)) quiet++;

    if (!res) { console.log(`  UNREADABLE ${file}`); bad++; continue; }
    if (res.data !== url) {
      console.log(`  MISMATCH  ${file}\n     decoded:  ${res.data}\n     expected: ${url}`);
      bad++;
      continue;
    }
    if (quiet < MIN_QUIET_ZONE) {
      console.log(`  QUIET ZONE ${quiet} < ${MIN_QUIET_ZONE}  ${file}`);
      bad++;
      continue;
    }
    console.log(`  ok  quiet=${quiet}  ${file}`);
  }
  console.log(`\n${targets.length - bad} verified, ${bad} failed.`);
  return bad;
}

// **import されたときに走らせない。**export しているものを import した側が
// `--check` を持っていると、ここが `process.exit()` を呼んで
// **呼び出し側のコードを1行も走らせずに exit 0 する**（2026-08-28 に実測）。
// 検査は scripts/check-module-entry.mjs。
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
const mode = process.argv.includes('--check') ? 'check' : 'generate';
try {
  const targets = siteTargets();
  if (mode === 'generate') {
    await generate(targets);
    console.log(`\n${targets.length} code(s) written. Run node scripts/check-css-version.mjs --write, then this script with --check.`);
  }
  else process.exit(await check(targets) ? 1 : 0);
} catch (e) {
  if (e.code === 'MODULE_NOT_FOUND') {
    console.error(`Missing dependency. Install them ad hoc:\n\n  npm i --no-save qrcode@1.5.4 jsqr@1.4.0\n`);
    process.exit(2);
  }
  throw e;
}
}
