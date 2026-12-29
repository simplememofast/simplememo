import crypto from 'node:crypto';
import { summarize } from '../automation-rate.mjs';

// Owner revised the goal on 2026-09-12 to strictly greater than 98%.
export const OWNER_TARGET_AI_EXECUTION_RATE = 0.98;
export const exceedsOwnerTarget = rate => Number.isFinite(rate) && rate > OWNER_TARGET_AI_EXECUTION_RATE;
export const digest = value => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export function fingerprints(coverage) {
  const rows = coverage.tasks.map(({ area, task, executor }) => ({ area, task, executor }))
    .sort((a, b) => `${a.area}::${a.task}`.localeCompare(`${b.area}::${b.task}`, 'en'));
  return {
    inventory: digest(rows.map(({ area, task, executor }) => ({ area, task, excluded: executor === 'intentional_no' }))),
    execution: digest(rows),
  };
}
export function capture(coverage, sourceCommit, now = new Date().toISOString()) {
  return { observed_at: now, source_commit: sourceCommit, ...fingerprints(coverage), ...summarize(coverage).overall };
}
