import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  LEDGER_PATH, observedFeatureReviews, reviewExpiredWindow, summarize, validate,
} from './check-feature-outcomes.mjs';
import { classify, derive, merge, reconcile, validateLedger } from './autopilot-act.mjs';
import { featureContract, featureReviewed } from './lib/feature-review.mjs';
import { assessLostWindow } from './lib/feature-evidence.mjs';

const feature = JSON.parse(readFileSync(LEDGER_PATH)).features.find(f => f.id === 'obsidian_nested_destinations_20260906');
const matrix = JSON.parse(readFileSync(new URL('../data/authority-matrix.json', import.meta.url)));
const observation = readFileSync(new URL('../' + feature.observation, import.meta.url));
const original = structuredClone(feature);
for (const key of ['evaluated_at', 'verdict', 'learning', 'evaluation_evidence']) delete original[key];
original.status = 'observing_with_telemetry_gap';
const checked = '2026-12-26';
const pending = () => ({ features: [structuredClone(original)] });
const receipt = () => [{
  success: true, meta: { rows_written: 0, changed_db: false },
  results: [{ version: '5.8.46', build: '1179', start_utc: '2026-09-08T17:13:59Z',
    end_utc: '2026-10-06T17:13:59Z', earliest_retained_day: '2026-09-26', retained_events: 0 }],
}];
function context(doc, time) {
  return { today: time.slice(0, 10), runsDoc: { runs: [] },
    featureReviews: observedFeatureReviews(doc, new Date(time)) };
}
const actions = ctx => derive(ctx).filter(a => a.source === 'feature_review');

test('日次処理が観測終了を拾い、同じ依頼を評価日まで保持し、判定後に一度だけ閉じる', () => {
  const d = pending(), ledger = { actions: [] };
  assert.deepEqual(actions(context(d, '2026-10-06T17:13:58Z')), []);
  const retain = context(d, '2026-10-06T17:13:59Z');
  const [item] = actions(retain);
  assert.match(item.title, /集計を確保/);
  assert.equal(classify(item, matrix).owner, 'ai');
  assert.equal(item.auto, null);
  merge(ledger, [item], retain.today);
  const due = context(d, '2026-10-18T00:00:00Z');
  merge(ledger, actions(due), due.today);
  assert.equal(ledger.actions.length, 1);
  assert.match(ledger.actions[0].title, /学び/);
  assert.deepEqual(reconcile(ledger, due), []);
  assert.deepEqual(reconcile(ledger, { today: checked }), []);
  assert.deepEqual(reconcile(ledger, context({ features: [] }, checked)), []);
  const reviewed = context({ features: [feature] }, checked);
  assert.deepEqual(actions(reviewed), []);
  assert.equal(reconcile(ledger, reviewed).length, 1);
  assert.match(ledger.actions[0].evidence, /measurement_failed/);
  assert.equal(reconcile(ledger, reviewed).length, 0);
  assert.deepEqual(validateLedger(ledger, matrix), []);
});

test('元の版、対象期間、事前の指標を変えた結果では閉じない', () => {
  const other = structuredClone(feature);
  other.id = 'another_release';
  other.evaluation_evidence = undefined;
  other.status = 'evaluated';
  other.observation = undefined;
  const params = { contract: featureContract(other) };
  assert.equal(featureReviewed(params, context({ features: [other] }, checked)).closed, true);
  const store = structuredClone(other);
  store.release.phased_release_state = 'COMPLETE';
  store.release.observed_at = '2026-11-03T00:00:00Z';
  assert.equal(featureReviewed(params, context({ features: [store] }, checked)).closed, true);
  for (const change of [
    f => { f.release.build_number = '9999'; },
    f => { f.id = 'other'; },
    f => { f.release.source_commit = '0'.repeat(40); },
    f => { f.evaluation_policy.minimum_flat_attempts += 1; },
    f => { f.metric.key = 'replacement'; },
    f => { f.evaluation_at = f.evaluation_policy.fixed_review_date = '2026-10-19'; },
  ]) {
    const f = structuredClone(other);
    change(f);
    assert.equal(featureReviewed(params, context({ features: [f] }, checked)).closed, false);
  }
  assert.equal(featureContract(original), featureContract(Object.fromEntries(Object.entries(original).reverse())));
});

test('失われた原期間は計測失敗。分類・内部端末・製品成績を推定せず再実行は不変', () => {
  const before = pending(), input = receipt();
  input[0].results[0].unexpected = 'private-example';
  const after = reviewExpiredWindow(before, feature.id, input, checked);
  assert.deepEqual(after.features[0], feature);
  assert.equal(before.features[0].verdict, undefined);
  const proof = after.features[0].evaluation_evidence;
  assert.equal(proof.unclassified_in_partial_snapshot, 62);
  assert.equal(proof.feature_success_rate, null);
  assert.equal(proof.eligible_attempts, null);
  assert.equal(proof.internal_exclusion_verified, false);
  assert.equal(proof.app_store_only_verified, false);
  assert.equal(JSON.stringify(after).includes('private-example'), false);
  assert.equal(reviewExpiredWindow(after, feature.id, input, '2026-12-27'), after);
  input[0].results[0].earliest_retained_day = '2026-09-27';
  assert.throws(() => reviewExpiredWindow(after, feature.id, input, '2026-12-27'), /既存/);
});

