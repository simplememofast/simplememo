#!/usr/bin/env node
// CI uses base-branch policy, never policy supplied by an autonomous PR.
import fs from 'node:fs';
import {ownershipConflict,changeScope} from '../growth/lib/experiment-overlap.mjs';
import {verifySupportingGitDiff} from '../growth/lib/measurement-support.mjs';
import {isOpen,validate as validateExperiments} from '../growth/lib/ledger.mjs';
import {verifyEvaluationDecision} from '../growth/lib/company-evaluation.mjs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { contractProblems, approvedMetric, METRICS, verifyHistory, historyBookkeeping, lastmodOnlySitemaps, selectContract, predictionFeedback, retireIntent } from './value-contracts.mjs';
import { REPORT_PAGE, reportTranslationsAt } from './lib/report-publication.mjs';
import { needsTranslationCheck, runLocalTranslationCheck } from './lib/translation-check.mjs';
import { renderPublishedReport } from './decision-monitor.mjs';
import { loadContext as loadScoreContext } from './autonomy-score.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'simplememofast/simplememo';
export const protectedPaths = ['data/value-metrics.json', 'data/autonomy-score.json', 'data/eligibility-policy.json', 'data/authority-matrix.json',
  'data/value-contracts.json', 'data/decision-recovery.json', 'data/decision-review.json',
  'scripts/value-contracts.mjs', 'scripts/decision-ci.mjs', 'scripts/decision-monitor.mjs', 'scripts/decision-review.mjs', 'scripts/autonomy-score.mjs', 'scripts/autonomy-eligibility.mjs',
  'scripts/lib/decision-origin.mjs', 'scripts/lib/decision-publication-retry.mjs', 'scripts/lib/intervention-observation.mjs', 'scripts/decision-monitor-local.py',
  'scripts/lib/report-publication.mjs',
  'growth/lib/company-decision.mjs', 'growth/lib/company-proof.mjs', 'growth/lib/company-evaluation.mjs',
  'growth/lib/company-measurement.mjs', 'growth/lib/measurement-support.mjs', 'growth/lib/experiment-coexistence.mjs', 'growth/lib/experiment-overlap.mjs',
  'growth/lib/company-search.mjs', 'growth/lib/ledger.mjs',
  'scripts/autopilot-budget.mjs', 'scripts/check-credential-probe.mjs',
  'scripts/codex-recovery-permit.py',
  // The trusted publish path of the Actions route (and the identity rule it applies).
  'scripts/autopilot-publish.mjs', 'scripts/lib/autopilot-paths.mjs', 'scripts/merge-identity-check.js',
  // The owner-approval rule auto-merge.yml applies to these same branches.
  'scripts/autopilot-approval-check.mjs'];
