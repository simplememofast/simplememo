import { isSitePage } from './gsc.mjs';

// Search queries can contain personal contact details even when GSC reports
// only one impression. Published snapshots retain only aggregate omissions.
// Every record carries this name, and the AI merge refuses a handoff recorded under another one.
const RULE = 'personal-contact-v1';
// 060 can be assigned to mobile phones since December 2024, as 070, 080 and 090 are. Digits before or
// after do not stop a match: that also omits some runs of model numbers, which only costs a row.
const PERSONAL_CONTACT = /@|(?:\+81[-\s]*[5-9]0|0[5-9]0)[-\s]*\d{4}[-\s]*\d{4}/i;
const QUERY_KINDS = [['queries', 'queries'], ['query-pages', 'query_pages']];
// The export keeps what was typed, and a Japanese keyboard gives ＠, ０９０ and a long-vowel mark or a
// dash where the hyphen goes. Only the comparison is folded; rows that stay are written as they came.
const DASHES = /[\u2010-\u2015\u2212\u2500\u2501\u30FC]/g;
const isPrivate = row => PERSONAL_CONTACT.test(String(row.query).normalize('NFKC').replace(DASHES, '-'));

// Job summaries and run logs of this public repository are public, every day. Output written for
// them (seo-daily's summary, --check and --write runs) carries counts, positions, CTRs, cluster
// aggregates and the site's own page paths, never the text of a search query or of a URL the site
// does not publish: whoever searches or links chooses that text, and a model reading public Actions
// pages would otherwise get it outside the Autopilot digest's rules (security audit F6).
export const QUERY_WITHHELD = '[検索語は非表示]';
export const PAGE_WITHHELD = '[サイトに無いURL]';
export const publicPage = page => (isSitePage(page) ? page : PAGE_WITHHELD);

/** Rows the rule would omit. Counts only, so callers can report it in a public log. */
export const countPrivateQueries = buckets =>
  QUERY_KINDS.reduce((n, [kind]) => n + (buckets[kind] ?? []).filter(isPrivate).length, 0);

/**
 * Remove those rows and return the counts to publish as `meta.public_query_omissions`.
 * Call it before buildMeta(), so row_counts match the files.
 *
 * `earlier` is the record a source snapshot already carries. Its rows are gone, so counting
 * only what is left would publish a zero for a window that did have omissions.
 */
export function omitPrivateQueries(buckets, earlier = null) {
  if (earlier && earlier.rule !== RULE) throw new Error(`Cannot add ${RULE} counts to a ${earlier.rule} record`);
  const omitted = { queries: 0, query_pages: 0, clicks: 0, impressions: 0 };
  for (const key of Object.keys(omitted)) omitted[key] += earlier?.[key] ?? 0;
  for (const [kind, countKey] of QUERY_KINDS) {
    buckets[kind] = buckets[kind].filter(row => {
      if (!isPrivate(row)) return true;
      omitted[countKey]++;
      omitted.clicks += row.clicks || 0;
      omitted.impressions += row.impressions || 0;
      return false;
    });
  }
  return { rule: RULE, ...omitted };
}
