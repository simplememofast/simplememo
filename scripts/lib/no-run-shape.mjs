// 無運転（no_run）の行の形と JST の日付。純関数だけで、読み取りの部品（no-run-days.mjs）には依存しない ——
// 台帳のブランチを突き合わせる autopilot-act-reconcile.mjs が、GitHub を読む側を引き込まずに使うため。
/** この日より前の欠けは遡って埋めない（オーナーが承認した範囲の始まり）。 */
export const RECORD_FROM = '2026-12-12';
const DAY = 864e5, JST = 9 * 36e5;
export const dayStart = day => Date.parse(`${day}T00:00:00Z`) - JST;
export const nextDay = day => new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
export const compact = day => day.replaceAll('-', '');

/** Act の PR ブランチから持ち込んでよい no_run の行の形。ほかの形は持ち込ませない。 */
export function automaticNoRunShape(row) {
  return row.route === 'none' && row.outcome === 'no_run' && row.attempted === false && row.source === 'act-reconcile'
    && row.date_jst >= RECORD_FROM && row.run_id === `ap-${compact(row.date_jst)}-none`
    && row.external_ref == null && row.failure_class === 'route-absent' && row.failure_stage === 'absent'
    && row.pr == null && row.artifact == null
    && typeof row.detected_note === 'string' && row.detected_note.startsWith('GitHub Actions API: ')
    && Number.isFinite(Date.parse(row.detected_at)) && Date.parse(row.detected_at) >= dayStart(nextDay(row.date_jst));
}