// The only name a declaration may have: data/decision-intents/<id>.json (value-contracts' intentPath).
const DECLARATION_PATH = /^data\/decision-intents\/[a-z0-9-]+\.json$/;
export const contractExempt = p => ['data/autopilot-runs.json', 'data/autopilot-status.json', 'docs/obsidian/AUTOPILOT_LOG.md'].includes(p) || p.startsWith('data/decision-rejections/');
export function required(branch, paths, metrics) {
  if (!/^claude\/obsidian-auto-/.test(branch)) return false;
  return METRICS.some(id => approvedMetric(metrics, id)) && paths.some(p => !contractExempt(p));
}
const gitAt = cwd => (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();

/**
 * What the publish job's record step regenerates with trusted code after the model stops
 * (scripts/autopilot-publish.mjs record()) and is therefore bookkeeping on a day without a contract:
 *
 * - autopilot/index.html, only when the page in the tree CI checked out is byte for byte what
 *   decision-monitor --publish-report writes over main's page (baseRef) from the score context of
 *   that same tree: renderPublishedReport(), the function --publish-report itself calls. The tree is
 *   the CI checkout (the PR merged into main, `cwd`) because that page is the one that merges, and its
 *   ledgers are the ones autopilot-runs --check, selfheal --check and check-autopilot-page --check
 *   read. Prose comes from main's page and every generated region from the ledgers, so a value or a
 *   <script> written into a generated region is not bookkeeping. A tree other than this checkout
 *   needs its own `context`; without one, or on any error, the page is not bookkeeping (fail closed).
 *   The score is dated today (JST): a record step and a CI run on different JST dates do not match,
 *   which fails closed like check-autopilot-page --check across the same date change.
 * - its generated translations (from main's registry), only together with such a page. That is
 *   sufficient: CI's build_site_translations.py --check rebuilds every generated translation from the
 *   checked-out source page and catalogs and fails when any file's text differs from that build, and
 *   neither the catalogs (data/i18n/translations/*.json) nor any other input of that build (registry,
 *   overrides, the generator scripts) is ever bookkeeping, so a translation the model wrote fails CI.
 * - a sitemap whose change moves <lastmod> dates alone (value-contracts' lastmodOnlySitemaps).
 */
export function generatedPublication({ base, baseRef, head, files, git, cwd = ROOT, context = null }) {
  const generated = new Set(lastmodOnlySitemaps(base, head, git));
  let regenerated = false;
  if (context && files.includes(REPORT_PAGE)) {
    try {
      // Untrimmed: byte for byte, trailing newline included.
      const original = execFileSync('git', ['show', `${baseRef}:${REPORT_PAGE}`], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      regenerated = renderPublishedReport(original, context()) === fs.readFileSync(path.join(cwd, REPORT_PAGE), 'utf8');
    } catch { regenerated = false; }
  }
  if (regenerated) {
    generated.add(REPORT_PAGE);
    for (const file of reportTranslationsAt(() => git('ls-tree', base, '--', 'data/i18n/pages.json') ? git('show', `${base}:data/i18n/pages.json`) : null)) generated.add(file);
  }
  return generated;
}

export function boundRun(contract, before, after) {
  assert(Array.isArray(before) && Array.isArray(after), 'run ledgers required');
  assert(!before.some(r => r.run_id === contract.run_id), 'contract cannot reuse a historical run');
  const matching = after.filter(r => r.run_id === contract.run_id);
  assert.equal(matching.length, 1, 'contract must bind exactly one run by run_id');
  const run = matching[0];
  assert.equal(run.outcome, 'shipped', 'implementation requires a shipped run');
  assert(Number.isInteger(run.pr) && run.pr > 0, 'shipped run requires a numeric PR');
  assert.equal(run.lane, contract.input?.lane, 'run lane differs from selected candidate');
  assert.equal(run.action, contract.input?.action, 'run action differs from selected candidate');
  const previousIds = new Set(before.map(r => r.run_id));
  assert.equal(after.filter(r => r.outcome === 'shipped' && !previousIds.has(r.run_id)).length, 1,
    'one contract cannot cover multiple new shipped runs');
  return run;
}

export function verifyPullBinding(pr, run, branch, head) {
  assert.equal(pr?.number, run.pr, 'run PR number differs from the checked PR');
  assert.equal(pr?.base?.ref, 'main', 'decision PR must target main');
  assert.equal(pr?.base?.repo?.full_name, REPO, 'decision PR targets another repository');
  assert.equal(pr?.head?.repo?.full_name, REPO, 'decision PR comes from another repository');
  assert.equal(pr?.head?.ref, branch, 'run PR points to another branch');
  assert.equal(pr?.head?.sha, head, 'run PR does not contain the checked head');
}

function verifySupportRegistration(e,base,head,files,git) {
  const m=e.company_measurement;
  assert(m?.schema_version===1&&/^[a-f0-9]{64}$/.test(m.plan_sha256??'')
    &&/^[a-f0-9]{64}$/.test(m.decision_sha256??'')&&/^[a-f0-9-]{36}$/.test(m.company_run_id??''),'support requires prospective Company measurement registration');
  const intents=files.filter(p=>/^data\/decision-intents\/[a-z0-9-]+\.json$/.test(p));
  assert.equal(intents.length,1,'support requires one prospective decision declaration');
  const commits=git('rev-list','--reverse','--first-parent',base+'..'+head).split('\n').filter(Boolean);
  const registry='growth/experiments/experiments.json';
  const registration=commits.find(sha=>JSON.parse(git('show',sha+':'+registry)).experiments.some(row=>row.id===e.id));
  assert(registration,'support registration commit missing');
  assert.deepEqual(git('diff-tree','--no-commit-id','--name-only','-r',registration).split('\n'),[registry],'support registry must be committed alone before implementation');
  const declared=JSON.parse(git('show',registration+'^:'+intents[0]));
  assert(typeof declared.id==='string' && /^[a-z0-9][a-z0-9-]{2,99}$/.test(declared.id),'support declaration requires a valid selected candidate ID');
  assert(declared.candidates?.some(c=>c.id===declared.id&&c.company_decision?.schema_version===1
    &&c.company_decision.company_run_id===m.company_run_id&&c.company_decision.sha256===m.decision_sha256),'support registration differs from prior Company declaration');
  assert.equal(git('show',registration+'^:'+intents[0]),git('show',head+':'+intents[0]),'support declaration changed after registration');
  assert.deepEqual(JSON.parse(git('show',registration+':'+registry)).experiments.find(row=>row.id===e.id),e,'support registration changed after implementation');
  git('diff','--quiet',base,registration,'--',...e.change_paths);
}

/**
 * The runner cannot reach the real check before a PR exists: `--check` reads a
 * schedule event whose branch is main and returns. 2026-10-05 (PR #1993) and
 * 2026-10-06 learned about undeclared paths only after the model had finished —
 * 10-06's branch was already unshippable 6 seconds after its declaration.
 * Run the same declaration checks on the local branch, uncommitted work included,
 * and name every path. CI still owns the verdict; this only reports earlier.
 */
export function verifyLocal({ cwd = ROOT, baseRef = 'origin/main', translations = null } = {}) {
  const git = gitAt(cwd);
  const head = git('rev-parse', 'HEAD');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const base = git('merge-base', baseRef, head);
  // --no-renames: a move must show both the deleted source and the new path.
  const committed = git('diff', '--name-only', '--no-renames', base, head).split('\n').filter(Boolean);
  // Tracked edits (staged or not, deletions included) and untracked files, by name only.
  const edited = git('diff', '--name-only', '--no-renames', 'HEAD').split('\n').filter(Boolean);
  const untracked = git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean);
  const pending = [...new Set([...edited, ...untracked])];
  const touched = [...new Set([...committed, ...pending])];
  const problems = [];
  // Same scope as the CI gate: only an autonomous picker branch may not touch its gate.
  const forbidden = /^claude\/obsidian-auto-/.test(branch)
    ? touched.filter(p => protectedPaths.includes(p) || p.startsWith('.github/workflows/')) : [];
  if (forbidden.length) problems.push(`autonomous decision cannot change its gate or policy: ${forbidden.join(', ')}`);
  // The same name rule as verifyDecision, reported before the PR.
  const misnamed = touched.filter(p => p.startsWith('data/decision-intents/') && !DECLARATION_PATH.test(p));
  if (misnamed.length) problems.push(`declaration path must be data/decision-intents/<id>.json: ${misnamed.join(', ')}`);
  const intents = committed.filter(p => DECLARATION_PATH.test(p));
  // A committed declaration edited in the work tree is immutable, not "not committed yet".
  const uncommittedIntents = pending.filter(p => p.startsWith('data/decision-intents/') && !intents.includes(p));
  if (uncommittedIntents.length) problems.push(`declaration not committed and pushed first: ${uncommittedIntents.join(', ')}`);
  if (intents.length > 1) problems.push(`more than one live declaration: ${intents.join(', ')}`);
  else if (intents.length === 1) {
    const c = JSON.parse(git('show', `${head}:${intents[0]}`));
    try { verifyHistory(c, base, head, cwd); } catch (error) { problems.push(error.message); }
    if (pending.includes(intents[0])) problems.push(`intent is immutable (uncommitted edit): ${intents[0]}`);
    const allowed = historyBookkeeping(base, git, head);
    const outside = p => p !== intents[0] && !uncommittedIntents.includes(p) && !c.touches.includes(p) && !allowed.has(p);
    const editedOutside = edited.filter(outside), untrackedOutside = untracked.filter(outside);
    if (editedOutside.length) problems.push(`uncommitted changes outside the declaration: ${editedOutside.join(', ')}`);
    if (untrackedOutside.length) problems.push(`untracked files outside the declaration (fail once added): ${untrackedOutside.join(', ')}`);
  } else if (required(branch, touched, JSON.parse(git('show', `${base}:data/value-metrics.json`)))) {
    problems.push(`a prospective contract is required for: ${touched.filter(p => !contractExempt(p)).join(', ')}`);
  }
  // Prompt step 4: a day that changes more than its run ledgers commits its translations. The publish job runs the
  // same check and opens no PR without them (scripts/lib/translation-check.mjs, 2026-10-27). Only the --verify-local
  // CLI passes the check: the trusted post-model audit calls verifyLocal too, and must not run the model's scripts
  // (2026-10-27 review). The PR carries HEAD only, so the check runs on committed work (about five minutes).
  const result = { branch, base, head, problems };
  if (translations && needsTranslationCheck(touched)) {
    const uncommitted = pending.filter(p => needsTranslationCheck([p]));
    if (uncommitted.length) problems.push(`translations not checked: commit or remove the uncommitted work first (the PR carries HEAD only): ${uncommitted.join(', ')}`);
    else {
      // Preserve the synchronous audit API. Only the local CLI waits for a process pool.
      const code = translations(cwd);
      return code instanceof Promise ? code.then(value => withTranslation(result, value)) : withTranslation(result, code);
    }
  }
  return result;
}

function withTranslation(result, verdict) {
  const hint = { unregistered: 'add the new page to data/i18n/pages.json, then --write and --check',
    failed: 'the check itself failed: run python3 scripts/build_site_translations.py --check and read its error',
    unchecked: 'the check did not finish: run it again in the foreground (about five minutes)' }[verdict]
    ?? 'translate the edited pages, then --write, --check and commit (prompt step 4)';
  if (verdict) result.problems.push(`translations ${verdict} (build_site_translations.py --check): ${hint}`);
  return result;
}

export async function verifyDecision({ branch, head, baseRef, pr = null, cwd = ROOT, requireContract = false, reportContext = null }) {
  const git = gitAt(cwd);
  const base = git('merge-base', baseRef, head);
  const metrics = JSON.parse(git('show', `${baseRef}:data/value-metrics.json`));
  // --no-renames, as in verifyLocal: a move must show its deleted source too. With rename detection a
  // declaration moved out of data/decision-intents/ was invisible to the count below (audit 2026-11-10).
  const files = git('diff', '--name-only', '--no-renames', base, head).split('\n').filter(Boolean);
  if(files.includes('growth/experiments/experiments.json')) {
    const transitions=ref=>JSON.parse(git('show',ref+':growth/experiments/experiments.json')).experiments.filter(e=>e.coexistence).map(e=>({id:e.id,coexistence:e.coexistence}));
    assert.deepEqual(transitions(head),transitions(baseRef),'autonomous decision cannot add, remove or change an observation migration');
    const before=JSON.parse(git('show',baseRef+':growth/experiments/experiments.json')).experiments;
    const after=JSON.parse(git('show',head+':growth/experiments/experiments.json')).experiments;
    assert.deepEqual(validateExperiments({experiments:after}),[],'invalid head experiment ledger');
    for(const old of before)assert.deepEqual(after.find(e=>e.id===old.id)?.supporting_changes,old.supporting_changes,'autonomous decision cannot reinterpret existing support ownership');
    for(const e of after.filter(e=>(e.company_measurement||e.supporting_changes!==undefined)&&!before.some(old=>old.id===e.id))) {
      if(e.supporting_changes!==undefined)verifySupportRegistration(e,base,head,files,git);
      const scope=changeScope(e.page,e.change_paths,e.supporting_changes);
      for(const owner of after.filter(o=>o.id!==e.id&&isOpen(o)))assert(!ownershipConflict(owner,scope),'active experiment conflicts at final head: '+owner.id);
      // A failed declaration is retired before selecting its replacement. Its
      // JSON record is bookkeeping, as in required() and verifyHistory(). This
      // does not exempt treatment/support paths or changes to protected gates.
      // The report's generated translations ride with autopilot/index.html (base registry only).
      const reportTranslations=reportTranslationsAt(()=>git('ls-tree',baseRef,'--','data/i18n/pages.json')?git('show',baseRef+':data/i18n/pages.json'):null);
      // A sitemap only when its dates alone moved (the publish job regenerates them after the model).
      const sitemapDates=lastmodOnlySitemaps(base,head,git);
      const bookkeeping=p=>['growth/experiments/experiments.json','data/autopilot-runs.json','data/autopilot-status.json','autopilot/index.html','docs/obsidian/AUTOPILOT_LOG.md',...sitemapDates].includes(p)||reportTranslations.includes(p)||p.startsWith('data/decision-intents/')||/^data\/decision-rejections\/[a-z0-9-]+\.json$/.test(p);
      assert(files.every(p=>bookkeeping(p)||e.change_paths.includes(p)),'undeclared measurement change path at final head');
      verifySupportingGitDiff(e,base,head,(...a)=>execFileSync('git',a,{cwd,encoding:'utf8',maxBuffer:16*1024*1024}));
    }
  }
  const forbidden = files.filter(p => protectedPaths.includes(p) || p.startsWith('.github/workflows/'));
  if (forbidden.length) throw new Error(`autonomous decision cannot change its gate or policy: ${forbidden.join(', ')}`);
  const evaluations = files.filter(p => p.startsWith('docs/autonomy/company-evaluation-intents/'));
  if (evaluations.length) {
    assert(!requireContract, 'a typed experiment evaluation cannot replace a shipped value contract');
    // This separate business-action contract can change only its declaration
    // and one original experiment outcome. The original shipment verifier below
    // still requires its directional value contract and canonical shipped row.
    return verifyEvaluationDecision({branch,head,baseRef,pr,cwd});
  }
  // A status/LOG day still carries the record step's regenerated report and sitemaps. The report's
  // score context is this checkout's own (CI); another tree must bring its own or gets none.
  if (!requireContract) {
    const context = reportContext ?? (path.resolve(cwd) === ROOT ? () => loadScoreContext() : null);
    const generated = required(branch, files, metrics) ? generatedPublication({ base, baseRef, head, files, git, cwd, context }) : new Set();
    if (!required(branch, files.filter(p => !generated.has(p)), metrics)) return { state: 'not_required' };
  }
  // Every file under data/decision-intents/ is a declaration, whatever its name: the monitor reads them all
  // (loadIntents). Counting only well-named ones let a second contract under another name pass as 'bound'
  // beside a valid declaration (audit 2026-11-10), so a misnamed one is refused by name.
  const intents = files.filter(p => p.startsWith('data/decision-intents/'));
  const misnamed = intents.filter(p => !DECLARATION_PATH.test(p));
  if (misnamed.length) throw new Error(`declaration path must be data/decision-intents/<id>.json: ${misnamed.join(', ')}`);
  if (intents.length !== 1) throw new Error('exactly one prospective decision contract is required');
  const c = JSON.parse(git('show', `${head}:${intents[0]}`));
  const problems = contractProblems(c, metrics);
  if (problems.length) throw new Error(problems.join('; '));
  const history = verifyHistory(c, base, head, cwd);
  const atDeclaration = f => JSON.parse(git('show', `${history.declaration_sha}^:${f}`));
  // A policy-code upgrade must not rewrite an older immutable declaration.
  // This source is from its parent commit, not from the candidate's supplied JSON.
  const selectorSource = git('show', `${history.declaration_sha}^:scripts/value-contracts.mjs`);
  const feedbackRequired = /^export const SELECTION_FEEDBACK_VERSION = 1;$/m.test(selectorSource);
  const recomputed = await selectContract(c.candidates, { metrics: atDeclaration('data/value-metrics.json'),
    runs: atDeclaration('data/autopilot-runs.json').runs, costs: atDeclaration('data/autopilot-cost.json').runs,
    now: new Date(c.created_at), eligibility: {
      policy: atDeclaration('data/eligibility-policy.json'), scorePolicy: atDeclaration('data/autonomy-score.json'),
      authority: atDeclaration('data/authority-matrix.json'), routing: atDeclaration('data/model-routing.json'),
      costDoc: atDeclaration('data/autopilot-cost.json'),
    } }, atDeclaration('data/decision-review.json'), atDeclaration('data/value-contracts.json').contracts, { feedbackRequired });
  assert.deepEqual(c, recomputed, 'selection, baseline, forecast, budget and eligibility must reproduce from pre-change data');
  const added = git('diff', '--name-only', '--diff-filter=A', base, head).split('\n');
  if (c.eligibility.reversibility_class === 'R0' && added.some(p => p.endsWith('.html'))) throw new Error('a new public URL is R1, never R0');
  const addedAt = git('show', '-s', '--format=%cI', history.declaration_sha);
  if (Math.abs(Date.parse(addedAt) - Date.parse(c.created_at)) > 3600000) throw new Error('declaration timestamp differs from commit by more than an hour');
  const declarationOnly = files.every(p => p === intents[0]);
  // The first push deliberately precedes implementation and PR creation. It may
  // validate a declaration, but an open PR must also bind its actual shipped run.
  if (!pr && declarationOnly) return { state: 'declared', id: c.id, ...history };
  const run = boundRun(c, JSON.parse(git('show', `${base}:data/autopilot-runs.json`)).runs,
    JSON.parse(git('show', `${head}:data/autopilot-runs.json`)).runs);
  assert(history.changed_lines > 0 || history.binary_bytes > 0, 'selected candidate has no implemented change');
  // Pushes can validate local records, but only a PR event identifies the PR
  // being shipped. Auto-merge waits for that event on autonomous picker branches.
  if (!pr) return { state: 'awaiting_pr_validation', id: c.id, run_id: run.run_id, ...history };
  verifyPullBinding(pr, run, branch, head);
  return { state: 'bound', id: c.id, run_id: run.run_id, pr: run.pr, ...history };
}

async function selftest() {
  const m = { metrics: [{ id: 'shipping_day_rate', tier: 'A', approved_by: 'owner', approved_at: '2026-08-01',
    direction: 'up', null_model: { kind: 'trailing_median', window_days: 3 } }] };
  assert.equal(required('claude/obsidian-auto-20260905', ['index.html'], m), true);
  assert.equal(required('claude/obsidian-auto-20260905', ['data/autopilot-status.json'], m), false);
  assert.equal(required('Codex/human-directed', ['index.html'], m), false);
  assert.equal(required('claude/obsidian-auto-20260905', ['index.html'], { metrics: [] }), false);

  // Execute the actual workflow body: declaration-only push success must never
  // merge any PR. Only PR validation can merge, including during trigger migration.
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/auto-merge.yml'), 'utf8');
  const body = workflow.match(/          script: \|\n((?:            .*\n|\n)+)/)?.[1];
  assert(body, 'auto-merge workflow script required');
  const executeMerge = new (Object.getPrototypeOf(async function () {}).constructor)('context', 'github', 'core', 'require', body);
  const identityGuard = createRequire(import.meta.url)('./merge-identity-check.js');
  // Newer open PRs from the same branch. Anyone can open them into other
  // bases; they must neither hide the PR into main nor block it. GitHub never
  // lists two open PRs into main for one head, so such a listing must withhold.
  const others = (count, base, opener = 'simplememofast') =>
    Array.from({ length: count }, (_, i) => ({ number: 1000 + i, base, opener }));
  for (const [branch, event, expected, overrides = {}] of [
    ['claude/obsidian-auto-test', 'push', 0], ['claude/obsidian-auto-test', undefined, 0],
    ['claude/obsidian-auto-test', 'pull_request', 1], ['Codex/user-directed', 'push', 0],
    ['Codex/user-directed', undefined, 0], ['Codex/user-directed', 'pull_request', 1],
    ['untrusted/branch', 'pull_request', 0],
    ['Codex/user-directed', 'pull_request', 0, { draft: true }],
    ['Codex/user-directed', 'pull_request', 0, { sha: 'c'.repeat(40) }],
    // Since the listing filters by base, this one is dropped by the listing; listingIgnoresBase below
    // reaches the per-PR base check.
    ['Codex/user-directed', 'pull_request', 0, { base: 'other' }],
    ['Codex/user-directed', 'pull_request', 0, { repo: 'other/repo' }],
    // A fork's PR with the same branch name and head SHA: its validation run does not count (2026-11-10).
    ['Codex/user-directed', 'pull_request', 0, { runRepo: 'someone/simplememo' }],
    ['claude/obsidian-auto-test', 'pull_request', 0, { runRepo: null }],
    ['Codex/user-directed', 'pull_request', 0, { authorName: 'Private Person', failed: 1 }],
    ['Codex/user-directed', 'pull_request', 0, { openerName: 'SimpleMemo Developer (Private Person)', failed: 1 }],
    ['Codex/user-directed', 'pull_request', 0, { commitCount: 2, failed: 1 }],
    ['Codex/user-directed', 'pull_request', 0, { commitCount: 251, failed: 1 }],
    ['Codex/user-directed', 'pull_request', 0, { base: 'other', listingIgnoresBase: true }],
    ['Codex/user-directed', 'pull_request', 1, { others: others(31, 'other', 'outsider') }],
    ['Codex/user-directed', 'pull_request', 0, { others: others(1, 'main'), failed: 1 }],
    // 31 open PRs into main; like GitHub, the listing returns the first 30.
    ['Codex/user-directed', 'pull_request', 0, { others: others(30, 'main'), failed: 1 }],
  ]) {
    let merged = 0, failed = 0;
    const sha = 'a'.repeat(40);
    const pr = { number: 123, draft: overrides.draft ?? false,
      base: { ref: overrides.base ?? 'main' },
      head: { sha: overrides.sha ?? sha, repo: { full_name: overrides.repo ?? REPO } },
      user: { login: 'simplememofast' }, commits: overrides.commitCount ?? 1 };
    const open = [pr, ...(overrides.others ?? []).map(o =>
      ({ ...pr, number: o.number, base: { ref: o.base }, user: { login: o.opener } }))];
    await executeMerge({ repo: { owner: 'simplememofast', repo: 'simplememo' }, payload: { workflow_run: { head_branch: branch, head_sha: sha, event, head_repository: { full_name: 'runRepo' in overrides ? overrides.runRepo : REPO } } } },
      { rest: { pulls: {
        // Like GitHub: every fixture PR has this head; filter by base when given,
        // newest first, one page (30 by default). listingIgnoresBase returns a PR
        // into another base anyway, so the per-PR base check still runs.
        list: async args => {
          // The lookup itself: this repository owner's branch, open PRs only.
          assert.equal(args.head, `simplememofast:${branch}`, 'auto-merge must list by owner:branch');
          assert.equal(args.state, 'open', 'auto-merge must list open PRs only');
          return { data: open
          .filter(p => !args.base || overrides.listingIgnoresBase || p.base.ref === args.base)
          .sort((a, b) => b.number - a.number).slice(0, args.per_page ?? 30) };
        },
        get: async ({ pull_number }) => ({ data: open.find(p => p.number === pull_number) }),
        listCommits: async () => ({}),
        merge: async args => { assert.equal(args.sha, sha); merged++; return { data: { sha: 'b'.repeat(40) } }; },
      }, users: { getByUsername: async () => ({ data: { login: 'simplememofast',
        name: overrides.openerName ?? 'SimpleMemo Developer', email: 'simplememo.com@gmail.com' } }) } },
      paginate: async () => [{ sha, commit: {
        author: { name: overrides.authorName ?? 'SimpleMemo Developer', email: 'simplememo.com@gmail.com' },
        committer: { name: 'GitHub', email: 'noreply@github.com' }, message: 'Safe fixture',
      } }],
      }, { info() {}, notice() {}, setOutput() {}, setFailed() { failed++; } },
      source => { assert(source.endsWith('/scripts/merge-identity-check.js')); return identityGuard; });
    assert.equal(merged, expected, `auto-merge must respect declaration/PR boundary: ${branch} ${event}`);
    // Every fixture pins whether the run fails: refused identities and an unexpected listing into main fail
    // closed; the rest neither merge with a red run nor fail without a reason.
    assert.equal(failed, overrides.failed ?? 0, `auto-merge must fail exactly when expected: ${branch} ${event} ${JSON.stringify(overrides).slice(0, 80)}`);
  }

  // Use real declaration/implementation commits and the production verifier.
  // All records below are disposable fixtures; no remote writes or scoring.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-ci-test-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_DATE: '2026-09-04T00:00:00Z', GIT_COMMITTER_DATE: '2026-09-04T00:00:00Z' } }).trim();
  const save = (file, value) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 2) + '\n'); };
  const read = file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  try {
    g('init'); g('config', 'user.name', 'Test'); g('config', 'user.email', 'test@example.invalid');
    const before = [1, 2, 3].map(i => ({ run_id: `old-${i}`, date_jst: `2026-09-0${i}`, outcome: 'no_run' }));
    for (const file of ['eligibility-policy.json', 'autonomy-score.json', 'authority-matrix.json', 'model-routing.json', 'autopilot-cost.json']) {
      save(`data/${file}`, JSON.parse(fs.readFileSync(path.join(ROOT, 'data', file), 'utf8')));
    }
    save('data/value-metrics.json', m); save('data/autopilot-runs.json', { runs: before });
    save('data/decision-review.json', { selections: [] }); save('data/value-contracts.json', { contracts: [] });
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'scripts/lib'));
    fs.copyFileSync(path.join(ROOT, 'scripts/lib/intervention-observation.mjs'), path.join(dir, 'scripts/lib/intervention-observation.mjs'));
    fs.writeFileSync(path.join(dir, 'scripts/value-contracts.mjs'), 'export const SELECTION_FEEDBACK_VERSION = 1;\n');
    fs.writeFileSync(path.join(dir, 'index.html'), 'before\n'); g('add', '.'); g('commit', '-m', 'fixture base');
    const baseRef = g('rev-parse', 'HEAD');
    const candidate = { id: 'binding-test', run_id: 'test-run', metric: 'shipping_day_rate', touches: ['index.html'],
      lane: 'A', action: 'refresh', evidence_date: '2026-09-03', predicted_usd: 0, predicted_delta: .1, p: .8,
      calibration: { snapshot_sha256: predictionFeedback([], { before: new Date('2026-09-04T00:00:00Z') }).snapshot_sha256,
        reason: 'No prior settlements; current evidence supports a tentative forecast rather than demonstrated calibration.' },
      horizon_days: 1, max_changed_lines: 100, rank: 1, counterfactual: { id: 'alternative', reason: 'Compare two bounded improvements' } };
    const choices = [candidate, { ...candidate, id: 'alternative', rank: .9,
      counterfactual: { id: candidate.id, reason: 'Compare two bounded improvements' } }];
    const c = await selectContract(choices, { metrics: m, runs: before, costs: read('data/autopilot-cost.json').runs,
      now: new Date('2026-09-04T00:00:00Z'), eligibility: {
        policy: read('data/eligibility-policy.json'), scorePolicy: read('data/autonomy-score.json'),
        authority: read('data/authority-matrix.json'), routing: read('data/model-routing.json'), costDoc: read('data/autopilot-cost.json'),
      } }, { selections: [] }, []);
    save(`data/decision-intents/${c.id}.json`, c); g('add', '.'); g('commit', '-m', 'declare fixture');
    const declared = g('rev-parse', 'HEAD');
    const branch = 'claude/obsidian-auto-test';
    const options = { cwd: dir, branch, baseRef, head: declared };
    assert.equal((await verifyDecision(options)).state, 'declared');
    await assert.rejects(verifyDecision({ ...options, pr: {} }), /bind exactly one run/);
    fs.writeFileSync(path.join(dir, 'index.html'), 'after\n'); g('add', '.'); g('commit', '-m', 'implement fixture');
    const implemented = g('rev-parse', 'HEAD');
    await assert.rejects(verifyDecision({ ...options, head: implemented }), /bind exactly one run/);
    const run = { run_id: c.run_id, outcome: 'shipped', lane: 'A', action: 'refresh', pr: 123 };
    save('data/autopilot-runs.json', { runs: [...before, run] }); g('add', '.'); g('commit', '-m', 'record fixture run');
    const head = g('rev-parse', 'HEAD');
    const pr = { number: 123, base: { ref: 'main', repo: { full_name: REPO } }, head: { ref: branch, sha: head, repo: { full_name: REPO } } };
    assert.equal((await verifyDecision({ ...options, head, pr })).state, 'bound');
    assert.equal((await verifyDecision({ ...options, head })).state, 'awaiting_pr_validation');
    // Local pre-PR check on the same branch: clean, then the 2026-10-06 shape, then stray work. The translation
    // check (five minutes on the real site) is left out here and checked with a stub below.
    const translationCalls = [];
    // local() runs no check (as the audit calls it); local(code) passes a stubbed check that answers code.
    const local = code => verifyLocal({ cwd: dir, baseRef, ...(code === undefined ? {}
      : { translations: at => { translationCalls.push(at); return code; } }) });
    assert.deepEqual(local().problems, [], 'a declared, in-scope branch has no local problems');
    save('data/autopilot-actions.json', { actions: [] }); g('add', '.'); g('commit', '-m', 'health intake after declaration');
    assert.match(local().problems.join(' | '), /undeclared path: data\/autopilot-actions\.json/);
    g('reset', '-q', '--hard', head);
    fs.writeFileSync(path.join(dir, 'stray.txt'), 'not declared\n');
    fs.writeFileSync(path.join(dir, 'index.html'), 'uncommitted but declared\n');
    assert.deepEqual(local().problems, ['untracked files outside the declaration (fail once added): stray.txt'],
      'untracked work is checked against touches and bookkeeping, and named as untracked');
    fs.rmSync(path.join(dir, 'stray.txt')); g('checkout', '-q', '--', 'index.html');
    // A committed declaration edited in place is immutable, not "not committed yet".
    const live = `data/decision-intents/${c.id}.json`;
    save(live, { ...c, touches: [...c.touches, 'extra.html'] });
    assert.deepEqual(local().problems, [`intent is immutable (uncommitted edit): ${live}`]);
    g('checkout', '-q', '--', live);
    // A staged move shows its undeclared source, not only the declared destination.
    g('mv', 'index.html', 'moved.html');
    assert.match(local().problems.join(' | '), /outside the declaration: index\.html|outside the declaration: moved\.html/);
    g('mv', 'moved.html', 'index.html');
    g('checkout', '-q', '-b', 'claude/obsidian-auto-20260904');
    fs.writeFileSync(path.join(dir, 'scripts/value-contracts.mjs'), '// edited gate\n');
    assert.match(local().problems.join(' | '), /cannot change its gate or policy: scripts\/value-contracts\.mjs/,
      'an autonomous branch is told before the PR that it cannot edit its gate');
    g('checkout', '-q', '--', 'scripts/value-contracts.mjs'); g('checkout', '-q', '-');
    // The trusted post-model audit calls verifyLocal without the check: it never runs the model's scripts.
    assert(!verifyLocal({ cwd: dir, baseRef }).problems.some(p => p.startsWith('translations')), 'verifyLocal runs no check by default');
    // Uncommitted work is not checked (the PR carries HEAD only): the session is told to commit first.
    fs.writeFileSync(path.join(dir, 'index.html'), 'uncommitted\n');
    translationCalls.length = 0;
    assert(local('incomplete').problems.some(p => p === 'translations not checked: commit or remove the uncommitted work first (the PR carries HEAD only): index.html'),
      'uncommitted page work is named');
    assert.equal(translationCalls.length, 0, 'and not checked');
    g('checkout', '-q', '--', 'index.html');
    // A day beyond the run ledgers without its translations is named before the PR (2026-10-27); a day that only
    // declares (bookkeeping) runs nothing.
    assert.deepEqual(local('incomplete').problems.filter(p => p.startsWith('translations ')).map(p => p.split(' ')[1]), ['incomplete'],
      'a page edit with incomplete translations is a local problem');
    assert(translationCalls.every(at => at === dir) && translationCalls.length > 0, 'the check runs in the work tree');
    assert.deepEqual(await local(Promise.resolve(null)), local(null), 'a completed pool uses the same success verdict');
    assert.deepEqual(await local(Promise.resolve('unchecked')), local('unchecked'), 'interruption cannot pass the CLI');
    assert.deepEqual(await local(Promise.resolve('stale')), local('stale'), 'a failed pool reports the same problem');
    g('checkout', '-q', '--detach', declared);
    translationCalls.length = 0;
    assert.deepEqual(local('incomplete').problems, [], 'only a declaration changed: the check does not run');
    assert.equal(translationCalls.length, 0, 'the five-minute check is skipped on a bookkeeping-only day');
    g('checkout', '-q', '-');
    for (const change of [{ number: 124 }, { head: { ...pr.head, sha: implemented } }, { head: { ...pr.head, ref: 'other' } },
      { head: { ...pr.head, repo: { full_name: 'other/repo' } } }, { base: { ...pr.base, ref: 'other' } }]) {
      await assert.rejects(verifyDecision({ ...options, head, pr: { ...pr, ...change } }));
    }
    for (const change of [{ run_id: 'wrong-run' }, { outcome: 'failed' }, { pr: null }, { lane: 'F' }, { action: 'new' }]) {
      assert.throws(() => boundRun(c, before, [...before, { ...run, ...change }]));
    }
    assert.throws(() => boundRun(c, [...before, run], [...before, run]), /historical run/);
    assert.throws(() => boundRun(c, before, [...before, run, run]), /exactly one run/);
    assert.throws(() => boundRun(c, before, [...before, run, { ...run, run_id: 'uncovered' }]), /multiple new shipped/);
    // Audit 2026-11-10: a second contract under another name, added with the declaration, was not counted
    // ('bound'), while auto-merge took it as a ledger file and the monitor read it as a contract.
    g('checkout', '-q', '--detach', baseRef);
    save(`data/decision-intents/${c.id}.json`, c);
    save('data/decision-intents/Zz_extra.json', { ...c, id: 'zz-extra' });
    g('add', '.'); g('commit', '-q', '-m', 'declare fixture beside a misnamed second contract');
    fs.writeFileSync(path.join(dir, 'index.html'), 'after\n');
    save('data/autopilot-runs.json', { runs: [...before, run] }); g('add', '.'); g('commit', '-q', '-m', 'implement and record fixture run');
    const smuggled = g('rev-parse', 'HEAD');
    const misnamedError = 'declaration path must be data/decision-intents/<id>.json: data/decision-intents/Zz_extra.json';
    await assert.rejects(verifyDecision({ ...options, head: smuggled, pr: { ...pr, head: { ...pr.head, sha: smuggled } } }),
      error => error.message === misnamedError, 'a misnamed file under data/decision-intents/ is refused, not ignored');
    assert.deepEqual(local().problems, [misnamedError], 'and named before the PR');
    g('checkout', '-q', '-');
    // A declaration already on main, moved out of data/decision-intents/ beside a valid declaration: with rename
    // detection the diff listed only the destination, so the count saw one declaration and said 'bound' (audit
    // 2026-11-10). A move is the delete it contains: both are refused alike.
    const home = g('symbolic-ref', '--short', 'HEAD');
    g('checkout', '-q', '--detach', baseRef);
    save('data/decision-intents/old-shipped-contract.json', { ...c, id: 'old-shipped-contract' });
    g('add', '.'); g('commit', '-q', '-m', 'fixture base with a shipped declaration');
    const shippedBase = g('rev-parse', 'HEAD');
    for (const leave of [['mv', 'data/decision-intents/old-shipped-contract.json', 'data/decision-rejections/old-shipped-contract.json'],
      ['rm', '-q', 'data/decision-intents/old-shipped-contract.json']]) {
      g('checkout', '-q', '--detach', shippedBase);
      fs.mkdirSync(path.join(dir, 'data/decision-rejections'), { recursive: true });
      g(...leave);
      save(`data/decision-intents/${c.id}.json`, c); g('add', '.'); g('commit', '-q', '-m', `${leave[0]} the shipped declaration and declare`);
      fs.writeFileSync(path.join(dir, 'index.html'), 'after\n');
      save('data/autopilot-runs.json', { runs: [...before, run] }); g('add', '.'); g('commit', '-q', '-m', 'implement and record fixture run');
      const left = g('rev-parse', 'HEAD');
      await assert.rejects(verifyDecision({ ...options, baseRef: shippedBase, head: left, pr: { ...pr, head: { ...pr.head, sha: left } } }),
        /exactly one prospective decision contract is required/, `a declaration on main that leaves by ${leave[0]} is counted`);
    }
    g('checkout', '-q', home);
    fs.writeFileSync(path.join(dir, 'index.html'), 'before\n'); g('add', '.'); g('commit', '-m', 'remove fixture implementation');
    const emptyHead = g('rev-parse', 'HEAD');
    await assert.rejects(verifyDecision({ ...options, head: emptyHead, pr: { ...pr, head: { ...pr.head, sha: emptyHead } } }), /no implemented change/);
    // The verifier must reject hand-authored declarations that bypass the CLI,
    // and cannot use a field in that declaration to opt out of the new rule.
    for (const kind of ['missing-reference', 'stale-reference', 'missing-selection-receipt']) {
      g('checkout', '--detach', baseRef);
      const bad = structuredClone(c);
      if (kind === 'missing-reference') for (const x of bad.candidates) delete x.calibration;
      if (kind === 'stale-reference') for (const x of bad.candidates) x.calibration.snapshot_sha256 = '0'.repeat(64);
      if (kind === 'missing-selection-receipt') delete bad.selection.calibration;
      save(`data/decision-intents/${c.id}.json`, bad); g('add', '.'); g('commit', '-m', kind);
      await assert.rejects(verifyDecision({ ...options, head: g('rev-parse', 'HEAD') }), /calibration|must reproduce/, kind);
    }
    // The deployed pre-upgrade contract format remains verifiable against its
    // own parent. This is version compatibility, not a candidate-controlled flag.
    g('checkout', '--detach', baseRef);
    fs.writeFileSync(path.join(dir, 'scripts/value-contracts.mjs'), '// legacy selector\n');
    g('add', '.'); g('commit', '-m', 'legacy fixture base');
    const legacyBase = g('rev-parse', 'HEAD');
    const legacy = structuredClone(c);
    delete legacy.selection.calibration;
    for (const x of legacy.candidates) delete x.calibration;
    save(`data/decision-intents/${c.id}.json`, legacy); g('add', '.'); g('commit', '-m', 'legacy declaration');
    assert.equal((await verifyDecision({ ...options, baseRef: legacyBase, head: g('rev-parse', 'HEAD') })).state, 'declared');
    for (const gate of ['scripts/lib/decision-publication-retry.mjs', 'scripts/lib/intervention-observation.mjs', 'growth/lib/company-evaluation.mjs']) {
      g('checkout', '--detach', baseRef);
      fs.mkdirSync(path.dirname(path.join(dir, gate)), { recursive: true });
      fs.writeFileSync(path.join(dir, gate), '// candidate attempts to replace a gate or its classifier\n');
      g('add', '.'); g('commit', '-m', 'attempt to change protected dependency');
      await assert.rejects(verifyDecision({ ...options, head: g('rev-parse', 'HEAD') }),
        error => error.message === `autonomous decision cannot change its gate or policy: ${gate}`);
    }
    // A day without a contract (no_artifact/failed): the publish job appends the row, recounts the
    // status JSON and regenerates the report, its translations and the sitemaps. The report is
    // bookkeeping only when it is byte for byte renderPublishedReport() of main's page with the
    // checked tree's ledgers. Real page, real render function; the fixture's run ledger.
    g('checkout', '--detach', baseRef);
    const reportPage = fs.readFileSync(path.join(ROOT, REPORT_PAGE), 'utf8');
    const reportContext = () => ({ ...loadScoreContext(), runsDoc: read('data/autopilot-runs.json') });
    const translation = 'ar/autopilot/index.html';
    const sitemap = (lastmod, extra = '') => `<urlset>\n  <url>\n    <loc>https://simplememofast.com/autopilot/</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>${extra}\n</urlset>\n`;
    const classified = before.map(r => ({ ...r, failure_stage: 'absent' }));
    save('data/i18n/pages.json', { version: 1, pages: [{ source: REPORT_PAGE, sourceLocale: 'ja',
      existing: { ja: REPORT_PAGE, en: 'en/autopilot/index.html' }, pages: { ja: REPORT_PAGE, en: 'en/autopilot/index.html', ar: translation } }] });
    save('data/autopilot-runs.json', { runs: classified });
    fs.mkdirSync(path.join(dir, 'autopilot'), { recursive: true }); fs.mkdirSync(path.join(dir, 'ar/autopilot'), { recursive: true });
    fs.writeFileSync(path.join(dir, REPORT_PAGE), reportPage);
    fs.writeFileSync(path.join(dir, translation), 'generated translation of the report\n');
    fs.writeFileSync(path.join(dir, 'sitemap-ja.xml'), sitemap('2026-09-03'));
    save('data/autopilot-status.json', { date_jst: '2026-09-03' }); g('add', '.'); g('commit', '-m', 'report fixture base');
    const reportBase = g('rev-parse', 'HEAD');
    // edit(rendered) -> the page committed (null: main's page untouched).
    const noContract = ({ edit = page => page, translated = 'regenerated translation\n', map = sitemap('2026-09-04') } = {}) => {
      g('checkout', '-q', '--detach', reportBase);
      save('data/autopilot-status.json', { date_jst: '2026-09-04' });
      save('data/autopilot-runs.json', { runs: [...classified, { run_id: 'no-ship', date_jst: '2026-09-04', outcome: 'no_artifact', failure_stage: 'execution', pr: 124 }] });
      const page = edit(renderPublishedReport(reportPage, reportContext()));
      if (page !== null) fs.writeFileSync(path.join(dir, REPORT_PAGE), page);
      if (translated !== null) fs.writeFileSync(path.join(dir, translation), translated);
      fs.writeFileSync(path.join(dir, 'sitemap-ja.xml'), map);
      g('add', '.'); g('commit', '-m', 'record a day without a contract');
      return verifyDecision({ ...options, baseRef: reportBase, head: g('rev-parse', 'HEAD'), pr: { number: 124 }, reportContext });
    };
    const refused = /exactly one prospective decision contract is required/;
    assert.equal((await noContract()).state, 'not_required',
      '(e) the page as the shared render function writes it, its translation and sitemap dates are bookkeeping');
    const regenerated = g('rev-parse', 'HEAD');
    for (const [why, edit] of [
      ['(a) a note cell', page => page.replace(/(<tr data-score="vdc">.*?<td class="num">\d+<\/td><td>)[^<]*/, '$1期間内の出荷60件のうち60件。')],
      ['(b) a decision date', page => page.replaceAll(/(<span data-decision-date>)[^<]*/g, '$12030-01-01')],
      ['(c) the run-streaks region', page => page.replace(/<!-- run-streaks:start -->[\s\S]*?<!-- run-streaks:end -->/,
        '<!-- run-streaks:start --><script>document.title = "x"</script><!-- run-streaks:end -->')],
      ['prose outside the generated regions', page => page.replace('</h1>', '（改）</h1>')],
      ['the points scale', page => page.replace(/(<tr data-score="vdc">.*?<td class="num">)30(<\/td>)/, '$110$2')],
    ]) {
      assert.notEqual(edit(reportPage), reportPage, `fixture edit applies: ${why}`);
      await assert.rejects(noContract({ edit }), refused, `${why} written by hand is not bookkeeping`);
    }
    // (d) A translation changes only with its page: edited while the page stays byte-identical to main's,
    // it is not bookkeeping. (Edited beside a regenerated page, build_site_translations.py --check refuses
    // it: scripts/autopilot-publish.test.mjs, end to end no_artifact.)
    await assert.rejects(noContract({ edit: () => null }), refused,
      '(d) a report translation edited while the page is byte-identical to main is not bookkeeping');
    await assert.rejects(noContract({ map: sitemap('2026-09-04', '\n  <url>\n    <loc>https://simplememofast.com/new/</loc>\n    <lastmod>2026-09-04</lastmod>\n  </url>') }),
      refused, 'a sitemap URL change is not a date-only regeneration');
    // Without the checked tree's own score context, or with another day's, the page is not bookkeeping (fail closed).
    g('checkout', '-q', '--detach', regenerated);
    await assert.rejects(verifyDecision({ ...options, baseRef: reportBase, head: regenerated, pr: { number: 124 } }), refused);
    await assert.rejects(verifyDecision({ ...options, baseRef: reportBase, head: regenerated, pr: { number: 124 },
      reportContext: () => ({ ...reportContext(), today: '2030-01-01' }) }), refused);
    // Real retirement -> replacement declaration -> measurement -> treatment.
    // The retired JSON must not invalidate the new measurement's final scope.
    g('checkout', '--detach', baseRef);
    const registry = 'growth/experiments/experiments.json';
    save(registry, { experiments: [] }); g('add', '.'); g('commit', '-m', 'measurement fixture base');
    const measurementBase = g('rev-parse', 'HEAD');
    save(`data/decision-intents/${c.id}.json`, c); g('add', '.'); g('commit', '-m', 'abandoned fixture declaration');
    save(`data/decision-rejections/${c.id}.json`, retireIntent(c, {
      reason: 'Declaring fixture failed before treatment; select a prospective replacement.',
      now: new Date('2026-09-04T00:00:00Z'),
    }));
    fs.rmSync(path.join(dir, `data/decision-intents/${c.id}.json`));
    g('add', '-A'); g('commit', '-m', 'retire fixture before replacement');
    const measurementChoices = choices.map((x, i) => ({ ...x,
      id: i ? 'measurement-alternative' : 'measurement-contract', run_id: 'measurement-run',
      touches: ['index.html', registry],
      counterfactual: { id: i ? 'measurement-contract' : 'measurement-alternative', reason: 'Compare two prospective fixture improvements' },
    }));
    const replacement = await selectContract(measurementChoices, { metrics: m, runs: before,
      costs: read('data/autopilot-cost.json').runs, now: new Date('2026-09-04T00:00:00Z'), eligibility: {
        policy: read('data/eligibility-policy.json'), scorePolicy: read('data/autonomy-score.json'),
        authority: read('data/authority-matrix.json'), routing: read('data/model-routing.json'), costDoc: read('data/autopilot-cost.json'),
      } }, { selections: [] }, []);
    save(`data/decision-intents/${replacement.id}.json`, replacement);
    g('add', '.'); g('commit', '-m', 'declare measurement fixture');
    const experiment = { id: 'fixture-measurement', page: '/fixture', type: 'title', status: 'running',
      started_at: '2026-09-04', evaluation_at: '2026-10-04', change_paths: ['index.html'],
      target_metric: 'ctr', baseline: { clicks: 2, impressions: 200, ctr: .01, position: 8 },
      control: { kind: 'pre_post', note: 'Compare the same fixture page and fixed source before and after.',
        confounders: ['Provider changes and other website treatments cannot establish causality.'] },
      min_sample: { metric: 'impressions', threshold: 150, rationale: 'Retain the fixed minimum cohort for this synthetic regression.' },
      stop_conditions: ['Stop if the registered page scope changes.'],
      company_measurement: { schema_version: 1, company_run_id: '00000000-0000-0000-0000-000000000001' } };
    save(registry, { experiments: [experiment] }); g('add', '.'); g('commit', '-m', 'register measurement fixture');
    fs.writeFileSync(path.join(dir, 'index.html'), 'measured treatment\n');
    save('data/autopilot-runs.json', { runs: [...before, { ...run, run_id: replacement.run_id }] });
    g('add', '.'); g('commit', '-m', 'implement and record measurement fixture');
    const measurementHead = g('rev-parse', 'HEAD');
    const measurementOptions = { ...options, baseRef: measurementBase, head: measurementHead,
      pr: { ...pr, head: { ...pr.head, sha: measurementHead } } };
    assert.equal((await verifyDecision(measurementOptions)).state, 'bound');
    for (const extra of ['other.html', 'assets/shared.js', 'data/decision-rejections/hidden.html',
      'data/decision-rejections/nested/hidden.json', 'scripts/decision-ci.mjs']) {
      g('checkout', '--detach', measurementHead);
      save(extra, { undeclared: true }); g('add', '.'); g('commit', '-m', 'undeclared measurement change');
      await assert.rejects(verifyDecision({ ...measurementOptions, head: g('rev-parse', 'HEAD') }),
        /undeclared measurement change path at final head/, extra);
    }
    g('checkout', '--detach', measurementHead);
    save('data/decision-rejections/late-retirement.json', { stage: 'execution', reason: 'Too late for undeclared history metadata.' });
    g('add', '.'); g('commit', '-m', 'undeclared retirement after replacement declaration');
    await assert.rejects(verifyDecision({ ...measurementOptions, head: g('rev-parse', 'HEAD') }),
      /undeclared path: data\/decision-rejections\/late-retirement.json/);
    g('checkout', '--detach', measurementHead);
    save(registry, { experiments: [experiment, { ...experiment, id: 'other-owner', company_measurement: undefined }] });
    g('add', '.'); g('commit', '-m', 'conflicting measurement owner');
    await assert.rejects(verifyDecision({ ...measurementOptions, head: g('rev-parse', 'HEAD') }),
      /active experiment conflicts at final head/);
  } finally { fs.rmSync(dir, { recursive: true }); }
  console.log('decision-ci: real Git declaration, retirement/measurement scope, run binding and PR-only autonomous merge checks passed');
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  if (process.argv.includes('--verify-local')) {
    const at = process.argv.indexOf('--base');
    const result = await verifyLocal({ ...(at > 0 ? { baseRef: process.argv[at + 1] } : {}), translations: runLocalTranslationCheck });
    console.log(JSON.stringify(result, null, 2));
    if (result.problems.length) {
      console.error('decision-ci --verify-local: the PR would fail decision-ci. Before opening it (Runbook §2-1 step 6-1):\n'
        + '  - uncommitted edits outside the declaration: git checkout -- <path>. Untracked files: delete them, do not add them.\n'
        + '  - committed paths outside the declaration: git revert <commit> (no force push).\n'
        + '  - the path is truly needed: the declaration is immutable and only the LAST one counts. First git revert every\n'
        + '    implementation commit after it (net zero), then --retire, push a new declaration with the path in touches,\n'
        + '    then re-implement (git cherry-pick). Re-declaring on top of the old commits fails "implementation preceded declaration".\n'
        + '  - data/autopilot-actions.json: do not commit the health-intake rows; Autopilot Act ingests them. Only a day that\n'
        + '    files an owner request (Runbook §7-1) declares this path in touches.\n'
        + '  - translations: follow docs/site-localization.md (--extract, translate, import into the catalogs), then\n'
        + '    build_site_translations.py --write and --check, and commit. Without them the publish job opens no PR.\n'
        + '    "translations unregistered": add the new page to data/i18n/pages.json first.\n'
        + '  - nothing can ship today: retire the declaration and open the status/LOG-only PR (no run ledger, no report page).');
      process.exitCode = 1;
    }
    return;
  }
  if (!process.env.GITHUB_EVENT_PATH) { console.log('decision-ci: local schema tests only; PR history is enforced by CI'); return; }
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  const branch = pr?.head.ref ?? process.env.GITHUB_REF_NAME;
  const head = pr?.head.sha ?? process.env.GITHUB_SHA;
  const baseRef = pr?.base.sha ?? 'origin/main';
  const git = gitAt(ROOT);
  if (!/^claude\/obsidian-auto-/.test(branch ?? '')) {
    const typedPr = pr && git('diff', '--name-only', git('merge-base', baseRef, head), head)
      .split('\n').some(p => p.startsWith('docs/autonomy/company-evaluation-intents/'));
    if (!typedPr) { console.log('decision-ci: not an autonomous picker branch or typed evaluation PR'); return; }
  }
  git('fetch', 'origin', 'main');
  const result = await verifyDecision({ branch, head, baseRef, pr });
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
