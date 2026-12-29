#!/usr/bin/env node
// Plan work against the existing inventory; never write execution credit.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executionPlan, fullExecutionPlan, isDispatchTask, BLOCKERS, UNLOCKS, stillBlocked } from './autonomy-gap.mjs';
import { OWNER_TARGET_AI_EXECUTION_RATE, exceedsOwnerTarget } from './lib/press-execution-target.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORDER = ['act', 'inspect', 'wait', 'boundary', 'defer'];
const BOUNDARY_STEP = {
  policy_boundary: '案件ごとの権限表を確認し、委任されていない判断や実行は人に残す。',
  physical_human: '準備と本人による実施を分け、現地作業や法的責任を伴う行為の代行はしない。',
  human_consent: '必要な同意は本人が行う。説明や同意画面の実装を同意の取得として扱わない。',
  statistical_power: '既存の観測で必要な標本数が見込めるまで、群の比較と効果判定を保留する。',
  structural: '利用可能な一次記録が変わった時に再点検する。観測できない値を推計で埋めない。',
  circular_prerequisite: '実行前に満たせる独立した条件が確認できるまで保留する。完了の先取りはしない。',
};

function upperBound(current, opportunities, held, assumption) {
  const heldIndexes = new Set(held.map(task => task.task_index));
  const movable = opportunities.filter(task => !heldIndexes.has(task.task_index));
  const numerator = current.ai_executes + movable.length;
  const denominator = current.doing + movable.filter(task => task.executor === 'nobody').length;
  return { numerator, denominator, rate: numerator / denominator,
    target_exceeds_upper_bound: !exceedsOwnerTarget(numerator / denominator),
    held_tasks: held.map(({ task_index, area, task, executor, reason }) => ({ task_index, area, task, executor, reason })),
    assumption };
}

