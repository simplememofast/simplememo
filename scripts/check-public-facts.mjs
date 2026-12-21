#!/usr/bin/env node
/**
 * 公開面の事実が、正の台帳とずれていないかを検査する。
 *
 *   node scripts/check-public-facts.mjs           # 表示
 *   node scripts/check-public-facts.mjs --check   # CI: ずれていたら exit 1
 *
 * 【なぜ配信原稿だけでは足りないか】
 * check-pr-facts.mjs は docs/pr-*.md しか見ていない。だが**同じ古い事実は
 * 公開面にも残る。**過去、条件を示さない「7日間無料トライアル」は
 * 景表法・ストア審査上のリスクとして消したもので、消えたことを確かめたのは
 * 人の目視（「出現回数は現在0」）だった。**人の目視は次の追加を止められない。**
 *
 * 見るのは FAQ・トップ（日英）・llms.txt。ここは記者もユーザーも生成AIも読む面で、
 * 古い事実が最も長く残る。
 *
 * 【sync_constants.js との違い】
 * あちらは JSON-LD と llms.txt の**構造化された値**を site-constants から propagate する。
 * こちらは**散文**を見る。「月額500円」という値の同期ではなく、
 * 「7日間無料トライアル」「Captio式シンプルメモ」「起動 約1秒」という
 * **文章の中の古い事実**が対象で、propagate では直らない。
 */

import { run as runScenarios } from './lib/selftest.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkText, launchTimeSuspect } from './check-pr-facts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CONSTANTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/site-constants.json'), 'utf8'));

// These checks only evaluate current public pages. The moderation and review
// reply workflow and its pinned dependencies stay independent.
const PUBLIC_PLAN_RULES = [
  {
    id: 'unqualified-trial',
    pattern: /(?:\d+日間(?:の|を)?(?:無料(?:トライアル|体験)?|トライアル)|日間無料|無料トライアル|トライアル付き|無料体験付き|\b(?:\d+[- ]days? (?:free(?: trial)?|trial)|free trial)\b)/gi,
    check: (m) => {
      const start = m.input.slice(0, m.index).split(/[。.!?！？]/).pop();
      const end = m.input.slice(m.index + m[0].length).split(/[。.!?！？]/)[0];
      const claim = start + m[0] + end;
      const eligible = /対象の方|対象者限定|条件を満たす方|\beligible\b/i.test(claim);
      return !eligible || /^\d+/.exec(m[0])?.[0] !== CONSTANTS.trialDays
        || /全員|誰でも|どなたでも|\beveryone\b|\ball users\b/i.test(claim);
    },
    message: () => '無料体験は対象の方に限り月額・年額を通じて1回、' + CONSTANTS.trialDays + '日間。無条件の特典として案内しない',
  },
  {
    id: 'unqualified-free-sends',
    pattern: /1日\s*\d+\s*(?:通|件)(?:まで)?(?:は|を|が)?(?:ずっと|毎日|永久に|期限なく)?無料|(?:ずっと|永久に)無料で1日\s*\d+\s*(?:通|件)|free plan (?:includes|gives you) (?:up to )?\d+ sends? (?:per |a )day\b|\d+ free sends? (?:per |a )day\b|\d+ sends? (?:per |a )day (?:for )?free\b/gi,
    check: (m) => {
      const before = m.input.slice(0, m.index).split(/[。.!?！？]/).pop();
      return !/従来の|既存の|以前から|旧プラン|\b(?:existing|legacy)\b/i.test(before);
    },
    message: () => '1日' + CONSTANTS.freeSendsPerDay + '通の無料枠は従来の無料プラン向け。' + CONSTANTS.premiumFirstDownloadVersion + '以降の新規利用者は保存・送信に登録が必要',
  },
];

/** 見る面。**増やすときは「誰が読むか」で選ぶ。** */
const ACCESS_PAGES = new Set([
  'index.html', 'faq.html', 'download/index.html', 'obsidian/index.html',
  'obsidian/pricing/index.html', 'obsidian/getting-started/index.html',
  'resources/obsidian-inbox/index.html', 'legal.html', 'terms.html',
  'ai-tags/index.html', 'siri/iphone/index.html', 'privacy-architecture/index.html',
  'send-email-to-yourself/index.html', 'line-keep/index.html',
  'captio-alternative/index.html', 'captio-migration-guide/index.html',
  'blog/captio-discontinued.html', 'blog/email-yourself-memo.html',
  ...['gmail', 'outlook', 'icloud', 'yahoo-mail', 'custom-domain'].map((name) => 'guides/' + name + '/index.html'),
].flatMap((name) => [name, 'en/' + name]));

