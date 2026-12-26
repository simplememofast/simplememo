#!/usr/bin/env node
/**
 * 機能の**本番改善サイクルを完走させる**ための台帳を検査する。
 *
 *   node scripts/check-feature-outcomes.mjs           # 表示
 *   node scripts/check-feature-outcomes.mjs --check   # CI
 *   node scripts/check-feature-outcomes.mjs --selftest
 *   node scripts/check-feature-outcomes.mjs --review-expired-window FEATURE_ID PRIVATE_D1_RESULT [--write]
 *
 * 【なぜ要るか】
 * コンテンツ側は完走している —— growth/experiments/experiments.json が
 * 仮説・基準値・評価日・判定を持ち、評価日を過ぎたら CI が鳴る。
 * **機能側にはそれが無かった。**
 *
 *   data/feature-backlog.json  … 候補の**採点だけ**（12件・status も出荷先も無い）
 *   rollout-guard の GUARD_METRICS … launch_ok / send_success / activation
 *
 * ガードが持つ3指標は**「壊していないか」の安全指標**であって、
 * **「狙った効果が出たか」の成功指標ではない。**だから機能を出しても
 * 「壊れていない」までしか言えず、**効いたかどうかは誰も測っていなかった。**
 * RSI監査（docs/pr-autopilot-2026-09-rsi-audit.md）が④ Self-evaluation を
 * 「コンテンツ側は回っている / 機能側は0件」としているのがこれ。
 *
 * 【この検査の核心 —— 出す前に測り方を決めさせる】
 * `declared_at <= shipped_at` を強制する。**出した後で指標を決めると、
 * 出た結果に合う指標を選べてしまう。**
 *
 * そして growth 側で実際に起きた失敗がここにも当てはまる:
 * 2026-07-01/02 のタイトル実験7件は**全件が「変更前の値を記録しないまま変えた」**で
 * 潰れた（growth/lib/ledger.mjs の measurement_failed）。
 * **同じ規律を機能側にも当てる** —— あちらで学んだことが、こちらに効いていなかった。
 *
 * 【判定語彙は運転記憶と同じ5値】
 * 成功／失敗／無変化／判断不能／**計測失敗**。
 * 「測れたが母数が足りない」と「そもそも測っていない」を分ける。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { VERDICTS } from './check-operating-memory.mjs';
import { reviewProblems, validDay, featureReviewQueue } from './lib/feature-review.mjs';
import { LOST_WINDOW_ID, assessLostWindow, verifyLostWindow } from './lib/feature-evidence.mjs';
import { selftestTally } from './lib/tally.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LEDGER_PATH = path.join(ROOT, 'data/feature-outcomes.json');
const BACKLOG_PATH = path.join(ROOT, 'data/feature-backlog.json');

/** 安全指標。**これだけを成功指標にできない**（壊していないことは、効いたことではない）。 */
export const GUARD_ONLY_METRICS = ['launch_ok', 'send_success'];
/** 判定に「効いた／外した」を書くなら、数字の入った基準が要る。 */
export const NEEDS_BASELINE = ['success', 'failure'];

function backlogIds() {
  const backlog = JSON.parse(fs.readFileSync(BACKLOG_PATH, 'utf8'));
  if (!backlog.candidates?.length) throw new Error('機能の候補台帳が空');
  return new Set(backlog.candidates.map(c => c.id));
}

function readObservation(file) {
  if (typeof file !== 'string' || !/^data\/obsidian-feature-observation-\d{8}\.json$/.test(file)) throw new Error('診断ファイル名が不正');
  const input = path.join(ROOT, file);
  if (!fs.lstatSync(input).isFile()) throw new Error('診断ファイルを確認できない');
  return fs.readFileSync(input);
}

