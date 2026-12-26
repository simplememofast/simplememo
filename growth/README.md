# growth/ — the measurement loop, as files

This directory exists because of one failure, and it is worth stating plainly.

On 2026-07-01/02, twelve pages were retitled and frozen with an evaluation date
of 07-29/30 written into a report. The date passed. Six weeks of subsequent
reports each repeated "decide on 7/29" and moved on. Nothing was broken and
nobody was careless — there was simply **no artifact that could be overdue**.
The plan lived in prose, and prose does not raise its hand.

Everything here follows from that: state lives in files, dates are checked by
CI, and decisions require evidence that can be pointed at.

## Layout

```
growth/
  data/gsc/<label>/     committed Search Console snapshots (meta + one JSON per dimension)
  data/appstore/        App Store Connect aggregate shapes (manual ingest-asc) and a drop
                        zone for the hand-transcribed CPP table — see "Site → install measurement"
  input/                drop zone for raw GSC CSVs — see GSC_OWNER_ACTION.md
  experiments/          experiments.json — the ledger
  reports/              generated weekly reports
  lib/                  csv.mjs · bigquery.mjs · export-health.mjs · snapshot.mjs ·
                        gsc.mjs · ledger.mjs · clusters.mjs
  scripts/              ingest-gsc · ingest-bigquery · bq-preflight · analyze ·
                        experiments · check-experiments · weekly-report
```

No dependencies. The repo has no root `package.json` and no build step, so
every script runs under a bare `node` (v20+, matching CI) — including the
BigQuery client, which is `lib/bigquery.mjs` rather than `@google-cloud/bigquery`
for that reason.

## The loop

```
BigQuery bulk export ──▶ bq-preflight ──▶ ingest-bigquery ──┐   (daily, CI)
                                                            │
GSC CSV export ──────────────────────▶ ingest-gsc ──────────┤   (manual, fallback)
                                                            ▼
                                                   snapshot (committed)
                                                            │
                            ├──▶ analyze ──────▶ opportunities / CTR gap / unanswered /
                            │                    decay / cannibalisation
                            │
                            └──▶ weekly-report ─▶ growth/reports/YYYY-MM-DD-weekly.md
                                                            │
  experiments.json ◀── evaluate ◀───────────────────────────┘
        │
        └──▶ check-experiments (CI) ──▶ annotation + job summary when a date passes
```

Both ingests write the same snapshot through `lib/snapshot.mjs`. Nothing
downstream can tell which one produced it, which is the point: a totals rule or
a curve fit that drifted between two copies would show up as a step change on
the day the source switched, and would be read as the site changing.

## Commands

```sh
# BigQuery bulk export — what CI runs daily. Setup: growth/BIGQUERY_SETUP.md
node growth/scripts/bq-preflight.mjs                     # is the export landing, and whole?
node growth/scripts/ingest-bigquery.mjs --site sc-domain:simplememofast.com
node growth/scripts/ingest-bigquery.mjs --days 7 --dry-run   # inspect without writing

# CSV fallback: once a week, after dropping the export into growth/input/
# (see GSC_OWNER_ACTION.md). Still needed until the export has 28 days of history.
node growth/scripts/ingest-gsc.mjs --label 2026-08-09 --period 2026-07-12..2026-08-08
node growth/scripts/weekly-report.mjs --write

# detectors, individually
node growth/scripts/analyze.mjs
node growth/scripts/analyze.mjs --only ctr-gap --top 30
node growth/scripts/analyze.mjs --json          # for piping

# experiments
node growth/scripts/experiments.mjs due
# plan.json supplies control (including confounders for pre_post), min_sample and stop_conditions.
# Use measured baseline values for the same page and period. The numbers below illustrate the syntax.
node growth/scripts/experiments.mjs add --page /example/ --type title_test --design plan.json \
  --started 2026-08-09 --evaluate 2026-09-09 --baseline-window 2026-07-12..2026-08-08 \
  --baseline-clicks 4 --baseline-impressions 200 --baseline-ctr 0.02 --baseline-position 7.5 \
  --baseline-source growth/data/gsc/2026-08-09/pages.json
# --snapshot: eligible single-page or exact query-page GSC CTR/position/impressions only
node growth/scripts/experiments.mjs evaluate <id> --decision <decision> --snapshot <label> --note "comparison and limitations"
# Other scopes, metrics and diagnostics: growth/EXPERIMENT_EVIDENCE.md
node growth/scripts/experiments.mjs evaluate <id> --decision measurement_failed --review /private/review.json

# what CI runs
node growth/scripts/check-experiments.mjs
node growth/scripts/check-experiment-evidence.mjs
```