export function prioritize(coverage, assessments, now = new Date()) {
  if (!Array.isArray(assessments?.entries) || !Number.isFinite(now.getTime())) throw new Error('Invalid assessment document or clock');
  const plan = fullExecutionPlan(coverage);
  const handover = plan.pre_dispatch_with_handover;
  const required = executionPlan(coverage, OWNER_TARGET_AI_EXECUTION_RATE)
    .scenarios[handover.starts].active_transfers_required;
  const current = plan.current;
  const known = new Map();
  for (const a of assessments.entries) {
    if (!a || typeof a !== 'object') throw new Error('Invalid assessment');
    const identity = JSON.stringify([a.area, a.task]);
    if (known.has(identity)) throw new Error('Duplicate assessment');
    if (!coverage.tasks.some(t => t.area === a.area && t.task === a.task)) throw new Error('Assessment has no inventory task');
    if (!ORDER.includes(a.state) || typeof a.next_step !== 'string' || !a.next_step.trim()
        || !Array.isArray(a.evidence) || !a.evidence.length) throw new Error('Incomplete assessment');
    for (const ref of a.evidence) {
      if (typeof ref !== 'string' || !ref.trim() || path.isAbsolute(ref)) throw new Error('Invalid evidence reference');
      const resolved = path.resolve(ROOT, ref);
      if (!resolved.startsWith(ROOT + path.sep) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error('Missing repository evidence file');
    }
    if (a.estimated_minutes !== null && (!Number.isFinite(a.estimated_minutes) || a.estimated_minutes <= 0)) throw new Error('Invalid effort estimate');
    const observed = Date.parse(a.observed_at), expires = Date.parse(a.expires_at);
    if (!Number.isFinite(observed) || !Number.isFinite(expires) || observed > now.getTime() || expires <= observed) throw new Error('Invalid assessment time');
    known.set(identity, { ...a, stale: expires <= now.getTime() });
  }
  const opportunities = coverage.tasks.flatMap((t, index) => {
    if (!['nobody', 'ai_proposes', 'human_only'].includes(t.executor)) return [];
    const a = known.get(JSON.stringify([t.area, t.task]));
    const fresh = a && !a.stale;
    const heldAssessment = a && ['wait', 'defer'].includes(a.state);
    const constrained = BLOCKERS[t.blocker].klass !== 'reachable';
    const waiting = ['external_data', 'external_credential', 'missing_source_document', 'verification_pending'].includes(t.blocker);
    let state = UNLOCKS[t.unlock]?.defer ? 'defer' : constrained ? 'boundary' : waiting ? 'wait' : 'inspect';
    // Assessments can defer work, but cannot override an authority/physical boundary.
    if ((fresh || heldAssessment) && !constrained && state !== 'defer') state = a.state;
    if (t.blocked_on != null && !Array.isArray(t.blocked_on)) throw new Error('Invalid inventory prerequisites');
    const prerequisites = stillBlocked(t, { coverage, now });
    const unmet = (prerequisites.results ?? []).filter(result => !result.ok).map(result => result.pred);
    if (unmet.length && !constrained && state !== 'defer') state = 'wait';
    const belowDispatchTarget = isDispatchTask(t) && !exceedsOwnerTarget(current.ai_execution_rate);
    if (belowDispatchTarget && !constrained && state !== 'defer') state = 'wait';
    const inspectMaterials = state === 'act' && prerequisites.scope !== 'complete';
    if (inspectMaterials) state = 'inspect';
    const starts = t.executor === 'nobody' ? 1 : 0;
    const numerator = current.ai_executes + 1, denominator = current.doing + starts;
    const delta = numerator / denominator - current.ai_execution_rate;
    // A recommendation and its effort estimate belong to the assessed action.
    // Keep evidence for review even when the actual gate overrides that action.
    const matches = (fresh || heldAssessment) && a.state === state;
    const minutes = fresh && matches ? a.estimated_minutes : null;
    let nextStep = '現在の解除条件と実行証拠を確認してから作業量を見積もる。';
    if (belowDispatchTarget) nextStep = '配信前の実測AI実行率が未丸めの目標を超えていない。配信を保留し、到達後も全配信条件を別途確認する。';
    else if (constrained) nextStep = BOUNDARY_STEP[t.blocker] ?? BLOCKERS[t.blocker].label;
    else if (inspectMaterials) nextStep = '観測材料の条件だけでは業務を解除できない。' + (UNLOCKS[t.unlock]?.needs ?? '解除条件を確認する。');
    else if (matches) nextStep = a.next_step;
    else if (state === 'defer') nextStep = UNLOCKS[t.unlock]?.needs ?? '実需が生じた時に再評価する。';
    else if (unmet.length) nextStep = '台帳の前提条件が未達。条件を満たす証拠が得られるまで実行を保留する。';
    return [{ task_index: index, area: t.area, task: t.task, executor: t.executor,
      blocker: t.blocker, state, estimated_minutes: minutes, assessment_stale: !!a?.stale,
      last_assessed_at: a?.observed_at ?? null,
      prerequisite_scope: prerequisites.scope,
      materials_satisfied: prerequisites.materials_satisfied ?? null,
      unmet_prerequisites: unmet,
      remaining_verification: prerequisites.scope === 'materials_only' ? UNLOCKS[t.unlock].needs : null,
      potential: { numerator, denominator, ai_execution_rate: numerator / denominator, delta_pp: delta * 100,
        overall_automation_rate: numerator / current.defined, overall_delta_pp: 100 / current.defined },
      estimated_delta_pp_per_hour: state === 'act' && minutes ? delta * 100 * 60 / minutes : null,
      next_step: nextStep,
      evidence: fresh || heldAssessment ? a.evidence : [],
    }];
  });
  opportunities.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)
    || (b.estimated_delta_pp_per_hour ?? -1) - (a.estimated_delta_pp_per_hour ?? -1)
    || b.potential.delta_pp - a.potential.delta_pp || a.task_index - b.task_index);

  // Even an optimistic scenario cannot borrow the user's consent or the
  // release operation that the current goal explicitly holds until attainment.
  // Other boundaries are deliberately relaxed here: this is an upper bound,
  // not a claim that those tasks can actually be transferred.
  const held = opportunities.filter(t => (t.area === '⑪ データ・プライバシー' && t.task === '収集同意')
    || isDispatchTask(coverage.tasks[t.task_index]))
    .map(task => ({ ...task, reason: task.task === '収集同意' ? 'human_consent' : 'dispatch_after_target' }));
  const preDispatchUpperBound = upperBound(current, opportunities, held,
    '未実行の収集同意と配信操作だけを保持した緩い上限。現地作業・採用等の人の判断まで移せる仮定なので、実行可能性の根拠には使わない。');
  const humanActions = new Map([
    ['イベント: 現地設営・接客・実施', 'physical_event_execution'],
    ['人事: 採用・解雇・評価・健康情報の判断', 'human_employment_decision'],
  ]);
  const executionHeld = [...held, ...opportunities.filter(task => task.area === '⑬ アナログ領域' && humanActions.has(task.task))
    .map(task => ({ ...task, reason: humanActions.get(task.task) }))];
  const preDispatchExecutionBound = upperBound(current, opportunities, executionHeld,
    '本人同意・未配信・現地での実作業・採用等の人の判断を保持し、ほかは全件完遂できたとしても届く上限。手配・補助・承認を別の実行行為に読み替えない。現在の実行能力と棚卸し定義の下での条件付き上限であり、実績ではない。');
  return { observed_at: now.toISOString(), metric: 'ai_execution_rate', target_ai_execution_rate: OWNER_TARGET_AI_EXECUTION_RATE, target_comparison: 'strictly_greater', current,
    overall_automation: plan.overall_automation, classified_ceiling: plan.classified_ceiling,
    classified_pre_dispatch_bound: { ...plan.classified_pre_dispatch_bound,
      target_exceeds_upper_bound: !exceedsOwnerTarget(plan.classified_pre_dispatch_bound.rate) },
    pre_dispatch_with_handover: { ...handover,
      target_exceeds_upper_bound: !exceedsOwnerTarget(handover.rate),
      active_transfers_required: required,
      missing_transfers: Math.max(0, required - handover.transfers) },
    pre_dispatch_upper_bound: preDispatchUpperBound,
    pre_dispatch_execution_bound: preDispatchExecutionBound,
    active_remaining: opportunities.filter(t => t.executor !== 'nobody').length,
    not_started: opportunities.filter(t => t.executor === 'nobody').length,
    opportunities,
    limitations: ['加点は各業務を実際に完遂した場合の仮定。見積もり・優先順位・閲覧だけで台帳を変更しない。',
      '各行の差分は現在値から独立に計算する。未着手の初回完遂でAI実行率の分母は増える。総合自動化率の分母は変わらない。',
      '所要時間は実行証拠が揃うまでの作業見積もり。待機時間や外部審査の短縮を保証しない。',
      'actは現行の権限・品質ゲートを通して進める候補。古いactはinspectへ戻し、未知を簡単とみなさない。',
      'materials_onlyは観測材料の条件。充足しても業務全体の解除・完遂を意味せず、残る検証をinspectで確認する。',
      'wait・deferの期限切れは解除の証拠ではない。以前の理由と証拠を保持し、外部状態の変化を確認してから新しい評価で再開する。',
      '時間あたりの加点見積もりはactだけに表示する。待機や閲覧を直接加点できる作業とみなさない。'] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = prioritize(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/automation-coverage.json'))),
    JSON.parse(fs.readFileSync(path.join(ROOT, 'data/execution-priorities.json'))));
  if (process.argv.includes('--check')) console.log(`Execution priorities: ${result.opportunities.length} outstanding tasks checked; no execution credit written.`);
  else if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    const pct = n => (n * 100).toFixed(1) + '%';
    const c = result.current;
    const all = result.overall_automation;
    console.log(`総合自動化率 ${all.numerator}/${all.denominator}。100%まで残り${all.remaining}件（実施中${result.active_remaining}件、未着手${result.not_started}件）。`);
    console.log(`AI実行率 ${c.ai_executes}/${c.doing} = ${pct(c.ai_execution_rate)} / 総合 ${pct(c.overall_automation_rate)} / AI関与 ${pct(c.ai_involvement_rate)} / カバー ${pct(c.coverage_rate)}`);
    const ceiling = result.classified_ceiling;
    console.log(`現行分類での上限 ${ceiling.numerator}/${ceiling.denominator} = ${(ceiling.rate * 100).toFixed(6)}%（実績ではない）`);
    console.log(`現在の実行候補 ${result.opportunities.filter(task => task.state === 'act').length}件 / 期限切れ評価 ${result.opportunities.filter(task => task.assessment_stale).length}件（期限切れだけでは再開しない）`);
    const bound = result.classified_pre_dispatch_bound;
    console.log(`現行分類を維持した配信前上限 ${bound.numerator}/${bound.denominator} = ${(bound.rate * 100).toFixed(6)}% / 配信条件 ${(result.target_ai_execution_rate * 100).toFixed(0)}%超`);
    console.log(`既存${bound.transfers}件の移管と未着手${bound.starts}件の完遂を仮定。配信前に残る実施中業務は${bound.held_active}件。`);
    console.log(bound.target_exceeds_upper_bound
      ? '現行分類では配信前に目標へ届かない。未配信業務や人の実行を先取りしない。'
      : '上限は実績と異なる。各業務の実行証拠と配信ゲートの確認が必要。');
    const delegated = result.pre_dispatch_with_handover;
    console.log(`権限判断の対象も全て完遂した仮定で配信前は ${delegated.numerator}/${delegated.denominator} = ${(100 * delegated.rate).toFixed(2)}%。`
      + `未着手${delegated.starts}件の開始を含め、必要な実施中の移管は${delegated.active_transfers_required}件、試算との差は${delegated.missing_transfers}件。実績・委任・配信許可には含めない。`);
    for (const relaxed of [result.pre_dispatch_execution_bound, result.pre_dispatch_upper_bound])
      console.log(`参考・分類を緩めた仮定 ${relaxed.numerator}/${relaxed.denominator} = ${(relaxed.rate * 100).toFixed(6)}%（実行可能性の根拠には使わない）`);
    console.log('状態 | task | AI実行率の差分pt | 総合の差分pt | 見積分 | 次の作業');
    for (const t of result.opportunities) console.log(`${t.state} | ${t.task_index}: ${t.task} | +${t.potential.delta_pp.toFixed(3)} | +${t.potential.overall_delta_pp.toFixed(3)} | ${t.estimated_minutes ?? '未評価'} | ${t.next_step}`);
    for (const line of result.limitations) console.log(line);
  }
}
