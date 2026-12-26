#!/usr/bin/env node
/**
 * OG Image Generator for simplememofast.com
 * Generates unique OG images (1200x630) for each page using Playwright.
 *
 * Usage:
 *   node scripts/generate-og-images.js              # Generate for all pages
 *   node scripts/generate-og-images.js --missing     # Only pages without custom OG image
 *   node scripts/generate-og-images.js --only index  # Generate only specific slug
 *
 * Requires: npx playwright install chromium
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { collectHtmlFiles } = require('./lib/site-files');

const ROOT_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT_DIR, 'assets', 'img', 'og');
const SKIP_DIRS = ['node_modules', 'scripts', 'docs', 'screenshots', '.git', 'admin', 'tiktok', 'en'];

// App icon as base64 data URI (read at startup)
let APP_ICON_DATA_URI = '';

function loadAppIcon() {
  const iconPath = path.join(ROOT_DIR, 'assets', 'img', 'app-icon-256.png');
  if (fs.existsSync(iconPath)) {
    const data = fs.readFileSync(iconPath);
    APP_ICON_DATA_URI = `data:image/png;base64,${data.toString('base64')}`;
  }
}

function getAllHtmlFiles(dir) {
  return collectHtmlFiles(dir, { skipDirs: SKIP_DIRS, skipFiles: ['404.html'] });
}

function getPageTitle(content) {
  const match = content.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (!match) return 'Simple Memo';
  let title = match[1].trim();
  title = title.replace(/\s*[—|]\s*Captio式シンプルメモ.*$/g, '');
  title = title.replace(/\s*[—|]\s*Obsidian連携シンプルメモ.*$/g, '');
  title = title.replace(/\s*[—|]\s*Simple Memo.*$/g, '');
  return title || 'Simple Memo';
}

function getPageSlug(filePath) {
  let relative = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/');
  relative = relative.replace(/\/index\.html$/, '').replace(/\.html$/, '');
  return relative.replace(/\//g, '-') || 'index';
}

/**
 * Smart title formatting: split into main title + subtitle for better layout
 */
function formatTitle(title, slug) {
  // Special cases for key pages
  const specialTitles = {
    'index': {
      main: 'Captio式シンプルメモ',
      sub: '自分にメール送信するメモアプリ'
    },
    // No separator in the page title, and an automatic break would split a phrase.
    'obsidian-sync-google-drive': {
      main: 'Google DriveでObsidianを同期',
      sub: 'OneDrive・Dropboxの方法と注意点も'
    },
    'blog-google-keep-shutdown': {
      main: 'Google Keepのサービス終了は本当？',
      sub: '終わった機能と今も使える機能'
    },
    'blog-line-keep-alternative': {
      main: 'LINEのKeepメモはどこ？',
      sub: '開き方・保存期間と終了したKeepとの違い'
    },
    'en-obsidian-sync': {
      main: 'How to sync Obsidian across devices',
      sub: 'Free and paid options'
    },
    'en-obsidian-sync-icloud': {
      main: 'Obsidian iCloud sync',
      sub: 'Setup and fixes for iPhone and Mac'
    },
    'en-iphone-shortcuts-email-guide': {
      main: 'Show Compose Sheet',
      sub: 'When to turn it on or off in iPhone Shortcuts'
    },
    'blog-google-keep-sharing': {
      main: 'Google Keepは他人に見られる？',
      sub: '共有相手の確認方法と外し方'
    },
    // No separator in the page title, and an automatic break would end the first line with a particle.
    'apple-watch': {
      main: 'Apple Watchでメモを音声入力',
      sub: '自分のメールへ残す方法'
    },
    // The first half of the title is too long for one line and would break inside 「キャプチャ」.
    'obsidian-quick-capture': {
      main: 'Obsidianのウィジェット',
      sub: 'iPhone・Androidでのクイックキャプチャの設定'
    },
    // No separator in the page title, and an automatic break would split 「とは」.
    'methods-second-brain': {
      main: 'セカンドブレインとは？',
      sub: '作り方とアプリの選び方'
    },
    // The first half of the title is too long for one line and would break inside 「セカンドブレイン」.
    'obsidian-second-brain': {
      main: 'Obsidianで第二の脳を作る方法',
      sub: 'セカンドブレイン・PARAの構成例'
    },
    // The first half of the title is too long for one line and would break inside 「3つ」.
    'blog-iphone-memo-mojisu': {
      main: 'iPhoneのメモの文字数を数える',
      sub: '3つの方法・貼って数える欄つき'
    },
    // No separator in the page title, and an automatic break would end the first line with a particle.
    'blog-google-keep-windows': {
      main: 'Google KeepのWindowsアプリ',
      sub: '公式アプリの有無と、デスクトップから開く方法'
    },
    // No separator in the page title, and an automatic break would split a phrase.
    'blog-email-yourself-app-comparison': {
      main: 'メモを自分にメールで送る',
      sub: 'iPhoneアプリ13本を比較（2026年12月）'
    },
    // The first half of the title is too long for one line and would leave 「る」 alone.
    'blog-memo-app-service-shutdown-risk': {
      main: 'メモアプリのサービス終了',
      sub: '長期保存の保証と、アプリ別の書き出し方'
    },
  };

  if (specialTitles[slug]) return specialTitles[slug];

  // Auto-split: if title has — or | separator, split there
  const separators = [' — ', ' | ', '｜'];
  for (const sep of separators) {
    const idx = title.indexOf(sep);
    if (idx > 0) {
      return {
        main: title.substring(0, idx),
        sub: title.substring(idx + sep.length)
      };
    }
  }

  // Long single titles: try to find a natural break point
  if (title.length > 20) {
    // Look for particles/punctuation to break at
    const breakChars = ['の', 'を', 'に', 'で', 'と', 'が', 'は', '・', '、'];
    const midpoint = Math.floor(title.length / 2);
    let bestBreak = -1;
    let bestDist = Infinity;
    for (let i = 0; i < title.length; i++) {
      if (breakChars.includes(title[i]) && Math.abs(i - midpoint) < bestDist) {
        bestDist = Math.abs(i - midpoint);
        bestBreak = i;
      }
    }
    if (bestBreak > 0 && bestBreak < title.length - 2) {
      return {
        main: title.substring(0, bestBreak + 1),
        sub: title.substring(bestBreak + 1)
      };
    }
  }

  return { main: title, sub: '' };
}