## Design decisions worth knowing before you change something

**Snapshots are committed.** They are small JSON and they are the reason a
decision made in August can be re-derived in October from the same bytes. Do
not gitignore them.

**`due` and `overdue` are computed, never stored.** A stored flag would have to
be refreshed by someone, and "someone forgot to refresh it" is the bug this
directory exists to prevent. They are functions of `evaluation_at` and today.

**Overdue experiments do not fail CI by default.** A green SEO Validation is
what lets `auto-merge.yml` merge to main, and merging to main *is* the
production deploy. Blocking on an unevaluated retitle would also block every
unrelated bugfix, and would create pressure to rubber-stamp a decision just to
ship. So the default is a GitHub annotation plus a job-summary table — visible
without opening a log, but never a hostage situation. `--strict` blocks, for
scheduled or local use.

**A malformed ledger DOES fail CI.** An entry that cannot be parsed can never
come due, so a broken file would silently switch the gate off.

**`evaluate` requires evidence for the target metric.** GSC comparisons require
an explicitly selected snapshot, the exact page/query scope, numeric rows and
complete comparable periods. Other metrics need a registered measurement
contract and an explicit review. Diagnostic and administrative closures do not
claim efficacy. `--force` no longer bypasses the requirement. See
[EXPERIMENT_EVIDENCE.md](EXPERIMENT_EVIDENCE.md) for commands and validation limits.

**Business relevance is hand-maintained, on purpose.** `BUSINESS_RELEVANCE` in
`lib/gsc.mjs` maps URL patterns to how close a page's readers are to
installing. It cannot come from Search Console, which knows about clicks and
not about intent to install. Without it the queue ranks by impression volume
alone — which is how effort ends up in the largest cluster rather than the one
that produces users. When you add a cluster, add its pattern.

**The expected-CTR curve prefers the site's own data.** `buildCtrCurve` derives
CTR-by-position from the snapshot itself and falls back to a conservative
reference table only where a position bucket has under 500 impressions.
Generic curves are built from English, commercially-skewed samples and run high
here; an inflated expectation manufactures "opportunities" that are just normal
performance. `meta.ctr_curve_derived_positions` records which buckets were
measured rather than assumed.

**GSC page URLs are resolved against the real page inventory.** This site
canonicalises directory pages with a trailing slash (`/vs/capacities/`) and flat
pages without one (`/blog/line-keep-alternative`), so string rules alone get
roughly sixty blog and devlog pages wrong — and a mis-normalised path fails to
join silently, which looks identical to "that page has no data". `toPath()`
consults `scripts/lib/site-files.js` and passes unknown paths through unchanged
so that GSC-reported 404s and spam URLs stay visible.

**Ingest runs daily; snapshots stay weekly.** `.github/workflows/seo-daily.yml`
pulls a fresh 28-day window every morning, runs the detectors and writes them to
the job summary — but commits nothing except on Mondays. Committing daily would
put ~180 MB of near-duplicate JSON a year into the repo the site is served from,
and would quietly break decay: `previousSnapshot()` returns the label
immediately before, so daily snapshots would be compared against a baseline
sharing 27 of their 28 days. Every delta would collapse toward zero while still
printing a confident cause. The daily value is seeing today's numbers, not
accumulating history.

**A stale export fails the workflow.** This is the same failure the directory
exists for, relocated: a pipeline that stops delivering does not raise its hand,
it reports smaller numbers, and smaller numbers get explained. `bq-preflight.mjs`
runs first and `--strict` makes staleness an incident rather than a data point.

## Site → install measurement (as of 2026-10-14)

Store clicks are measured on the pages that load GA4. Installs from the site
are not yet counted: each source below sees part of the path, and none yields a recurring
site-attributed number. [site-acquisition-collection.md](../docs/growth/site-acquisition-collection.md)
describes the private, descriptive view built on these sources.

**Live.**

- Pages that load GA4 send `app_store_click`, `seo_cta_click` and
  `seo_cta_impression` through `js/app-store-tracking.js`. App Store links carry
  `pt` and a pooled `ct` (`web_obsidian_v1` / `web_other_v1`; pages under a
  registered freeze keep their earlier token), and
  `scripts/tag-cta-placements.js --check` enforces that in CI.
