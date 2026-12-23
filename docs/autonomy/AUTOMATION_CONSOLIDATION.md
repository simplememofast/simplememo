# Automation consolidation decisions

These decisions reuse the discovered systems. The complete machine/account inventory, historical records, source timestamps and gaps are private in `~/.config/simplememo/company-os/automation-registry.json`. A definition, a scheduled invocation and a verified business output are distinct evidence levels.

| Purpose | Canonical path and output mapping | Overlap decision / migration evidence |
|---|---|---|
| Daily autonomous business action | Native `obsidian` → existing selection, claim, stop, value contract, Autopilot ledger and CI → Company execution receipt | Keep the existing daily owner. GitHub dispatch is a fallback entry, not a second daily agent. Paused Codex backups and legacy Claude routines retain their current state. |
| Routine health | Local Routine Observer retired on 2026-10-20 (owner decision; `docs/routine-observer.md`) → routine ledger records a retired, not-observed state → Company registry/audit | No independent observation of Claude routines or Codex automations until a pinned, isolated observer exists and the `observation_retirement` marker is removed in a reviewed PR. GitHub observation remains part of the existing recovery mechanism; Company refresh is read-only and does not become a publication owner. |
| Decision reporting | GitHub Decision Monitor (schedule + post-merge workflow_run) → existing report → Company review input | Single invocation surface since 2026-10-20 (local launchd timer retired by owner decision, security audit F7; see `docs/decision-monitor-native-timer-2026-09-05.md`). Act's `--publish-report` remains the second writer of the report page; the shared publication claim is unchanged. |
| Search data | Existing GSC daily/weekly jobs and BigQuery export → existing snapshots/analyzer → Growth review | Claude Desktop search-page checking is a separate discovery surface. Do not disable it without equivalent output and current execution evidence. Reuse structured GSC snapshots; do not add a second daily query. |
| GA4 funnel | Existing encrypted, fixed-window analytics workflow → private verified report → Growth review | Resume the same dispatch UUID and validate final source SHA, dates and maturity. No new credential or competing collector. |
| AppsFlyer collection | Existing reviewed Python reader → same aggregate CSV/quality → daily owner with bounded receipts | Transfers manual date selection, invocation and validation into the existing owner. Exact retained CSV is reparsed by the original reader and compared field-for-field. The original reader remains available for rollback. |
| App Store data | Existing private iOS collectors → their versioned aggregate outputs → private Company views | Fetch the existing repository ref before consuming its output. Missing Analytics/crash dimensions remain partial. Do not query Apple again or merge proceeds with AppsFlyer cohort LTV. |
| AI visibility | Stopped on 2026-12-23 (owner decision; `docs/codex-ai-visibility.md`) → existing reports stay as history → Company AIO input reads them as unavailable after eight days | The weekly Codex probe and the daily GitHub health check of it ended together. The workflow remains for a manual check of a one-off observation that the owner asked for. Do not create a competing probe. |
| Mentions and Reddit | Existing Mention Watch / historical Reddit observations → evidence and ranked opportunities | Preserve original report destinations and intentional posting stops. Observation does not authorize public replies or messages. Current ChatGPT Tasks inventory remains an explicit access blocker. |
| Weekly / Monthly / follow-up | Hooks inside the daily native owner → existing Weekly report plus private autonomy appendix; monthly review; due experiment evaluation | No additional recurring model jobs. Preserve existing growth experiment identities, evaluation windows and rollback gates. A young experiment remains INCONCLUSIVE. |

## Selection criteria

The existing native owner provides the broadest current execution coverage: one claim, permission checks, budget gates, implementation, CI and delivery. Its reliability must still be measured from actual original scheduled turns; configuration alone does not prove that it fired. Existing GitHub and local fallbacks supply complementary observability and recovery without granting extra action authority.

Reusing the exact collectors preserves output coverage, population semantics and maintenance ownership. Original-parser parity, source hashes, date/window checks, negative tests and retained receipts supply verification. Adding adapters to the existing owner avoids an additional model subscription or recurring model invocation. Monetary savings and model cost are unknown until observed; they are not estimated as zero.

Permission risk stays within the original readers and execution gates. Transient read failures have bounded retries; authorization failures do not trigger a new credential or a broader token. Existing stops, paused tasks, approval boundaries, one-action limits and external communications rules remain authoritative.

No old job was deleted or retired by this integration. Discovered overlap was either retained as an intentional fallback, left paused, or mapped into the existing owner. Remote scheduler surfaces that could not be authenticated remain explicit inventory gaps. Retiring any future candidate requires equivalent coverage, one successful replacement execution, output parity and a saved rollback configuration.

## Rollback

The full native owner configuration was saved privately before integration. Restore its prior prompt with the native automation update tool and revert the implementation through a normal reviewed PR. Keep all original collectors, report destinations, historical ledgers and experiment records. Installed Company skills carry an ownership marker and source hash, so their files can be identified without touching unrelated skills.