export function validate(doc, { backlogIds = new Set(), now = new Date(), today = now.toISOString().slice(0, 10) } = {}) {
  const problems = [];
  const warnings = [];
  if (!Array.isArray(doc?.features)) return { problems: ['features must be an array'], warnings };
  const seen = new Set();

  for (const f of doc.features || []) {
    if (typeof f?.id !== 'string' || !f.id.trim()) { problems.push('id の無い行がある'); continue; }
    const at = `feature ${f.id}`;
    if (seen.has(f.id)) problems.push(`${at}: id が重複`);
    seen.add(f.id);

    if (f.backlog_id && backlogIds.size && !backlogIds.has(f.backlog_id)) {
      problems.push(`${at}: backlog_id "${f.backlog_id}" が feature-backlog.json に無い`);
    }
    for (const k of ['declared_at', 'evaluation_at']) {
      if (f[k] && !validDay(f[k])) problems.push(`${at}: ${k} が YYYY-MM-DD でない`);
    }

    // --- ここが核心 -------------------------------------------------------
    if (f.shipped_at) {
      if (!validDay(f.shipped_at)) problems.push(`${at}: shipped_at が YYYY-MM-DD でない`);
      if (!f.declared_at) {
        problems.push(`${at}: 出荷済みなのに declared_at が無い`
          + ' — **出した後で指標を決めると、出た結果に合う指標を選べてしまう**');
      } else if (f.declared_at > f.shipped_at) {
        problems.push(`${at}: 指標を出荷の後に決めている（宣言 ${f.declared_at} / 出荷 ${f.shipped_at}）`
          + ' — **測り方は出す前に決める**');
      }
      if (!f.evaluation_at) {
        problems.push(`${at}: 出荷済みなのに evaluation_at が無い`
          + ' — 評価日の無い施策は、いつまでも「様子見」でいられる');
      }
    }

    const m = f.metric;
    if (f.declared_at) {
      if (!m || !m.key) problems.push(`${at}: metric.key が無い`);
      else {
        if (!m.numerator) problems.push(`${at}: metric.numerator が無い — **散文の指標は測れない**`);
        if (typeof m.higher_is_better !== 'boolean') {
          problems.push(`${at}: metric.higher_is_better を明示すること（どちらへ動けば良いのか）`);
        }
        if (GUARD_ONLY_METRICS.includes(m.key) && !m.why_guard_metric) {
          problems.push(`${at}: metric.key "${m.key}" は**安全指標**`
            + ' — 壊していないことは効いたことではない。'
            + ' 成功指標として使うなら why_guard_metric に理由を書く');
        }
      }
    }

    for (const error of reviewProblems(f, today, now)) problems.push(`${at}: ${error}`);
    if (f.evaluation_evidence?.kind === 'expired_obsidian_window'
        || f.status === 'evaluated_with_expired_window' || (f.verdict && f.id === LOST_WINDOW_ID)) {
      try {
        verifyLostWindow(f, readObservation(f.observation));
      } catch (error) {
        problems.push(`${at}: 評価証拠の照合失敗（${error.message}）`);
      }
    }
    // 判定
    if (f.verdict) {
      if (!VERDICTS.includes(f.verdict)) {
        problems.push(`${at}: verdict "${f.verdict}" は5値のどれでもない — ${VERDICTS.join(' / ')}`);
      }
      if (!f.evaluated_at) problems.push(`${at}: verdict はあるが evaluated_at が無い`);
      const hasBaseline = m?.baseline && Object.values(m.baseline)
        .some((v) => typeof v === 'number' && Number.isFinite(v));
      if (NEEDS_BASELINE.includes(f.verdict) && !hasBaseline) {
        problems.push(`${at}: verdict が ${f.verdict} なのに metric.baseline に数字が無い`
          + ' — **効いた／外したは、比べる相手があって初めて言える。**'
          + ' 測っていないなら measurement_failed');
      }
    } else if (f.evaluation_at && f.evaluation_at <= today && f.shipped_at) {
      // 評価日を過ぎたのに判定が無い。**落とさず鳴らす**
      // （出荷を人質にしない —— check-experiments.mjs と同じ理由）。
      warnings.push(`${at}: 評価日 ${f.evaluation_at} を過ぎたが判定が無い`);
    }
  }
  return { problems, warnings };
}

