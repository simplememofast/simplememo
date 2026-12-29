import { validDay } from './feature-review.mjs';

// Both the public schema sample and the private daily reports use these
// fields. No query value, campaign or source breakdown belongs in a result.
export function searchColumnState(status, report) {
  const name = report?.report, columns = report?.columns;
  if (!validDay(status?.date) || !validDay(report?.processing_date) || report.processing_date > status.date ||
      typeof name !== 'string' || !/^(App Downloads|App Store Discovery and Engagement) (Standard|Detailed)$/.test(name) ||
      !Array.isArray(status.available_reports) || !status.available_reports.includes(name) ||
      !Number.isSafeInteger(report.row_count) || report.row_count < 0 ||
      !Array.isArray(columns) || !columns.length || new Set(columns).size !== columns.length ||
      !columns.every(c => typeof c === 'string' && c.trim() === c && c.length > 0)) return 'unverified';
  if (report.row_count === 0) return 'empty_report';
  if (!columns.includes('Search Term')) return 'column_absent';
  return ['Date', 'Territory', 'Source Type'].every(c => columns.includes(c)) ? 'inspect_rows' : 'missing_dimensions';
}
