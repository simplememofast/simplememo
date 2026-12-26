// A partially observed release with missing dimensions cannot be measured
// retrospectively after the original rows expire. Only the negative result
// is derivable here. This module has no release or coverage-ledger authority.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { featureContract, validDay, validInstant } from './feature-review.mjs';

// A verdict on this known incomplete release must retain its evidence, even
// if an editor removes its status or the evidence object itself.
export const LOST_WINDOW_ID = 'obsidian_nested_destinations_20260906';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const requireFact = (condition, message) => { if (!condition) throw new Error(message); };

export function assessLostWindow(feature, observationBytes, availability, checkedOn) {
  const { release, evaluation_policy: policy } = feature;
  const observation = JSON.parse(observationBytes);
  requireFact(validDay(checkedOn) && validDay(feature.evaluation_at)
    && checkedOn >= feature.evaluation_at && feature.evaluation_at === policy?.fixed_review_date
    && policy.missing_telemetry === 'measurement_failed', '評価日または欠測時の事前規則が一致しない');
  requireFact(feature.id === LOST_WINDOW_ID && feature.observation === 'data/obsidian-feature-observation-20260911.json'
    && observation.sql === 'docs/measurements/obsidian-nested-20260911.sql', '部分観測の出所が異なる');
  requireFact(feature.metric?.key === 'obsidian_configured_file_append_rate'
    && feature.metric.numerator === 'obsidian_append_success'
    && feature.metric.denominator === 'obsidian_append_success|obsidian_append_failed'
    && feature.metric.filters?.method === 'file' && feature.metric.filters?.write_stage === 'vault'
    && feature.metric.filters?.obsidian_layout === 'nested', '観測対象の指標が異なる');
  const { version, build, start_utc, end_utc, earliest_retained_day, retained_events } = availability;
  requireFact(observation.feature_id === feature.id && version === release.app_version && build === release.build_number
    && version === observation.app_version && build === observation.build_number
    && start_utc === release.rollout_start_utc && end_utc === release.planned_window_end_utc
    && start_utc === observation.window_start_utc && end_utc === observation.planned_window_end_utc,
  '機能、出荷版、観測期間のいずれかが一致しない');
  const cutoff = Date.parse(observation.snapshot_cutoff_utc);
  requireFact(validInstant(observation.snapshot_cutoff_utc) && Date.parse(start_utc) < cutoff && cutoff < Date.parse(end_utc)
    && validDay(earliest_retained_day) && Date.parse(earliest_retained_day) > cutoff
    && earliest_retained_day <= checkedOn && retained_events === 0,
  '既知の観測の消失を確認できない');
  requireFact(observation.internal_install_exclusion_applied === false
    && observation.app_store_only_cohort_verified === false && observation.feature_success_rate === null
    && observation.classification_state === 'missing_for_all_observed_write_outcomes'
    && Array.isArray(observation.write_outcomes), '部分観測の条件が異なる');
  let unknown = 0;
  for (const row of observation.write_outcomes) {
    requireFact(row.method === 'file' && row.write_stage === null && row.layout === null
      && [row.success_events, row.failure_events].every(n => Number.isSafeInteger(n) && n >= 0),
    '部分観測に対象外の行がある');
    unknown += row.success_events + row.failure_events;
  }
  requireFact(Number.isSafeInteger(unknown) && unknown > 0, '分類不能な実観測がない');
  return {
    verdict: 'measurement_failed',
    evidence: {
      kind: 'expired_obsidian_window', contract_sha256: featureContract(feature),
      observation_sha256: digest(observationBytes), checked_on: checkedOn,
      // Allowlist only aggregate facts. Never serialize a provider response.
      availability: { version, build, start_utc, end_utc, earliest_retained_day, retained_events },
      unclassified_in_partial_snapshot: unknown, internal_exclusion_verified: false,
      app_store_only_verified: false, eligible_attempts: null, feature_success_rate: null,
    },
  };
}

export function verifyLostWindow(f, observationBytes) {
  const review = f.evaluation_evidence;
  requireFact(f.status === 'evaluated_with_expired_window' && review?.kind === 'expired_obsidian_window',
    '元の観測期間を復元できない判定の記録が必要');
  const expected = assessLostWindow(f, observationBytes, review.availability, review.checked_on);
  requireFact(f.verdict === expected.verdict && f.evaluated_at >= review.checked_on
    && isDeepStrictEqual(review, expected.evidence), '欠測の判定・証拠が元の観測に合わない');
}