- The fixed `ga4-funnel` report reads Store-click sessions from the GA4
  BigQuery export through `.github/workflows/analytics-read.yml`
  (`workflow_dispatch` only; the output is encrypted and stays private).
- The iOS repository fetches App Store Connect Analytics Reports daily
  (`asc-analytics.yml`), including App Downloads Detailed with `Download Type`,
  `Source Type`, `Source Info` (the referrer) and `Campaign`.
- From 5.9.16 (iOS PR #669) the app starts the AppsFlyer SDK again unless the
  device denies or restricts tracking or an earlier in-app acquisition refusal
  is stored, and it reports a bounded `acquisition_attribution_received` label
  to the API.

**Wired, but not yet a site-attributed install count.**

- Only the Detailed report has `Source Info` and `Campaign`. Apple thresholds
  report rows (for example, omitting rows with data from fewer than five users
  or five unique devices) and applies extra safeguards to Detailed reports
  ([Apple](https://developer.apple.com/help/app-store-connect-analytics/overview/analytics-reports-api/)).
  The own-site referrer and `ct` campaign first-download cells can therefore
  stay empty; empty means unknown, not zero. On iOS, Apple also files taps from
  Chrome and other non-Safari browsers under that browser as an app referrer,
  not under the site's web referrer
  ([Apple](https://developer.apple.com/help/app-store-connect-analytics/acquisition/acquisition/)).
- An AppsFlyer install counted as site acquisition only when it arrived through
  the owned-web OneLink pilot link (`owned_web` + `obsidian_bridge_pilot_v1`).
  Only the nine Obsidian hub hero buttons carried it, from 2026-10-15
  ([PR #1047](https://github.com/simplememofast/simplememo/pull/1047),
  [pilot handoff](ONELINK_PILOT.md)) until
  [#2381](https://github.com/simplememofast/simplememo/pull/2381) (decided
  2026-11-17) put them back on direct App Store links
  (`growth/onelink-pilot.json` state `rolled_back`). From then on no site link
  carries it. The boundary is that PR's production deployment, recorded in
  `measurement_changes` after readback. Installs from the site's plain App
  Store links are normally reported as Organic, mixed with every other
  unattributed install.
- `node scripts/company-os.mjs acquisition-status` lays these sources side by
  side in private state. A naturally scheduled run of that collection has not
  been verified yet, so check each source's observed date before reading a
  value as current.
- `growth/scripts/ingest-asc.mjs` copies the shape of the iOS-side aggregates
  into `data/appstore/`: column names, row counts, date ranges and numeric
  sums, never breakdown values (this repository is public). A `Counts` sum
  spans every download type and source, updates and redownloads included, so it
  is neither an install count nor a site-driven one. The script runs by hand
  against a sibling iOS checkout, and the only committed snapshot is
  `2026-08-25.json`; the iOS-side fetch itself continues daily. The CI
  `--check` cannot see the iOS data.

## Not built yet

- **A recurring, site-attributed install count.** Nothing above produces one
  automatically.
- **Website visit-to-install rate.** `website_install_cvr` in
  `lib/company-acquisition.mjs` is `null` (`not_measurable`) by design: GA4
  sessions, Apple first downloads and AppsFlyer installs share no common
  cohort. Do not divide one source's installs by another's sessions.
- **Paid conversion in this loop.** It is the North Star metric, but the weekly
  report still stops at search clicks plus hand-transcribed tables (CPP and
  AI-referred sessions).
- **Activation correlation.** Which in-app event predicts payment is an open
  question; answering it needs product analytics this repo does not have.

## Next initiative: Japanese editorial links (2026-09-18)

The [100-candidate implementation plan](../docs/seo/ja-editorial-links-plan-2026-09-18.md)
and [machine-readable backlog](plans/ja-editorial-links-2026-09-18.json) preserve
prior-outreach exclusions, incomplete-history warnings and the first eight
verification candidates. This is **planned, not activated**: no email, paid
commitment, scheduler change, new public page or running experiment is authorized
by registering the plan. Recheck current authority, stop conditions, claims and
the full contact history before selecting one next action.

Track the next verification action in [issue #1454](https://github.com/simplememofast/simplememo/issues/1454).