// Comparison tables also contain other products' prices, trials and timings.
// The new checks on those pages cover access to Simple Memo and its old allowance.
const COMPARISON_PAGES = new Set([
  'vs/index.html',
  ...[
    'apple-notes', 'bear', 'capacities', 'captioo', 'craft',
    'day-one', 'drafts', 'dynalist', 'email-me-app', 'evernote',
    'goodnotes', 'google-keep', 'heptabase', 'ios-shortcuts', 'joplin',
    'line-keep-memo', 'mail-to-self', 'memo-post', 'moca', 'note-to-self-mail',
    'notion', 'notion-vs-obsidian', 'obsidian', 'onenote', 'roam-research',
    'simplenote', 'standard-notes', 'stock', 'tana', 'ticktick',
    'todoist', 'upnote',
  ].map((name) => 'vs/' + name + '/index.html'),
].flatMap((name) => [name, 'en/' + name]));

export const TARGETS = [
  ...[...COMPARISON_PAGES].map((file) => [file, '比較ページ上の保存条件と従来の無料枠']),
  ...[...ACCESS_PAGES].map((file) => [file, '保存・送信を始めるための条件']),
  ['llms.txt', '生成AI向けの引用元。**ここが古いと、古い事実が引用として拡散する**'],
  ['about/index.html', '運営者情報'],
  ['data/distribution-queue.json', '配信の種（X にそのまま投稿される公開ファイル）'],
];

/** HTMLのタグを落として本文だけにする。属性値の中の語には反応させない。 */
export function toText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // 見た目を整える span が「旧名」と固有名詞などの文脈を分断しないようにする。
    .replace(/<\/?span\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '\n');
}

/** 中身だけを見る側。**純関数にしてある**ので、古い事実を混ぜて落ちることを確かめられる。 */
export function scanText(file, raw) {
  const text = file.endsWith('.html') ? toText(raw) : raw;
  // 公開面は「配信原稿かどうか」の宣言を持たない。全規則を適用する側で扱う。
  const { violations } = checkText(`<!-- fact-check: draft -->\n${text}`);
  // Preserve the existing draft checks. Explain a disputed trial as an
  // eligibility issue on the site, without changing the draft policy.
  for (const violation of violations) {
    if (violation.rule === 'abolished-trial') violation.message = PUBLIC_PLAN_RULES[0].message();
  }
  text.split('\n').forEach((line, i) => {
    for (const rule of PUBLIC_PLAN_RULES) {
      for (const m of line.matchAll(rule.pattern)) {
        if (rule.check(m)) {
          violations.push({ rule: rule.id, line: i + 1, text: line.trim().slice(0, 100), message: rule.message() });
        }
      }
    }
  });
  if (ACCESS_PAGES.has(file) || file === 'llms.txt') {
    checkAccess(file, text, violations);
  }
  // 現行名が出てこないこと自体は公開面では問題にしない（英語面・about など）。
  return { file, missing: false, violations };
}

function checkAccess(file, text, violations) {
  const access = file.startsWith('en/') || file === 'llms.txt'
    ? /(?:first download version <first-version> or later, you|(?:from |starting with )version <first-version>, new users) (?:need|require) Premium to save or send/i
    : /<first-version>以降.{0,30}(?:新規の方|初めてダウンロードする方).{0,15}保存・送信.{0,10}プレミアム登録が必要/;
  const normalized = text.replace(/\s+/g, ' ').replaceAll(CONSTANTS.premiumFirstDownloadVersion, '<first-version>');
  if (!access.test(normalized)) {
    violations.push({ rule: 'missing-access-terms', line: 1, text: file,
      message: CONSTANTS.premiumFirstDownloadVersion + '以降の新規利用者に保存・送信の登録条件を明記してください' });
  }
}

function scanComparison(file, raw) {
  const text = toText(raw);
  const violations = [];
  checkAccess(file, text, violations);
  const rule = PUBLIC_PLAN_RULES.find((item) => item.id === 'unqualified-free-sends');
  const allowance = /(?:1日|毎日)\s*\d+\s*通|(?:\d+|three)[ -]sends?(?:\/|[ -](?:(?:a|per)[ -])?)day\b/gi;
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(allowance)) {
      if (rule.check(m)) {
        violations.push({ rule: rule.id, line: i + 1, text: line.trim().slice(0, 100), message: rule.message() });
      }
    }
  });
  return { file, missing: false, violations };
}

export function scan(file) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) return { file, missing: true, violations: [] };
  const raw = fs.readFileSync(abs, 'utf8');
  return COMPARISON_PAGES.has(file) ? scanComparison(file, raw) : scanText(file, raw);
}