function generateHtml(title, slug) {
  const formatted = formatTitle(title, slug);
  const mainFontSize = formatted.main.length > 18 ? '46px' : '54px';
  const hasSubtitle = formatted.sub && formatted.sub.length > 0;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700;900&display=swap');

* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  width: 1200px;
  height: 630px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #030306;
  font-family: 'Noto Sans JP', -apple-system, sans-serif;
  overflow: hidden;
  position: relative;
}

/* Mesh gradient background */
.bg-gradient {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse 80% 60% at 70% 20%, rgba(30, 100, 220, 0.25) 0%, transparent 60%),
    radial-gradient(ellipse 60% 50% at 20% 80%, rgba(0, 180, 255, 0.15) 0%, transparent 50%),
    radial-gradient(ellipse 50% 40% at 90% 70%, rgba(80, 40, 200, 0.12) 0%, transparent 50%),
    linear-gradient(160deg, #050510 0%, #0a1525 40%, #0c1a30 60%, #050510 100%);
}

/* Subtle grid pattern */
.bg-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(100, 180, 255, 0.03) 1px, transparent 1px),
    linear-gradient(90deg, rgba(100, 180, 255, 0.03) 1px, transparent 1px);
  background-size: 60px 60px;
}

/* Glow orb */
.glow-orb {
  position: absolute;
  width: 500px;
  height: 500px;
  top: -120px;
  right: -80px;
  background: radial-gradient(circle, rgba(106, 180, 255, 0.18) 0%, rgba(0, 229, 255, 0.05) 40%, transparent 70%);
  border-radius: 50%;
  filter: blur(40px);
}

.glow-orb-2 {
  position: absolute;
  width: 350px;
  height: 350px;
  bottom: -80px;
  left: 60px;
  background: radial-gradient(circle, rgba(0, 229, 255, 0.12) 0%, transparent 60%);
  border-radius: 50%;
  filter: blur(30px);
}

/* Border frame */
.frame {
  position: absolute;
  inset: 24px;
  border: 1px solid rgba(106, 180, 255, 0.12);
  border-radius: 20px;
}
.frame::before {
  content: '';
  position: absolute;
  top: -1px;
  left: 80px;
  right: 80px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(106, 180, 255, 0.4), rgba(0, 229, 255, 0.3), transparent);
}
.frame::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 120px;
  right: 120px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(106, 180, 255, 0.2), transparent);
}