// A successful SELECT is evidence about storage, not about product performance.
// Only return a new ledger after the old and proposed records both validate.
export function reviewExpiredWindow(doc, id, receipt, today = new Date().toISOString().slice(0, 10)) {
  const options = { today, backlogIds: backlogIds() };
  if (validate(doc, options).problems.length) throw new Error('有効な機能台帳が必要');
  const next = structuredClone(doc);
  const f = next.features.find(row => row.id === id);
  if (!f?.shipped_at) throw new Error('出荷済みの有効な宣言が必要');
  if (!Array.isArray(receipt) || receipt.length !== 1 || receipt[0]?.success !== true
    || receipt[0].meta?.changed_db !== false || receipt[0].meta?.rows_written !== 0
    || !Array.isArray(receipt[0].results) || receipt[0].results.length !== 1)
    throw new Error('単一の読み取り専用集計を確認できない');
  const { verdict, evidence } = assessLostWindow(f, readObservation(f.observation),
    receipt[0].results[0], f.evaluation_evidence?.checked_on ?? today);
  if (f.verdict || f.evaluation_evidence != null) {
    if (f.verdict === verdict && isDeepStrictEqual(f.evaluation_evidence, evidence)) return doc;
    throw new Error('既存の判定や証拠は変更できない');
  }
  Object.assign(f, {
    status: 'evaluated_with_expired_window', verdict, evaluated_at: today,
    evaluation_evidence: evidence,
    learning: '部分集計の書き込みには保存先の分類がなく、元の観測期間を復元できない。'
      + '次回は出荷前に対象版の分類と内部端末の除外を検証し、観測終了時に集計を確保する。'
      + '後続版は別の計画で評価する。',
  });
  const { problems } = validate(next, options);
  if (problems.length) throw new Error(problems.join(' / '));
  return next;
}

// A broken input must not close a pending action or prevent other Act checks.
export function observedFeatureReviews(doc, now = new Date()) {
  const { problems } = validate(doc, { now, backlogIds: backlogIds() });
  if (problems.length) throw new Error(problems.join(' / '));
  return featureReviewQueue(doc, now);
}

/** completed は学びの記録件数。判定期限や測定の成否、業務移管の実績とは区別する。 */
export function summarize(doc) {
  const fs_ = doc.features || [];
  return {
    total: fs_.length,
    declared: fs_.filter((f) => f.declared_at).length,
    shipped: fs_.filter((f) => f.shipped_at).length,
    evaluated: fs_.filter((f) => f.verdict).length,
    measurementFailed: fs_.filter((f) => f.verdict === 'measurement_failed').length,
    completed: fs_.filter((f) => f.shipped_at && f.verdict && f.learning).length,
    conclusiveOnTime: fs_.filter(f => f.shipped_at && f.learning && validDay(f.evaluation_at)
      && f.evaluated_at === f.evaluation_at && ['success', 'failure', 'no_change'].includes(f.verdict)).length,
  };
}