/**
 * 全面をまとめて見る。
 *
 * [2026-08-26] **面が消えたときに素通りしていた。**
 * 以前はここで `--（無い）` と表示するだけで exit 0 を返していた。
 * `faq.html` を `faq` に改名すれば——middleware は実際に `.html` を落とす——
 * この検査は「公開面に古い事実なし」と報告する。**見なかった面に古い事実が
 * 無いことは、確かめていない。**「判定できなかった」を「異常なし」と呼ばない。
 */
export function scanAll(targets = TARGETS) {
  const results = targets.map(([file, why]) => ({ ...scan(file), why }));
  const stale = results.reduce((a, r) => a + r.violations.length, 0);
  const missing = results.filter((r) => r.missing).length;
  return { results, stale, missing, ok: stale === 0 && missing === 0 };
}

// ── 自己テスト（**落ちることを確かめる**） ──────────────────────
const SCENARIOS = [
  ['比較表の送信枠には旧プランの明記が必要。比較対象の金額には干渉しない', () => {
    const file = 'en/vs/craft/index.html';
    const copy = 'If you first download version ' + CONSTANTS.premiumFirstDownloadVersion + ' or later, you need Premium to save or send.';
    const ok = scanComparison(file, '<p>Craft 月額1,580円</p><p>' + copy + ' Existing Free users keep up to 3 sends per day.</p>');
    if (ok.violations.length) throw new Error('他社料金または旧プランの誤検出');
    for (const label of ['1日3通まで', '毎日3通', '3 sends/day', 'three sends per day', '3-sends-per-day']) {
      const bad = scanComparison(file, '<td>' + label + '</td><p>' + copy + '</p>');
      if (!bad.violations.some((v) => v.rule === 'unqualified-free-sends')) throw new Error(label);
    }
    if (!scanComparison(file, '<p>Free to draft.</p>').violations.some((v) => v.rule === 'missing-access-terms')) {
      throw new Error('比較ページの保存条件の削除を見逃した');
    }
  }],
  ['実データの公開面が検査を通る', () => {
    const { results, stale, missing } = scanAll();
    if (missing) throw new Error(`面が ${missing} 件無い`);
    if (stale) {
      const r = results.find((x) => x.violations.length);
      throw new Error(`${r.file}: ${r.violations[0].message}`);
    }
  }],
  ['**面が1つでも消えたら落ちる**（見なかった面を「異常なし」と呼ばない）', () => {
    const r = scanAll([['そんなファイルは無い.html', 'test']]);
    if (r.ok) throw new Error('無い面が通った（**これが 2026-08-26 まで実在した穴**）');
    if (r.missing !== 1) throw new Error(`missing=${r.missing}`);
  }],
  ['無料体験を無条件で約束したら落ちる', () => {
    const { violations } = scanText('index.html', '<p>7日間無料トライアル付き</p>');
    if (!violations.some((v) => v.rule === 'unqualified-trial')) {
      throw new Error(`検出しなかった: ${JSON.stringify(violations)}`);
    }
  }],
  ['日英とも新規利用者の条件を消したら落ちる', () => {
    for (const file of ['download/index.html', 'en/faq.html', 'llms.txt']) {
      for (const copy of ['Free download', 'If you first download version 5.9.47 or later, you do not need Premium to save or send.']) {
        if (!scanText(file, copy).violations.some((v) => v.rule === 'missing-access-terms')) {
          throw new Error(file);
        }
      }
    }
  }],
  ['旧名の説明は許可し、spanで分割した無条件の体験案内は落とす', () => {
    const ok = scanText('x.html', '<p>旧名は「<span>Captio式シンプルメモ</span>」です。</p>');
    if (ok.violations.length) throw new Error('旧名の説明を誤検出');
    const bad = scanText('x.html', '<p>7日<span>間無料</span>トライアル付き</p>');
    if (!bad.violations.some((v) => v.rule === 'unqualified-trial')) throw new Error('無条件の体験を見逃した');
  }],
  ['無料体験の対象と期間を検査し、既存プランの案内を許可する', () => {
    for (const text of ['7日間無料トライアル付き', '対象の方は14日間無料', '日間無料', 'A 7-day free trial for everyone.',
      'Eligible users get a 30-day trial.', 'Ineligible users get a 7-day free trial.', 'Eligible users only. 7 days free.']) {
      if (!scanText('x.txt', text).violations.some((v) => v.rule === 'unqualified-trial')) throw new Error(text);
    }
    for (const text of ['対象の方は最初の7日間を無料で試せます。', 'Eligible users get a single 7-day free trial across both plans.',
      'One 7-day trial is available to eligible subscribers.', '料金と無料体験の条件', '従来の無料プランは1日3通まで無料',
      'The legacy Free plan includes up to 3 sends per day.']) {
      if (scanText('x.txt', text).violations.length) throw new Error(text);
    }
  }],
  ['従来の無料枠を新規ユーザーに約束したら落ちる', () => {
    for (const text of ['1日3通までずっと無料', '3 free sends a day', 'The free plan includes up to 3 sends per day.']) {
      const { violations } = scanText('x.html', text);
      if (!violations.some((v) => v.rule === 'unqualified-free-sends')) throw new Error(text);
    }
  }],
  ['旧アプリ名は落ちる', () => {
    const { violations } = scanText('index.html', '<p>Captio式シンプルメモ</p>');
    if (!violations.some((v) => v.rule === 'old-app-name')) throw new Error('検出しなかった');
  }],
  ['**誇大表現は落ちる**（完全無人・人間不要・世界初）', () => {
    for (const bad of ['完全無人', '人間不要', '世界初']) {
      const { violations } = scanText('index.html', `<p>${bad}の経営</p>`);
      if (!violations.some((v) => v.rule === 'overclaim')) throw new Error(`${bad} を検出しなかった`);
    }
  }],
  ['**RSI を名乗ると落ちる**（再帰的自己改善は名乗らない）', () => {
    const { violations } = scanText('index.html', '<p>再帰的自己改善を実現</p>');
    if (!violations.some((v) => v.rule === 'rsi-claim')) throw new Error('検出しなかった');
  }],
  ['llms.txt も見る（**古い事実が引用として拡散する面**）', () => {
    const { violations } = scanText('llms.txt', '7日間無料トライアル');
    if (!violations.length) throw new Error('素のテキスト面を見ていない');
  }],
  ['属性値の中の語には反応しない（.html のみ）', () => {
    const html = scanText('x.html', '<a title="7日間無料トライアル">リンク</a>');
    if (html.violations.length) throw new Error(`属性値を拾った: ${html.violations[0].text}`);
    const txt = scanText('x.txt', '<a title="7日間無料トライアル">リンク</a>');
    if (!txt.violations.length) throw new Error('.txt では素のまま見るはずが、見ていない');
  }],
  ['script / style の中は見ない', () => {
    const r = scanText('x.html', '<script>var s = "7日間無料トライアル";</script>');
    if (r.violations.length) throw new Error('スクリプトの中を拾った');
  }],
  ['**実測が読めないときは「検証できない」**（合っていることにしない）', () => {
    if (!launchTimeSuspect(0.4, undefined)) {
      throw new Error('正が無いのに通した — **実測が読めないまま速度を書ける**');
    }
    if (!launchTimeSuspect(0.4, null)) throw new Error('null も同様に扱うこと');
  }],
  ['実測と一致すれば疑わない（常に鳴る検査も何も見ていない）', () => {
    if (launchTimeSuspect(0.4, 0.4)) throw new Error('一致しているのに疑った');
  }],
  ['**実測と違えば疑う**', () => {
    if (!launchTimeSuspect(9.9, 0.4)) throw new Error('違うのに通した');
  }],
  ['**toText が本文を落とさない**（全部落とせば何も検出できない）', () => {
    const t = toText('<div class="a"><p>本文はここ</p></div>');
    if (!t.includes('本文はここ')) throw new Error('本文まで落ちている（**この検査は何も見ていない**）');
  }],
];