.container {
  text-align: center;
  max-width: 960px;
  padding: 60px;
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.icon {
  width: 88px;
  height: 88px;
  border-radius: 22px;
  margin-bottom: 36px;
  box-shadow:
    0 0 60px rgba(106, 180, 255, 0.2),
    0 20px 40px rgba(0, 0, 0, 0.5),
    inset 0 1px 0 rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(106, 180, 255, 0.2);
  overflow: hidden;
}
.icon img {
  width: 100%;
  height: 100%;
  display: block;
}

h1 {
  font-size: ${mainFontSize};
  font-weight: 900;
  color: #ffffff;
  line-height: 1.25;
  margin-bottom: ${hasSubtitle ? '16px' : '24px'};
  letter-spacing: -0.02em;
  text-shadow: 0 2px 20px rgba(0, 0, 0, 0.3);
}

.subtitle {
  font-size: 26px;
  font-weight: 400;
  color: rgba(255, 255, 255, 0.7);
  line-height: 1.4;
  letter-spacing: 0.01em;
  margin-bottom: 28px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 17px;
  font-weight: 400;
  color: rgba(255, 255, 255, 0.4);
  letter-spacing: 0.06em;
  padding: 8px 20px;
  background: rgba(106, 180, 255, 0.06);
  border: 1px solid rgba(106, 180, 255, 0.1);
  border-radius: 100px;
}
.brand .dot {
  width: 6px;
  height: 6px;
  background: #00e5ff;
  border-radius: 50%;
  box-shadow: 0 0 8px #00e5ff;
}
.brand .name {
  color: rgba(255, 255, 255, 0.6);
  font-weight: 600;
}
</style>
</head>
<body>
<div class="bg-gradient"></div>
<div class="bg-grid"></div>
<div class="glow-orb"></div>
<div class="glow-orb-2"></div>
<div class="frame"></div>
<div class="container">
  <div class="icon">${APP_ICON_DATA_URI ? `<img src="${APP_ICON_DATA_URI}" alt="">` : '<div style="width:100%;height:100%;background:rgba(100,180,255,.15)"></div>'}</div>
  <h1>${formatted.main}</h1>
  ${hasSubtitle ? `<div class="subtitle">${formatted.sub}</div>` : ''}
  <div class="brand"><span class="dot"></span><span class="name">simplememofast.com</span></div>
</div>
</body>
</html>`;
}

// Compress a PNG in place: palette quantize (256, Floyd-Steinberg) +
// optimize — the PR #372 recompress method. Raw Playwright screenshots run
// ~500-650KB; the 2026-07-07 audit found `--only` output skipped the #372
// sweep and shipped og/apple-watch-obsidian.png at 516KB, so compression now
// runs inside the pipeline. Falls back to the uncompressed PNG (with a
// warning) if python3/Pillow is unavailable.
function compressPng(filePath) {
  const py =
    'import sys\n' +
    'from PIL import Image\n' +
    'p = sys.argv[1]\n' +
    'im = Image.open(p).convert("RGB").quantize(256, dither=Image.Dither.FLOYDSTEINBERG)\n' +
    'im.save(p, optimize=True)\n';
  try {
    execFileSync('python3', ['-c', py, filePath], { stdio: 'pipe' });
  } catch (e) {
    console.warn(`  ! compress skipped for ${path.basename(filePath)} (python3/Pillow unavailable) — recompress manually before commit`);
  }
}

async function generateImage(browser, title, slug, outputPath) {
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1200, height: 630 });

  const html = generateHtml(title, slug);
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800); // Wait for font loading

  await page.screenshot({ path: outputPath, type: 'png' });
  await page.close();
  compressPng(outputPath);
}

async function main() {
  const onlyMissing = process.argv.includes('--missing');
  const onlyIdx = process.argv.indexOf('--only');
  const onlySlug = onlyIdx !== -1 ? process.argv[onlyIdx + 1] : null;

  // Load app icon
  loadAppIcon();

  // Ensure output directory exists
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  // English articles normally share artwork. Generate a separate card only
  // for an explicitly requested English slug, keeping bulk runs unchanged.
  const files = getAllHtmlFiles(onlySlug?.startsWith('en-') ? path.join(ROOT_DIR, 'en') : ROOT_DIR);
  const browser = await chromium.launch();
  let generated = 0;
  let skipped = 0;

  console.log(`Processing ${files.length} pages...`);

  for (const file of files) {
    const slug = getPageSlug(file);
    const outputPath = path.join(OUTPUT_DIR, `${slug}.png`);

    // Filter by slug if --only specified
    if (onlySlug && slug !== onlySlug) {
      skipped++;
      continue;
    }

    // Skip if image exists and --missing flag
    if (onlyMissing && fs.existsSync(outputPath)) {
      skipped++;
      continue;
    }

    const content = fs.readFileSync(file, 'utf8');
    const title = getPageTitle(content);
    await generateImage(browser, title, slug, outputPath);

    // Update HTML to point to new OG image
    const ogImageUrl = `https://simplememofast.com/assets/img/og/${slug}.png`;
    let updatedContent = content;

    // Update og:image
    updatedContent = updatedContent.replace(
      /(<meta\s+property="og:image"\s+content=")[^"]*(")/,
      `$1${ogImageUrl}$2`
    );

    // Update twitter:image
    updatedContent = updatedContent.replace(
      /(<meta\s+name="twitter:image"\s+content=")[^"]*(")/,
      `$1${ogImageUrl}$2`
    );

    if (updatedContent !== content) {
      fs.writeFileSync(file, updatedContent);
    }

    console.log(`✓ ${slug} → ${title.substring(0, 50)}`);
    generated++;
  }

  await browser.close();
  console.log(`\n✓ Generated: ${generated}, Skipped: ${skipped}`);
}

main().catch(console.error);