function selftest() {
  const { t, finish } = selftestTally();
  const base = (over = {}) => ({ features: [{
    id: 'f1', declared_at: '2026-08-01', shipped_at: '2026-08-10', evaluation_at: '2026-09-10',
    metric: { key: 'obsidian_append_rate', numerator: 'obsidian_append_ok',
      denominator: 'obsidian_append_ok|obsidian_append_failed', higher_is_better: true,
      baseline: { rate: 0.62, n: 400 } },
    ...over } ] });
  const P = (doc, opts) => validate(doc, { today: '2026-08-25', ...opts }).problems;
  const W = (doc) => validate(doc, { today: '2026-08-25' }).warnings;

  t('正しい行は通る', P(base()).length === 0);

  // 核心
  t('**出荷後に指標を決めたら落ちる**',
    P(base({ declared_at: '2026-08-20' })).some((p) => p.includes('出荷の後に決めている')));
  t('宣言なしの出荷は落ちる',
    P(base({ declared_at: undefined })).some((p) => p.includes('declared_at が無い')));
  t('評価日の無い出荷は落ちる',
    P(base({ evaluation_at: undefined })).some((p) => p.includes('evaluation_at が無い')));

  // 安全指標を成功指標にしない
  t('**安全指標だけを成功指標にできない**',
    P(base({ metric: { key: 'launch_ok', numerator: '!launch_incomplete', higher_is_better: true } }))
      .some((p) => p.includes('安全指標')));
  t('理由を書けば安全指標も使える',
    P(base({ metric: { key: 'send_success', numerator: 'memo_send_success', higher_is_better: true,
      why_guard_metric: '送信の確実性そのものが要望なので、これが成功指標', baseline: { rate: 0.9 } } }))
      .length === 0);

  // 判定
  t('5値以外の判定は落ちる',
    P(base({ verdict: 'keep', evaluated_at: '2026-09-10', learning: 'x' }))
      .some((p) => p.includes('5値')));
  t('**基準の数字が無いのに「効いた」と書けない**',
    P(base({ verdict: 'success', evaluated_at: '2026-09-10', learning: 'x',
      metric: { key: 'k', numerator: 'a', higher_is_better: true, baseline: { note: '未記録' } } }))
      .some((p) => p.includes('baseline に数字が無い')));
  t('measurement_failed なら基準が無くても書ける',
    validate(base({ verdict: 'measurement_failed', evaluated_at: '2026-09-10', learning: 'x',
      metric: { key: 'k', numerator: 'a', higher_is_better: true } }), { today: '2026-09-10' }).problems.length === 0);
  t('判定したのに learning が無ければ落ちる',
    P(base({ verdict: 'no_change', evaluated_at: '2026-09-10' }))
      .some((p) => p.includes('learning が無い')));

  // 評価日超過は**鳴らすが落とさない**
  t('評価日超過は警告どまり（出荷を人質にしない）',
    P(base({ evaluation_at: '2026-08-24' })).length === 0
      && W(base({ evaluation_at: '2026-08-24' })).length === 1);

  t('存在しない backlog_id は落ちる',
    validate(base({ backlog_id: 'zzz' }), { backlogIds: new Set(['a']), today: '2026-08-25' })
      .problems.some((p) => p.includes('feature-backlog.json に無い')));

  const s = summarize({ features: [
    { id: 'a', declared_at: 'x', shipped_at: 'y' },
    { id: 'b', declared_at: 'x', shipped_at: 'y', verdict: 'success', learning: 'z' },
  ] });
  t('学びを記録した数と出荷の数を分けて数える', s.shipped === 2 && s.completed === 1);

  return finish();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--selftest')) process.exit(selftest());

  const previous = fs.readFileSync(LEDGER_PATH, 'utf8');
  let doc = JSON.parse(previous);
  if (process.argv[2] === '--review-expired-window') {
    const [, , , id, file, mode] = process.argv;
    if (!id || !file || (mode && mode !== '--write') || process.argv.length > 6)
      throw new Error('Usage: --review-expired-window FEATURE_ID PRIVATE_D1_RESULT [--write]');
    const next = reviewExpiredWindow(doc, id, JSON.parse(fs.readFileSync(file, 'utf8')));
    if (next !== doc && mode === '--write') {
      const temp = fs.mkdtempSync(path.join(path.dirname(LEDGER_PATH), '.feature-review-'));
      try {
        const target = path.join(temp, 'next.json');
        fs.writeFileSync(target, JSON.stringify(next, null, 2) + '\n', { flush: true });
        if (fs.readFileSync(LEDGER_PATH, 'utf8') !== previous) throw new Error('処理中に台帳が変更された');
        fs.renameSync(target, LEDGER_PATH);
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
      console.log('計測失敗の判定と学びを保存しました。');
    } else console.log(next === doc ? '判定済み。変更なし。' : '確認のみ。変更なし。');
    doc = next;
  }
  const { problems, warnings } = validate(doc, { backlogIds: backlogIds() });
  if (problems.length) {
    console.error('\n機能の改善サイクル: 不整合');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  const s = summarize(doc);

  console.log(`機能の改善サイクル — 宣言 ${s.declared} / 出荷 ${s.shipped}`
    + ` / 判定 ${s.evaluated} / 学びを記録 ${s.completed} / 計測失敗 ${s.measurementFailed} / 予定日に効果を判定 ${s.conclusiveOnTime}\n`);
  for (const f of doc.features || []) {
    const state = f.verdict ? `判定 ${f.verdict}` : (f.shipped_at ? '評価待ち' : '未出荷');
    console.log(`  [${state}] ${f.id}  ${f.title ?? ''}`);
    if (f.metric?.key) console.log(`         指標 ${f.metric.key} / 評価日 ${f.evaluation_at ?? '—'}`);
  }
  if (!doc.features?.length) {
    console.log('  1件も無い。**「完走0件」であって「機能を出していない」ではない。**');
    console.log('  出荷はしているが、出す前に測り方を決めた機能がまだ無い。');
  }
  for (const w of warnings) console.log(`\n  ⚠ ${w}`);

  if (process.argv.includes('--check')) console.log('\n宣言の順序・指標の形・判定の条件に問題なし。');
}