if (process.argv.includes('--selftest')) {
  process.exit(runScenarios(SCENARIOS) === 0 ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  console.log('公開面の事実検査（正: data/site-constants.json + data/benchmark.json）\n');
  const { results, stale, missing } = scanAll();
  for (const r of results) {
    if (r.missing) {
      console.log(`  NG    ${r.file}（無い）— ${r.why}`);
      console.log('          **面が消えたことは「古い事実なし」ではない。**改名なら一覧を直す');
      continue;
    }
    if (!r.violations.length) { console.log(`  OK    ${r.file}`); continue; }
    console.log(`  NG    ${r.file} — ${r.why}`);
    for (const v of r.violations.slice(0, 8)) {
      console.log(`          L${v.line} [${v.rule}] ${v.message}`);
      console.log(`                > ${v.text}`);
    }
    if (r.violations.length > 8) console.log(`          … 他 ${r.violations.length - 8} 件`);
  }
  console.log('');
  if (missing) {
    console.error(`見るはずの公開面が ${missing} 件無い。**確かめていない面を「異常なし」と呼ばない。**`);
  }
  if (stale) {
    console.error(`公開面に古い事実が ${stale} 件。**人の目視で消したものは、次の追加を止められない。**`);
  }
  if (stale || missing) process.exit(1);
  console.log(`  公開面 ${results.length} 面すべてに古い事実なし。`);
  if (process.argv.includes('--check')) {
    console.log('  （見ているのは散文。構造化された値の同期は sync_constants.js が別に見る）');
  }
}
