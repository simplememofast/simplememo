// The existing daily Act queue owns these reminders. It does not query analytics,
// start a rollout, approve a measurement, or write the feature ledger.
import { createHash } from 'node:crypto';

const DAY = 86_400_000;
const ordered = value => Array.isArray(value) ? value.map(ordered)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, ordered(value[k])]))
    : value;

export function featureContract(f) {
  const { id, backlog_id, declared_at, shipped_at, evaluation_at, metric, measurement_plan,
    evaluation_policy, implementation_dependencies, rollback_policy } = f;
  // Delivery state and the time of the last store lookup can change after
  // launch. They must not strand an existing review of the same release.
  const release = f.release && Object.fromEntries([
    'app_version', 'build_number', 'source_commit', 'app_store_version_id',
    'build_id', 'rollout_start_utc', 'planned_window_end_utc',
  ].map(k => [k, f.release[k]]));
  const fields = { id, backlog_id, declared_at, shipped_at, evaluation_at, metric,
    measurement_plan, evaluation_policy, implementation_dependencies, release, rollback_policy };
  return createHash('sha256').update(JSON.stringify(ordered(fields))).digest('hex');
}

export function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

export function validInstant(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  const iso = new Date(value).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z');
}

export function reviewProblems(f, today, now) {
  const errors = [];
  const policy = f.evaluation_policy;
  if (policy?.fixed_review_date && f.evaluation_at !== policy.fixed_review_date)
    errors.push('評価日が事前に固定した日付と一致しない');
  if (f.shipped_at && f.evaluation_at && f.evaluation_at < f.shipped_at)
    errors.push('評価日が出荷日より前');
  const start = f.release?.rollout_start_utc, end = f.release?.planned_window_end_utc;
  if (start != null || end != null) {
    if (!validInstant(start) || !validInstant(end) || Date.parse(end) <= Date.parse(start)
      || start.slice(0, 10) !== f.shipped_at || end.slice(0, 10) > f.evaluation_at
      || (policy?.observation_days != null && (!Number.isSafeInteger(policy.observation_days)
        || Date.parse(end) - Date.parse(start) !== policy.observation_days * DAY)))
      errors.push('観測期間が出荷日・日数・評価日と一致しない');
  }
  if (f.evaluated_at != null && !f.verdict) errors.push('判定日があるのに判定が無い');
  if (f.verdict) {
    if (now && Date.parse(end) > now.getTime()) errors.push('観測期間が終了する前の判定');
    if (!f.shipped_at || !validDay(f.evaluation_at) || !validDay(f.evaluated_at)
      || f.evaluated_at < f.evaluation_at || f.evaluated_at > today)
      errors.push('判定には出荷と、評価日以降かつ未来でない実際の判定日が必要');
    if (typeof f.learning !== 'string' || !f.learning.trim()) errors.push('判定したのに learning が無い');
  }
  return errors;
}

// Build one snapshot for both derivation and closure. The release and metric are
// committed to the action identity, so replacing either cannot settle an old item.
export function featureReviewQueue(doc, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const queue = new Map();
  for (const f of doc.features) {
    if (!f.shipped_at) continue;
    const key = featureContract(f);
    // Only called on a validated ledger by observedFeatureReviews.
    const complete = Boolean(f.verdict);
    const due = validDay(f.evaluation_at) && f.evaluation_at <= today;
    const end = Date.parse(f.release?.planned_window_end_utc);
    const phase = end > now.getTime() ? 'waiting' : complete ? 'reviewed'
      : due ? 'due' : Number.isFinite(end) ? 'retain' : 'waiting';
    queue.set(key, { id: f.id, evaluation_at: f.evaluation_at, phase,
      verdict: f.verdict, evaluated_at: f.evaluated_at });
  }
  return queue;
}

export function deriveFeatureReviews({ featureReviews }) {
  const actions = [];
  for (const [key, item] of featureReviews ?? []) {
    if (!['retain', 'due'].includes(item.phase)) continue;
    const due = item.phase === 'due';
    actions.push({
      id: 'act-feature-review-' + key, source: 'feature_review', domain: null, auto: null,
      touches: ['data/feature-outcomes.json'],
      title: due ? '機能の評価結果と学びを記録する' : '機能の観測期間が終了したため、評価用の集計を確保する',
      detail: item.id + '（評価日 ' + item.evaluation_at + '）。'
        + (due ? '出荷版、期間、対象外の端末、欠測と母数を照合し、事前の基準で判定する。'
          : '既存の許可された集計を確保する。評価日までは判定しない。')
        + '対象版や期間を変えず、欠測を成功やゼロとして扱わない。',
      close_check: { kind: 'feature_reviewed', params: { contract: key } },
    });
  }
  return actions;
}

export function featureReviewed({ contract }, { featureReviews }) {
  const item = featureReviews?.get(contract);
  if (item?.phase !== 'reviewed') return { closed: false, evidence: '同じ機能・出荷版・事前計画の判定と学びを未確認' };
  return { closed: true, evidence: item.id + ' ' + item.evaluated_at + ' ' + item.verdict + '（判定と学びを確認）' };
}