test('資料なし、部分読取、他の版、未来、観測中の窓を決着させない', () => {
  for (const change of [
    x => { x.length = 0; }, x => x.push(x[0]), x => { x[0].success = false; },
    x => { x[0].meta.rows_written = 1; }, x => { x[0].meta.changed_db = true; },
    x => { delete x[0].meta; }, x => { x[0].results = []; },
    x => { x[0].results[0].retained_events = null; },
    x => { x[0].results[0].retained_events = 1; },
    x => { x[0].results[0].earliest_retained_day = '2026-09-10'; },
    x => { x[0].results[0].earliest_retained_day = '2026-02-31'; },
    x => { x[0].results[0].earliest_retained_day = '2026-12-27'; },
    x => { x[0].results[0].build = '1342'; },
    x => { x[0].results[0].end_utc = '2026-10-06T17:14:00Z'; },
  ]) {
    const x = receipt();
    change(x);
    assert.throws(() => reviewExpiredWindow(pending(), feature.id, x, checked));
  }
  assert.throws(() => reviewExpiredWindow(pending(), feature.id, receipt(), '2026-10-17'));
  assert.throws(() => reviewExpiredWindow(pending(), 'other', receipt(), checked));
  for (const edit of [
    o => { o.write_outcomes[0].layout = 'flat'; }, o => { o.write_outcomes = []; },
    o => { o.write_outcomes[0].failure_events = -1; }, o => { o.internal_install_exclusion_applied = true; },
  ]) {
    const o = JSON.parse(observation);
    edit(o);
    assert.throws(() => assessLostWindow(original, JSON.stringify(o), receipt()[0].results[0], checked));
  }
});

test('判定の改変、宣言の取り替え、空の学び、日付の逆転を検出する', () => {
  for (const edit of [
    f => { f.verdict = 'success'; }, f => { f.learning = '  '; },
    f => { f.evaluated_at = '2026-10-17'; }, f => { f.evaluated_at = '2026-12-27'; },
    f => { f.evaluated_at = '2026-11-31'; }, f => { f.evaluation_at = '2026-10-20'; },
    f => { f.evaluation_policy.minimum_flat_attempts = 1; },
    f => { f.release.planned_window_end_utc = '2026-10-07T17:13:59Z'; },
    f => { f.evaluation_evidence.observation_sha256 = '0'.repeat(64); },
    f => { f.evaluation_evidence.feature_success_rate = 1; },
    f => { delete f.evaluation_evidence; },
    f => { f.verdict = 'success'; delete f.status; delete f.observation; delete f.evaluation_evidence; },
    f => { f.verdict = null; }, f => { f.release.rollout_start_utc = '2026-09-08T24:00:00Z'; },
    f => { f.observation = '../unknown.json'; },
  ]) {
    const f = structuredClone(feature);
    edit(f);
    const doc = { features: [f] };
    assert.ok(validate(doc, { today: checked }).problems.length);
    assert.throws(() => observedFeatureReviews(doc, new Date(checked)));
  }
  assert.throws(() => observedFeatureReviews({ features: [feature, feature] }, new Date(checked)));
});

test('同日でも実際の観測終了まで判定しない。未出荷、読取不能、不明な候補も閉じない', () => {
  const before = '2026-10-06T17:13:58Z';
  const end = '2026-10-06T17:13:59Z';
  const doc = pending(), f = doc.features[0];
  f.id = 'same_day';
  f.evaluation_at = f.evaluation_policy.fixed_review_date = '2026-10-06';
  assert.deepEqual(actions(context(doc, before)), []);
  assert.equal(actions(context(doc, end)).length, 1);
  Object.assign(f, { verdict: 'undecidable', evaluated_at: '2026-10-06', learning: '対象不足' });
  assert.throws(() => context(doc, before), /観測期間/);
  assert.equal(actions(context(doc, end)).length, 0);
  f.backlog_id = 'unknown';
  assert.throws(() => context(doc, end), /backlog_id/);
  assert.throws(() => reviewExpiredWindow(doc, f.id, receipt(), checked));
  for (const broken of [null, {}, { features: [null] }, { features: [3] }]) {
    assert.throws(() => context(broken, end));
    assert.throws(() => reviewExpiredWindow(broken, feature.id, receipt(), checked));
  }
  const noShip = { features: [{ id: 'not_shipped' }] };
  assert.deepEqual(actions(context(noShip, checked)), []);
  const withoutWindow = pending();
  delete withoutWindow.features[0].release;
  assert.deepEqual(actions(context(withoutWindow, '2026-10-17')), []);
  assert.equal(actions(context(withoutWindow, '2026-10-18')).length, 1);
});

test('the original evaluation date and a conclusive verdict both matter in the feature summary', () => {
  const summary = summarize({features:[feature]});
  assert.equal(summary.completed, 1);
  assert.equal(summary.measurementFailed, 1);
  assert.equal(summary.conclusiveOnTime, 0);
  for (const verdict of ['success','failure','no_change','undecidable','measurement_failed']) {
    const onTime = {...original, verdict, evaluated_at:original.evaluation_at, learning:'Review recorded'};
    const late = {...onTime, evaluated_at:checked};
    const counts = summarize({features:[onTime, late]});
    assert.equal(counts.completed, 2);
    assert.equal(counts.conclusiveOnTime, ['success','failure','no_change'].includes(verdict) ? 1 : 0);
  }
});
