#!/usr/bin/env node
// Trusted-main monitor. It never executes code or shell snippets stored in a contract.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadIntents, contractProblems, verifyHistory, settle, staticPath, verifiedSettlement, METRICS, approvedMetric } from './value-contracts.mjs';
import { review, advance, recordSelection } from './decision-review.mjs';
import { activeStreaks, shippingStreaks } from './autopilot-runs.mjs';
import { ep as scoreEp, ra as scoreRa, score as autonomyScore, loadContext as loadScoreContext } from './autonomy-score.mjs';
import { automatedDecisionOrigin, runtimeDecisionOrigin, verifyLaunchd, NATIVE_LABEL, NATIVE_SCRIPT } from './lib/decision-origin.mjs';
import { publicationRetryPlan, retryPendingPublication, stalledPublication } from './lib/decision-publication-retry.mjs';
import { reportTranslationFiles } from './lib/report-publication.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'simplememofast/simplememo';
// The account that opens this monitor's PRs, publications and reverts alike:
// decision-monitor.yml runs --apply only with GH_PAT (never GITHUB_TOKEN, so
// never github-actions[bot]), and auto-merge.yml, the only automated merge,
// merges only PRs this account opened. A PR from any other opener could never
// complete a publication or a rollback.
const MONITOR_OPENER = 'simplememofast';
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read = f => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const save = (f, x) => fs.writeFileSync(path.join(ROOT, f), JSON.stringify(x, null, 2) + '\n');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
// PR lists carry bodies that anyone opening a PR writes, so their size is not
// ours to bound either: 100 bodies of 65,536 characters, each escaped to six
// bytes, are about 40 MiB. Above the buffer gh's output throws (ENOBUFS) and the
// run exits before settlement, recovery and the report (re-audit 2026-10-30).
const gh = (...args) => JSON.parse(execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 }));
const api = route => gh('api', `repos/${REPO}/${route}`);
const shaOK = s => /^[a-f0-9]{40}$/.test(s ?? '');
const stop = () => { const s = read('data/emergency-stop.json'); return s.stopped || s.agents?.act?.stopped; };
const ledgerFiles = ['data/value-contracts.json', 'data/decision-recovery.json', 'data/decision-review.json', 'autopilot/index.html'];
// /autopilot/ has generated translations since 2026-10-08 (#2031). A report page
// published without them fails the CI translation check, which held this
// monitor's publication (and every Act PR) from 2026-10-09. They are accepted
// only beside the Japanese report; the CI check proves they are the generator's
// exact output, so their content is not trusted here.
export const reportTranslations = ['ar', 'es', 'id', 'ko', 'pt-BR', 'tr', 'zh-Hant', 'zh']
  .map(locale => `${locale}/autopilot/index.html`);
const reportSitemaps = {
  // Both pages derive their publication date from the same operational ledgers.
  'sitemap-ja.xml': ['https://simplememofast.com/', 'https://simplememofast.com/autopilot/'],
  'sitemap-locales.xml': reportTranslations.map(file => `https://simplememofast.com/${file.replace(/index\.html$/, '')}`),
  'sitemap.xml': ['https://simplememofast.com/sitemap-ja.xml', 'https://simplememofast.com/sitemap-locales.xml'],
};

// Accept only generated lastmod replacements for these exact URLs. A generator
// can change both entries at midnight; all other sitemap edits remain rejected.
export function reportSitemapChange(file) {
  const urls = reportSitemaps[file.filename];
  if (!Object.hasOwn(reportSitemaps, file.filename) || file.status !== 'modified'
    || !Number.isInteger(file.additions) || file.additions < 1 || file.additions > urls.length
    || file.deletions !== file.additions || file.changes !== 2 * file.additions
    || typeof file.patch !== 'string') return false;
  const lines = file.patch.split('\n');
  const changed = lines.filter(line => /^[+-]/.test(line));
  if (changed.length !== file.changes) return false;
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!/^[+-]/.test(lines[i])) continue;
    const before = lines[i].match(/^-\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>$/);
    const after = lines[i + 1]?.match(/^\+\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>$/);
    const url = lines[i - 1]?.match(/^ \s*<loc>([^<]+)<\/loc>$/)?.[1];
    if (!before || !after || !urls.includes(url) || seen.has(url)) return false;
    for (const date of [before[1], after[1]]) {
      if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return false;
    }
    seen.add(url); i++;
  }
  return seen.size === file.additions;
}

/**
 * decision-monitor.yml leaves old file contents out of the history (--filter=blob:none). Git would then ask
 * GitHub for them one at a time, and the sitemap dates read thousands. Get them together instead. A clone that
 * already has everything is left alone. No repack afterwards: this checkout is thrown away.
 */
export function completeHistory(cwd = ROOT) {
  const filter = spawnSync('git', ['config', '--get', 'remote.origin.partialclonefilter'], { cwd, encoding: 'utf8' });
  if (filter.status === 1 && !filter.stdout) return false;
  assert.equal(filter.status, 0, 'cannot tell whether this clone has the old file contents');
  execFileSync('git', ['fetch', '--quiet', '--refetch', '--no-filter', '--no-tags', '--no-auto-maintenance', 'origin', 'main'],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return true;
}

export function synchronizeReportSitemaps(cwd = ROOT) {
  completeHistory(cwd);
  // Translations first: their content feeds the locale sitemap dates.
  execFileSync('python3', ['scripts/build_site_translations.py', '--write'], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  execFileSync('python3', ['scripts/generate_sitemap.py'], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const changed = execFileSync('git', ['diff', '--name-only', 'HEAD'], { cwd, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert(changed.every(file => ledgerFiles.includes(file) || reportTranslations.includes(file) || Object.hasOwn(reportSitemaps, file)),
    'generated report publication changed an unrelated file');
}

// A translated report page is in scope only as a modification beside the
// Japanese report in the same publication.
export function reportTranslationChange(file, files) {
  return reportTranslations.includes(file?.filename) && file.status === 'modified'
    && files.some(p => p.filename === 'autopilot/index.html');
}

// Anyone can open PRs against this repository, from a fork or from one of its own
// branches, so how many there are is not ours to bound. Read every page rather
// than assert that one was enough: 100 open PRs used to stop every --apply run
// (re-audit 2026-10-30). Fail closed when GitHub's answer is broken: not a list,
// a page above the requested size, an entry without a PR number or head branch
// (a deleted fork keeps its head branch name), or a full page with nothing new
// (the page was not advanced). PR_INVENTORY_PAGES only stops a
// list that never ends: 10,000 PRs, where 17 were open into main on 2026-10-30.
// A list really that long also fails closed. A PR opened between two reads
// repeats an entry and is read once. One closed between two reads can move an
// entry past a page boundary unseen; the next run reads the list again.
export const PR_INVENTORY_PAGES = 100;
export function pullRequestInventory(route, what, request = api) {
  const rows = [], seen = new Set();
  for (let page = 1; page <= PR_INVENTORY_PAGES; page++) {
    const batch = request(`${route}&per_page=100&page=${page}`);
    assert(Array.isArray(batch) && batch.length <= 100, `${what} is incomplete`);
    let added = 0;
    for (const p of batch) {
      assert(Number.isSafeInteger(p?.number) && p.number > 0 && typeof p.head?.ref === 'string', `${what} has an unknown entry`);
      if (seen.has(p.number)) continue;
      seen.add(p.number); rows.push(p); added++;
    }
    if (batch.length < 100) return rows;
    assert(added > 0, `${what} is not advancing`);
  }
  throw new Error(`${what} is incomplete after ${PR_INVENTORY_PAGES} pages`);
}

// Only the monitor's own publication makes it wait: a PR from this
// repository's branch, into main, that the monitor's account opened. A fork can
// name its branch Codex/decision-observe-*, and anyone can open a PR from one of
// the publication branches still in this repository. Those are skipped and
// reported by number, never read or asserted on (re-audit 2026-10-30: one such
// fork PR made every --apply run exit before settlement, recovery and the report).
const reportIgnoredPublications = numbers => console.error(
  `decision-monitor: not a pending publication (fork, other opener or base): ${numbers.map(n => `#${n}`).join(', ')}`);

export function pendingPublication(request = api, ignored = reportIgnoredPublications) {
  const listed = pullRequestInventory('pulls?state=open&base=main', 'pending decision PR inventory', request);
  const candidates = [], others = [];
  for (const p of listed) {
    const named = p.head.ref.startsWith('Codex/decision-observe-');
    if (p.head.repo?.full_name !== REPO) { if (named) others.push(p.number); continue; }
    if (!named) continue;
    if (p.user?.login !== MONITOR_OPENER || p.base?.ref !== 'main' || p.base.repo?.full_name !== REPO) { others.push(p.number); continue; }
    candidates.push(p);
  }
  if (others.length) ignored(others);
  const verified = [];
  for (const item of candidates) {
    assert(Number.isSafeInteger(item.number) && item.number > 0, 'pending decision PR identity missing');
    const route = `pulls/${item.number}`, pr = request(route);
    assert(pr?.number === item.number && pr.state === 'open' && pr.base?.ref === 'main'
      && pr.base.repo?.full_name === REPO && pr.head?.repo?.full_name === REPO && pr.user?.login === MONITOR_OPENER
      && pr.head.ref === item.head.ref && shaOK(pr.head.sha), 'pending decision PR changed or targets another repository');
    const files = request(`${route}/files?per_page=100`);
    assert(Array.isArray(files) && files.length > 0 && files.length < 100 && files.length === pr.changed_files
      && files.every(f => ledgerFiles.includes(f.filename) || reportTranslationChange(f, files)
        || (files.some(p => p.filename === 'autopilot/index.html') && reportSitemapChange(f))),
    'pending decision PR has unverified scope');
    const fresh = request(route);
    assert(fresh.state === 'open' && fresh.number === pr.number && fresh.head?.sha === pr.head.sha
      && fresh.head.ref === pr.head.ref && fresh.head.repo?.full_name === REPO
      && fresh.base?.ref === 'main' && fresh.base.repo?.full_name === REPO, 'pending decision PR changed during verification');
    const ref = request(`git/ref/heads/${pr.head.ref}`);
    assert(ref?.object?.sha === pr.head.sha, 'pending decision branch differs from its PR');
    verified.push({ pr: pr.number, head: pr.head.sha, draft: pr.draft === true });
  }
  return verified;
}

// What --check holds data/decision-recovery.json to. The monitor writes only verified commit SHAs and positive PR
// numbers into an incident, and they reach git (fetch, diff) as revisions; a field absent at an earlier state is
// fine, a present one of another shape is not the monitor's (audit 2026-11-10).
export function recoveryLedgerProblems(doc) {
  if (!Array.isArray(doc?.incidents)) return ['incidents must be a list'];
  const problems = [];
  doc.incidents.forEach((incident, n) => {
    if (!incident || typeof incident !== 'object' || Array.isArray(incident)) { problems.push(`incident ${n}: not an object`); return; }
    for (const key of ['target_sha', 'head_sha', 'execution_head', 'revert_sha'].filter(k => Object.hasOwn(incident, k))) {
      if (!shaOK(incident[key])) problems.push(`incident ${n}: ${key} is not a commit SHA`);
    }
    if (Object.hasOwn(incident, 'revert_pr') && !(Number.isSafeInteger(incident.revert_pr) && incident.revert_pr > 0)) {
      problems.push(`incident ${n}: revert_pr is not a pull request number`);
    }
  });
  return problems;
}

export function recoveryAttribution(previous, origin) {
  const current = typeof origin === 'string' ? { trigger: origin } : origin;
  const priorHuman = previous?.detected_at && !(previous.human_interventions === 0 && automatedDecisionOrigin(previous)) ? 1 : 0;
  const source = priorHuman ? { trigger: previous.trigger ?? 'unknown', execution_origin: previous.execution_origin } : current;
  return { trigger: source.trigger, execution_origin: source.execution_origin ?? null,
    human_interventions: Math.max(priorHuman, automatedDecisionOrigin(current) ? 0 : 1) };
}

export function pendingRecovery(previous, { head, probes, now, trigger, execution_origin }) {
  return { ...previous, state: 'revert_pending', mode: 'production', execution_head: head,
    confirmed_at: now, ...recoveryAttribution(previous, { trigger, execution_origin }), before: { failed: true, probes } };
}

export function recoveryCheckpoint(previous, pending) {
  return `<!-- decision-recovery ${JSON.stringify({ version: 1, source_hash: hash(previous), incident: pending })} -->`;
}

export function resumeRecovery(previous, pr, { contractId, targetSha }) {
  assert.notEqual(pr.state, 'CLOSED', 'recovery PR was closed by an operator; do not recreate');
  assert(Number.isInteger(pr.number) && pr.number > 0, 'recovery PR number required');
  const markers = [...(pr.body ?? '').matchAll(/<!-- decision-recovery ([^\n]+) -->/g)];
  assert.equal(markers.length, 1, 'recovery PR checkpoint missing or ambiguous');
  const checkpoint = JSON.parse(markers[0][1]);
  assert.equal(checkpoint.version, 1, 'unsupported recovery checkpoint');
  assert.equal(checkpoint.source_hash, hash(previous), 'recovery checkpoint does not match the recorded observation');
  const record = checkpoint.incident;
  assert.equal(record.contract_id, contractId, 'recovery checkpoint contract mismatch');
  assert.equal(record.target_sha, targetSha, 'recovery checkpoint target mismatch');
  assert.equal(record.state, 'revert_pending', 'recovery checkpoint is not pending');
  assert.equal(record.mode, 'production', 'recovery checkpoint is not production');
  assert(shaOK(record.execution_head), 'recovery execution head required');
  assert.equal(record.detected_at, previous.detected_at, 'first detection changed');
  assert.equal(hash(record.probes), hash(previous.probes), 'first probes changed');
  assert(Date.parse(record.confirmed_at) - Date.parse(record.detected_at) >= 60000, 'independent confirmation required');
  assert(record.before?.failed === true && Array.isArray(record.before.probes), 'confirmed failure required');
  assert(record.before.probes.some(p => p.known && !p.healthy
    && previous.probes?.some(q => q.path === p.path && q.known && !q.healthy)), 'same failure must be observed twice');
  assert([0, 1].includes(record.human_interventions), 'known recovery attribution required');
  assert.deepEqual({ trigger: record.trigger, human_interventions: record.human_interventions, execution_origin: record.execution_origin ?? null },
    recoveryAttribution(previous, { trigger: record.trigger, execution_origin: record.execution_origin }), 'recovery cannot erase prior human involvement');
  return { ...record, revert_pr: pr.number };
}

// A fork can open a PR from a branch with the recovery branch's exact name, and
// `gh pr list --head` matches that name alone and returns only its newest 30.
// Anyone can also open a PR from this repository's own branch, into any base.
// The checkpoint is trusted only from this repository's branch, into main, in a
// PR the monitor's account opened: the lookup is scoped to this owner's branch
// by GitHub, and every other PR it returns is ignored, never read as a checkpoint.
// Those other PRs, open or closed, can be many, so every page is read
// (re-audit 2026-10-30; 100 of them used to stop the monitor).
export function recoveryPullRequest(branch, request = api) {
  const owner = REPO.split('/')[0];
  const listed = pullRequestInventory(`pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`, 'recovery PR inventory', request);
  const pr = listed.find(p => p?.head?.ref === branch && p.head.repo?.full_name === REPO
    && p.base?.ref === 'main' && p.user?.login === MONITOR_OPENER);
  if (!pr) return undefined;
  assert(['open', 'closed'].includes(pr.state), 'recovery PR state unknown');
  return { number: pr.number, body: pr.body, state: pr.state === 'open' ? 'OPEN' : pr.merged_at ? 'MERGED' : 'CLOSED' };
}

// staticPath includes images, so a rollback patch can be binary. It carries both sides (base85), and the
// contract's budget bounds only the new side: a 450 KB image already overflowed execFileSync's 1 MiB default.
const PATCH_BUFFER = 128 * 1024 * 1024;
// One diff form for the patch verified here and the patch applied (applyRevert): binary, full blob ids, no rename
// detection, and no external diff driver or text conversion from the runner's git configuration.
const PATCH_DIFF = ['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv'];

export function verifyRollback(incident, revertHead, paths, cwd = ROOT) {
  const command = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: PATCH_BUFFER }).trim();
  assert(shaOK(incident.execution_head) && shaOK(incident.target_sha) && shaOK(revertHead), 'rollback commits required');
  assert.equal(command('rev-parse', `${revertHead}^`), incident.execution_head, 'rollback PR was changed after creation');
  const expected = command(...PATCH_DIFF, incident.target_sha, `${incident.target_sha}^`, '--', ...paths);
  assert(expected, 'empty declared rollback');
  const actual = command(...PATCH_DIFF, incident.execution_head, revertHead);
  assert.equal(actual, expected, 'rollback PR differs from the declared reverse patch');
}

export function renderReport(html, score, stages) {
  let out = html.replace(/(<span data-score-total>)[\d.]+(<\/span>)/g, `$1${score.total.toFixed(1)}$2`);
  const c = score.components;
  const notes = {
    vdc: `期間内の出荷${c.vdc.n}件のうち、事前宣言と公開後の実測決済を確認できたのは${c.vdc.hit}件。`,
    umr: '人の介入なく本番へ届いた変更の割合を可逆性で重み付け。R0には寄与の上限があります。',
    ra: `故障${c.ra.n}件のうち機械が検知したのは${c.ra.detect.hit}件、無介入の修理は${c.ra.recover.hit}件。本番の自動revert成功は${c.ra.auto_revert_count}回。`,
    ep: `エスカレーションの必要性を判定済みなのは${c.ep.precision.judged}件。${c.ep.precision.delegated_ai ? `うち${c.ep.precision.delegated_ai}件はオーナー委任によるAI評価で、独立した人間評価ではありません。` : '未判定は満点として扱いません。'}`,
    tuc: `検査を維持して週${c.tuc.per_week.toFixed(1)}回出荷。週${c.tuc.target}回が配点上の基準です。`,
  };
  out = out.replace(/<tr data-score="(vdc|umr|ra|ep|tuc)">.*?<\/tr>/g, (row, id) => row.replace(/<td class="num"><b>[\d.]+<\/b><\/td>/, `<td class="num"><b>${c[id].points.toFixed(1)}</b></td>`));
  out = out.replace(/(<tr data-score="(vdc|umr|ra|ep|tuc)">.*?<td class="num">\d+<\/td>)<td>.*?<\/td><\/tr>/g,
    (_, prefix, id) => `${prefix}<td>${notes[id]}</td></tr>`);
  out = out.replace(/(<tr data-stage="(eligibility|execution|cost|absent)">.*?<td class="num"><b>)\d+(<\/b>)/g, (_, prefix, id, suffix) => `${prefix}${stages[id] ?? 0}${suffix}`);
  out = out.replace(/(<span data-decision-date>).*?(<\/span>)/g, `$1${score.generated_jst}$2`);
  return out;
}

export function renderRunStreaks(html, runs) {
  // Keep the definition shared with the public-page checker. A failed day can
  // extend activity while breaking shipping; neither count is hand-maintained.
  const region = /<!-- run-streaks:start -->[\s\S]*?<!-- run-streaks:end -->/g;
  assert.equal([...html.matchAll(region)].length, 1, 'public run-streaks region missing or ambiguous');
  const active = activeStreaks(runs), shipping = shippingStreaks(runs);
  const date = day => day.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1年$2月$3日');
  const range = (from, to) => from ? `（${date(from)}〜${date(to)}）` : '';
  // **文の形を値で変えない。**この段落は生成翻訳の1単位で、数字と日付だけが置き換え
  // 記号になる。「現在」の期間は0日で消え1日以上で現れるので、出荷が記録された初日に
  // 8言語とも訳が無くなり、公開そのものが止まる（2026-10-13 のレビューで再現）。
  // 「現在」の終点は次の文の最終記入日と同じなので、期間は最長の側にだけ出す。
  const content = `<!-- run-streaks:start -->
          この定義での連続稼働は現在<b>${active.current.days}</b>日で、最長も<b>${active.longest.days}</b>日${range(active.longest.from, active.longest.to)}です。
          ${active.last_day ? `「現在」は台帳の最終記入日（${date(active.last_day)}）時点です。` : '台帳の記録はまだありません。'}
          稼働の定義では、失敗して行が立った日も「記録がある日」なので連続が切れません。
          <b>連続出荷は現在${shipping.current.days}日</b>で、<b>連続出荷の最長は${shipping.longest.days}日</b>${range(shipping.longest.from, shipping.longest.to)}です。
          <!-- run-streaks:end -->`;
  return html.replace(region, () => content);
}

/** 「無運転日はN日です」の N を台帳から書く。止めているあいだは毎日1ずつ増えるので、手では合わせられない。 */
export function renderNoRunDays(html, runs) {
  const days = new Set(runs.filter(r => r.outcome === 'no_run').map(r => r.date_jst)).size;
  return html.replace(/(無運転日は)\d+(日です)/g, (_, before, after) => `${before}${days}${after}`);
}

// The whole public report as --publish-report writes it, from the score context (autonomy-score's
// loadContext(): the run ledger and the other score inputs). Pure. decision-ci calls this same
// function to tell the record step's regenerated page from an authored one.
export function renderPublishedReport(html, context) {
  const stages = {};
  const runs = context.runsDoc.runs;
  for (const r of runs) {
    if (r.outcome === 'shipped') continue;
    if (!['eligibility', 'execution', 'cost', 'absent'].includes(r.failure_stage)) throw new Error(`unclassified run: ${r.run_id}`);
    stages[r.failure_stage] = (stages[r.failure_stage] ?? 0) + 1;
  }
  return renderNoRunDays(renderRunStreaks(renderReport(html, autonomyScore(context), stages), runs), runs);
}

export async function publishReport() {
  const file = 'autopilot/index.html';
  const original = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const rendered = renderPublishedReport(original, loadScoreContext());
  if (rendered !== original) fs.writeFileSync(path.join(ROOT, file), rendered);
  return rendered !== original;
}

export function recoveryPlan({ intent, mergeSha, headSha, changedSince = [], changedAtMerge = [], checks, probes, previous, now, stopped }) {
  const hold = reason => ({ action: 'hold', reason });
  if (stopped) return hold('emergency_stop');
  if (!shaOK(mergeSha) || !shaOK(headSha)) return hold('invalid_sha');
  // These rules, and the 28 days that main() looks back, left no page to roll back on 2026-12-30. That is why the monitor
  // may run only every 30 minutes: when a change here lets a page through, shorten the schedule in decision-monitor.yml.
  if (intent?.eligibility?.reversibility_class !== 'R0') return hold('R1_requires_recovery_evidence_and_owner_boundary');
  if (checks?.conclusion !== 'success') return hold('deployment_not_verified');
  const paths = intent.touches.filter(staticPath);
  const metadata = ['data/autopilot-runs.json', 'data/autopilot-status.json', 'data/distribution-queue.json',
    `data/decision-intents/${intent.id}.json`, 'docs/obsidian/AUTOPILOT_LOG.md', 'autopilot/index.html'];
  if (!paths.length || !changedAtMerge.length) return hold('outside_static_recovery_scope');
  if (changedAtMerge.some(p => !paths.includes(p) && !metadata.includes(p))) return hold('protected_change');
  if (paths.some(p => changedSince.includes(p))) return hold('newer_change_touches_same_path');
  // Unknown transport state is not a negative health measurement.
  const bad = probes.filter(p => p.known && !p.healthy && paths.includes(p.path));
  if (!bad.length) return hold(probes.some(p => !p.known) ? 'unknown_transport' : 'healthy');
  const repeated = previous?.target_sha === mergeSha && Date.parse(now) - Date.parse(previous.detected_at) >= 60000
    && bad.some(p => previous.probes?.some(q => q.path === p.path && q.known && !q.healthy));
  if (!repeated) return { action: 'observe', reason: 'await_independent_second_probe', probes: bad };
  return { action: 'revert', paths, target: mergeSha, expected_head: headSha, reason: 'confirmed_static_health_regression' };
}

export function pageHealth(html, status, expected) {
  if (status >= 500) return { known: true, healthy: false, reason: `http_${status}` };
  if (status !== 200) return { known: true, healthy: false, reason: `http_${status}` };
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
  const canonical = html.match(/<link\b[^>]*rel=["']canonical["'][^>]*>/i)?.[0]?.match(/href=["']([^"']+)/)?.[1];
  return { known: true, healthy: Boolean(title && canonical && title === expected.title && canonical === expected.canonical), reason: 'title_and_canonical' };
}

// A page the contract touched may be gone from this checkout (deleted by the contract itself, declared but
// never written, renamed by a later PR within the 28 days) or carry a relative canonical. Reading or parsing
// that baseline used to throw out of Promise.all and stop main() for every contract until the window passed
// (audit 2026-11-10). It is an unknown, held like any other unknown (recoveryPlan: 'unknown_transport'), and
// never a healthy page after a recovery.
export async function probe(p, { root = ROOT, request = fetch } = {}) {
  let expected, u;
  try {
    const local = fs.readFileSync(path.join(root, p), 'utf8');
    expected = { title: local.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim(),
      canonical: local.match(/<link\b[^>]*rel=["']canonical["'][^>]*>/i)?.[0]?.match(/href=["']([^"']+)/)?.[1] };
    if (!expected.title || !expected.canonical) return { path: p, known: false, healthy: false, reason: 'local_baseline_invalid' };
    u = new URL(expected.canonical);
  } catch { return { path: p, known: false, healthy: false, reason: 'local_baseline_unavailable' }; }
  if (u.origin !== 'https://simplememofast.com') return { path: p, known: false, healthy: false, reason: 'nonproduction_canonical' };
  u.searchParams.set('decision_probe', String(Date.now()));
  try {
    const r = await request(u, { signal: AbortSignal.timeout(15000), redirect: 'error', headers: { 'cache-control': 'no-cache' } });
    return { path: p, ...pageHealth(await r.text(), r.status, expected) };
  } catch { return { path: p, known: false, healthy: false, reason: 'transport_or_redirect_unknown' }; }
}

export function decisionCheckRuns(sha, name, request = api) {
  assert(shaOK(sha) && ['Cloudflare Pages', 'seo-check'].includes(name), 'invalid decision check identity');
  // Unrelated workflow checks can push the deployment beyond GitHub's default
  // first 30 results. Filter by name and require a complete bounded inventory.
  const checks = [], seen = new Set();
  let total;
  for (let page = 1; page <= 5; page++) {
    const result = request(`commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&per_page=100&page=${page}`);
    assert(Number.isSafeInteger(result?.total_count) && result.total_count >= 0 && result.total_count <= 500
      && Array.isArray(result.check_runs), 'decision check inventory is unavailable or too large');
    total ??= result.total_count;
    assert(result.total_count === total && result.check_runs.length === Math.min(100, total - checks.length),
      'decision check inventory changed or is incomplete');
    for (const check of result.check_runs) {
      assert(Number.isSafeInteger(check?.id) && check.id > 0 && !seen.has(check.id)
        && check.name === name && check.head_sha === sha, 'decision check inventory has a duplicate or mismatched check');
      seen.add(check.id); checks.push(check);
    }
    if (checks.length === total) return checks;
  }
  throw new Error('decision check inventory is incomplete');
}

export function deployment(sha, request = api) {
  return decisionCheckRuns(sha, 'Cloudflare Pages', request).sort((a, b) => b.id - a.id)[0] ?? null;
}

async function delivery(c, run) {
  if (!Number.isInteger(run?.pr)) return null;
  const pr = api(`pulls/${run.pr}`);
  if (!pr.merged || pr.base.ref !== 'main' || pr.head.repo?.full_name !== REPO || !shaOK(pr.merge_commit_sha)) return null;
  const validations = decisionCheckRuns(pr.head.sha, 'seo-check');
  if (!validations.some(c => c.name === 'seo-check' && c.conclusion === 'success')) return null;
  git('fetch', 'origin', pr.head.sha, pr.merge_commit_sha);
  const base = git('merge-base', `${pr.merge_commit_sha}^`, pr.head.sha);
  const history = verifyHistory(c, base, pr.head.sha);
  const check = await deployment(pr.merge_commit_sha);
  if (check?.conclusion !== 'success' || !check.completed_at) return null;
  // The public contract must also be present in the actual production deployment.
  const r = await fetch(`https://simplememofast.com/data/decision-intents/${c.id}.json`, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!r.ok || hash(await r.json()) !== hash(c)) return null;
  return { verified: true, intent_hash: hash(c), merge_sha: pr.merge_commit_sha, declaration_sha: history.declaration_sha,
    deployed_at: check.completed_at, deployment_url: check.details_url, pr: pr.number };
}

export function applyRevert(plan, cwd = ROOT) {
  const command = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(command('rev-parse', 'HEAD'), plan.expected_head, 'HEAD moved before rollback');
  assert.equal(command('status', '--porcelain', '--untracked-files=no'), '', 'rollback requires a clean tracked tree');
  // Without --binary an image is only "Binary files differ", and git apply refuses it on every run (audit 2026-11-10).
  const diff = execFileSync('git', [...PATCH_DIFF, `${plan.target}^`, plan.target, '--', ...plan.paths], { cwd, maxBuffer: PATCH_BUFFER });
  if (!diff.length) throw new Error('empty rollback');
  execFileSync('git', ['apply', '--reverse', '--check'], { cwd, input: diff });
  execFileSync('git', ['apply', '--reverse'], { cwd, input: diff });
}

export const observationBranch = head => {
  assert(shaOK(head), 'observation branch requires a verified starting commit');
  return `Codex/decision-observe-${head.slice(0, 16)}`;
};

function publish(files, branch, title, expectedHead, checkpoint = '', cwd = ROOT) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  // Never overwrite a newer main or a pre-existing PR branch.
  git('fetch', 'origin', 'main');
  if (git('rev-parse', 'origin/main') !== expectedHead) throw new Error('main advanced; leave state for the next monitor');
  if (git('ls-remote', '--heads', 'origin', branch)) throw new Error('branch already exists; inspect its PR instead of overwriting it');
  git('checkout', '-b', branch);
  git('add', '--', ...files);
  git('commit', '-m', title);
  git('push', '-u', 'origin', branch);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-pr-'));
  try {
    fs.writeFileSync(path.join(tmp, 'body.md'), `${title}\n\nGenerated by the deterministic decision monitor. All existing SEO Validation checks must pass before merge.\n${checkpoint ? `\n${checkpoint}\n` : ''}`);
    const url = execFileSync('gh', ['pr', 'create', '--repo', REPO, '--head', branch, '--base', 'main', '--title', title, '--body-file', path.join(tmp, 'body.md')], { cwd, encoding: 'utf8' }).trim();
    const number = Number(url.match(/\/pull\/(\d+)$/)?.[1]);
    if (!Number.isInteger(number) || !number) throw new Error('could not read the created PR number');
    return { number };
  } finally { fs.rmSync(tmp, { recursive: true }); }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const head = git('rev-parse', 'HEAD');
  if (stop()) throw new Error('emergency_stop: monitoring execution halted');
  const origin = runtimeDecisionOrigin({ head });
  if (apply) {
    const pending = pendingPublication();
    if (pending.length) {
      const publication_recovery = retryPendingPublication(pending, { request: api, stopped: stop,
        rerun: id => execFileSync('gh', ['api', '--method', 'POST', `repos/${REPO}/actions/runs/${id}/rerun`],
          { cwd: ROOT, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }) });
      // An unreadable PR is unknown, not stalled: the retry path already reports it.
      const now = new Date();
      const readPr = number => { try { return api(`pulls/${number}`); } catch { return null; } };
      const stalled = publication_recovery.state === 'validation_retry_requested' ? []
        : pending.map(item => stalledPublication(item, readPr(item.pr), now)).filter(Boolean);
      console.log(JSON.stringify({ state: 'waiting_for_publication', ...origin, pending, publication_recovery, stalled }));
      if (stalled.length) {
        throw new Error(`publication_stalled: ${stalled.map(s => `#${s.pr} open ${s.age_hours}h (mergeable_state=${s.mergeable_state})`).join(', ')}. `
          + 'Nothing settles or publishes until it merges or a person/session closes it as superseded; the next run regenerates from main.');
      }
      return;
    }
  }
  const metrics = read('data/value-metrics.json');
  const runs = read('data/autopilot-runs.json').runs;
  const ledger = read('data/value-contracts.json');
  const recovery = read('data/decision-recovery.json');
  let strategy = read('data/decision-review.json');
  const original = hash({ ledger, recovery, strategy });
  const now = new Date();
  const ctx = { metrics, runs, costs: read('data/autopilot-cost.json').runs, now };
  const warnings = [];
  const intents = loadIntents();
  for (const c of intents) {
    const problems = contractProblems(c, metrics);
    if (problems.length) { warnings.push({ id: c.id, reasons: problems }); continue; }
    let row = ledger.contracts.find(x => x.id === c.id);
    const run = runs.find(r => r.run_id === c.run_id && r.outcome === 'shipped');
    if (!run) continue;
    if (!row) { row = { id: c.id, run_id: c.run_id, horizon_days: c.horizon_days, intent: c }; ledger.contracts.push(row); }
    row.delivery ??= await delivery(c, run);
    if (!row.delivery) continue;
    // The ledger's merge SHA reaches git diff below as a revision, before recoveryPlan checks its shape. A value
    // like --output=<path> is read as an option there (audit 2026-11-10); the monitor itself writes only SHAs.
    if (!shaOK(row.delivery.merge_sha)) { warnings.push({ id: c.id, reasons: ['invalid delivery merge_sha'] }); continue; }
    if (c.selection) strategy = recordSelection(strategy, c.id, c.selection);
    if (!verifiedSettlement(row)) row.settlement = settle(c, row.delivery, ctx);
    const merge = row.delivery.merge_sha;
    let incident = recovery.incidents.find(i => i.contract_id === c.id);
    const recoveryBranch = `Codex/decision-revert-${merge.slice(0, 12)}`;
    // The PR and its checkpoint are created together. If main advanced before
    // the separate ledger PR could be saved, recover that checkpoint first,
    // even when the rollback has already merged and probes are healthy again.
    if (incident?.state === 'observing' && !incident.revert_pr) {
      const existing = recoveryPullRequest(recoveryBranch);
      if (existing) {
        Object.assign(incident, resumeRecovery(incident, existing, { contractId: c.id, targetSha: merge }));
        Object.assign(incident, recoveryAttribution(incident, origin));
      }
    }
    if (incident?.revert_pr && incident.state !== 'recovered') {
      const pr = api(`pulls/${incident.revert_pr}`);
      if (pr.merged && (await deployment(pr.merge_commit_sha))?.conclusion === 'success') {
        // Same shape check as verifyRollback, before these values reach git fetch (audit 2026-11-10).
        assert(shaOK(pr.head.sha) && shaOK(incident.execution_head) && shaOK(incident.target_sha), 'rollback commits required');
        git('fetch', 'origin', pr.head.sha, incident.execution_head);
        verifyRollback(incident, pr.head.sha, c.touches.filter(staticPath));
        const checks = decisionCheckRuns(pr.head.sha, 'seo-check');
        const seo = checks.find(x => x.name === 'seo-check' && x.conclusion === 'success');
        const after = await Promise.all(c.touches.filter(p => staticPath(p) && p.endsWith('.html')).map(p => probe(p)));
        if (seo && after.length && after.every(p => p.known && p.healthy)) Object.assign(incident,
          recoveryAttribution(incident, origin), {
          state: 'recovered', revert_sha: pr.merge_commit_sha, validation: 'success', deployment_verified: true,
          after: { healthy: true, probes: after }, recovered_at: now.toISOString(),
        });
      }
      continue;
    }
    if (incident?.state === 'recovered' || now - new Date(row.delivery.deployed_at) > 28 * 86400000) continue;
    const changedSince = git('diff', '--name-only', merge, head).split('\n').filter(Boolean);
    const changedAtMerge = git('diff', '--name-only', `${merge}^`, merge).split('\n').filter(Boolean);
    const checks = await deployment(head);
    const probes = await Promise.all(c.touches.filter(p => staticPath(p) && p.endsWith('.html')).map(p => probe(p)));
    const plan = recoveryPlan({ intent: c, mergeSha: merge, headSha: head, changedSince, changedAtMerge, checks,
      probes, previous: incident, now: now.toISOString(), stopped: stop() });
    if (plan.action === 'observe') {
      if (!incident) { incident = { contract_id: c.id }; recovery.incidents.push(incident); }
      Object.assign(incident, recoveryAttribution(incident, origin),
        { state: 'observing', detected_at: now.toISOString(), head_sha: head, target_sha: merge, probes });
    }
    if (plan.action === 'revert' && apply) {
      if (stop()) throw new Error('stopped before recovery');
      const pending = pendingRecovery(incident, { head, probes, now: now.toISOString(), ...origin });
      const checkpoint = recoveryCheckpoint(incident, pending);
      // The reverse patch and its recovery evidence are published together.
      // The rollback commit still changes only the declared static files.
      applyRevert(plan);
      const pr = publish(plan.paths, recoveryBranch, `Revert static regression for ${c.id}`, head, checkpoint);
      Object.assign(incident, pending, { revert_pr: pr.number });
      git('checkout', '--detach', head);
    }
  }
  const result = review(ledger.contracts, strategy);
  strategy = { ...advance(strategy, result), last_review: result };
  console.log(JSON.stringify({ state: 'observed', ...origin, approved_metrics: METRICS.filter(id => approvedMetric(metrics, id)), intents: intents.length,
    settled: ledger.contracts.filter(verifiedSettlement).length, review: result.verdict, warnings }, null, 2));
  if (warnings.length) throw new Error('invalid declarations require attention; monitor did not mutate policy');
  if (apply) {
    if (stop()) throw new Error('stopped before ledger publication');
    save('data/value-contracts.json', ledger); save('data/decision-recovery.json', recovery); save('data/decision-review.json', strategy);
    const reportChanged = await publishReport();
    if (hash({ ledger, recovery, strategy }) === original && !reportChanged) return;
    if (reportChanged) synchronizeReportSitemaps();
    publish([...ledgerFiles, ...reportTranslations, ...Object.keys(reportSitemaps)],
      observationBranch(head),
      'Record verified decision outcomes and recovery evidence', head);
  }
}

async function selftest() {
  const checkSha = 'a'.repeat(40);
  const check = (id, name = 'Cloudflare Pages', conclusion = 'success') => ({ id, name, head_sha: checkSha, conclusion });
  const buriedChecks = [...Array.from({ length: 41 }, (_, i) => check(100 + i, 'unrelated')), check(1)];
  const filteredRequest = route => {
    const url = new URL(route, 'https://api.github.test/');
    assert.equal(url.pathname, `/commits/${checkSha}/check-runs`);
    assert.equal(url.searchParams.get('per_page'), '100');
    const matches = buriedChecks.filter(c => c.name === url.searchParams.get('check_name'));
    return { total_count: matches.length, check_runs: matches };
  };
  assert.equal(buriedChecks.slice(0, 30).find(c => c.name === 'Cloudflare Pages'), undefined);
  assert.equal(deployment(checkSha, filteredRequest).id, 1, 'a real deployment cannot disappear behind unrelated checks');
  assert.deepEqual(decisionCheckRuns(checkSha, 'seo-check', filteredRequest), [], 'missing validation remains missing');
  const repeatedChecks = Array.from({ length: 101 }, (_, i) => check(i + 1));
  repeatedChecks[100].conclusion = 'failure';
  const pageCalls = [];
  const pagedRequest = route => {
    const page = Number(new URL(route, 'https://api.github.test/').searchParams.get('page'));
    pageCalls.push(page);
    return { total_count: repeatedChecks.length, check_runs: repeatedChecks.slice((page - 1) * 100, page * 100) };
  };
  assert.equal(deployment(checkSha, pagedRequest).conclusion, 'failure', 'latest failed deployment must not be replaced by an older success');
  assert.deepEqual(pageCalls, [1, 2]);
  for (const result of [null, {}, { total_count: 501, check_runs: [] }, { total_count: 2, check_runs: [check(1)] },
    { total_count: 1, check_runs: [check(1, 'seo-check')] },
    { total_count: 1, check_runs: [{ ...check(1), head_sha: 'b'.repeat(40) }] },
    { total_count: 2, check_runs: [check(1), check(1)] }]) {
    assert.throws(() => deployment(checkSha, () => result), /decision check inventory/, 'partial or unbound evidence must fail closed');
  }
  assert.throws(() => deployment(checkSha, route => route.endsWith('page=1')
    ? { total_count: 101, check_runs: repeatedChecks.slice(0, 100) }
    : { total_count: 102, check_runs: repeatedChecks.slice(100) }), /changed or is incomplete/);
  assert.throws(() => deployment(checkSha, route => route.endsWith('page=1')
    ? { total_count: 101, check_runs: repeatedChecks.slice(0, 100) }
    : { total_count: 101, check_runs: [] }), /changed or is incomplete/);
  assert.throws(() => decisionCheckRuns('main', 'Cloudflare Pages', () => assert.fail('must not request')), /invalid decision check identity/);
  const launcher = `/fixture/.local/libexec/${NATIVE_SCRIPT}`;
  const launchState = `gui/501/${NATIVE_LABEL} = {\n\tstate = running\n\tprogram = /usr/bin/python3\n\targuments = {\n\t\t/usr/bin/python3\n\t\t${launcher}\n\t\t--once\n\t}\n\tpid = 123\n}`;
  const originOptions = { env: { DECISION_MONITOR_NATIVE_TIMER: '1' }, platform: 'darwin', uid: 501,
    parentPid: 123, home: '/fixture', head: 'a'.repeat(40), now: new Date('2026-09-05T12:00:00Z'),
    run: (file, args) => { assert.equal(file, '/bin/launchctl'); assert.equal(args[1], `gui/501/${NATIVE_LABEL}`); return args[0] === 'print' ? launchState : 'interval\n'; },
    read: file => { assert.equal(file, launcher); return 'fixture launcher'; } };
  const native = runtimeDecisionOrigin(originOptions);
  assert.equal(native.trigger, 'launchd');
  assert(automatedDecisionOrigin(native), 'verified interval is an autonomous origin');
  assert.equal(runtimeDecisionOrigin({ env: {} }).trigger, 'manual');
  assert.equal(automatedDecisionOrigin(runtimeDecisionOrigin({ env: { GITHUB_EVENT_NAME: 'launchd' } })), false, 'an environment name is not launchd proof');
  for (const reason of ['speculative', 'non-ipc demand', 'unknown', '']) {
    assert.throws(() => runtimeDecisionOrigin({ ...originOptions, run: (_, args) => args[0] === 'print' ? launchState : reason }), /interval timer/);
  }
  for (const change of [{ platform: 'linux' }, { parentPid: 124 }, { head: 'not-a-sha' }]) assert.throws(() => runtimeDecisionOrigin({ ...originOptions, ...change }));
  for (const state of [launchState.replace('pid = 123', 'pid = 124'), launchState.replace('state = running', 'state = not running'),
    launchState.replace('--once', '--probe'), launchState.replace(launcher, '/different/launcher.py')]) {
    assert.throws(() => verifyLaunchd(state, { parentPid: 123, launcher }));
  }
  assert.equal(automatedDecisionOrigin({ ...native, execution_origin: { ...native.execution_origin, receipt_sha256: '0'.repeat(64) } }), false);
  assert.equal(automatedDecisionOrigin({ ...native, execution_origin: null }), false);
  const publication = { number: 321, state: 'open', draft: false, changed_files: 1, user: { login: 'simplememofast' },
    head: { ref: 'Codex/decision-observe-abc', sha: 'a'.repeat(40), repo: { full_name: REPO } },
    base: { ref: 'main', repo: { full_name: REPO } } };
  // `list` is every open PR into main; GitHub hands it out 100 per page.
  const publicationApi = ({ list = [publication], detail = publication, files = [{ filename: 'data/value-contracts.json' }],
    refreshed = detail, branch = detail.head?.sha, routes = [] } = {}) => {
    let reads = 0;
    return route => {
      routes.push(route);
      if (route.startsWith('pulls?')) {
        const url = new URL(route, 'https://api.github.test/'), page = Number(url.searchParams.get('page'));
        assert.deepEqual(Object.fromEntries(url.searchParams), { state: 'open', base: 'main', per_page: '100', page: String(page) });
        return Array.isArray(list) ? list.slice((page - 1) * 100, page * 100) : list;
      }
      if (route.includes('/files?')) return files;
      if (route.startsWith('git/ref/')) return { object: { sha: branch } };
      return ++reads === 1 ? detail : refreshed;
    };
  };
  assert.deepEqual(pendingPublication(publicationApi()), [{ pr: 321, head: publication.head.sha, draft: false }]);
  assert.deepEqual(pendingPublication(publicationApi({ list: [] })), []);
  const sitemapChange = { filename: 'sitemap-ja.xml', status: 'modified', additions: 1, deletions: 1, changes: 2,
    patch: '@@ -46,7 +46,7 @@\n   <url>\n     <loc>https://simplememofast.com/autopilot/</loc>\n-    <lastmod>2026-09-06</lastmod>\n+    <lastmod>2026-09-07</lastmod>\n   </url>' };
  const indexChange = { ...sitemapChange, filename: 'sitemap.xml',
    patch: sitemapChange.patch.replace('https://simplememofast.com/autopilot/', 'https://simplememofast.com/sitemap-ja.xml') };
  const generatedFiles = [{ filename: 'autopilot/index.html' }, sitemapChange, indexChange];
  assert.deepEqual(pendingPublication(publicationApi({ detail: { ...publication, changed_files: 3 }, files: generatedFiles })),
    [{ pr: 321, head: publication.head.sha, draft: false }]);
  // The report's generated translations (2026-10-08 #2031) travel with it, and
  // only with it: a translation alone, an added file, another translated page
  // or another locale URL stays out of scope.
  const localeChange = { ...sitemapChange, filename: 'sitemap-locales.xml',
    patch: sitemapChange.patch.replace('https://simplememofast.com/autopilot/', 'https://simplememofast.com/es/autopilot/') };
  const bothIndexes = { ...indexChange, additions: 2, deletions: 2, changes: 4,
    patch: indexChange.patch + '\n' + indexChange.patch.replace('sitemap-ja.xml', 'sitemap-locales.xml') };
  const translatedFiles = [{ filename: 'autopilot/index.html' }, { filename: 'es/autopilot/index.html', status: 'modified' },
    sitemapChange, localeChange, bothIndexes];
  assert.deepEqual(pendingPublication(publicationApi({ detail: { ...publication, changed_files: 5 }, files: translatedFiles })),
    [{ pr: 321, head: publication.head.sha, draft: false }]);
  assert.equal(reportTranslations.length, 8, 'eight generated report translations');
  // The gates (value-contracts, decision-ci, company-measurement) derive the same set from the registry.
  assert.deepEqual([...reportTranslations].sort(), reportTranslationFiles(), 'monitor scope and registry list the same report translations');
  for (const bad of [[{ filename: 'es/autopilot/index.html', status: 'modified' }],
    [{ filename: 'autopilot/index.html' }, { filename: 'es/autopilot/index.html', status: 'added' }],
    [{ filename: 'autopilot/index.html' }, { filename: 'es/index.html', status: 'modified' }],
    [{ filename: 'autopilot/index.html' }, { filename: 'en/autopilot/index.html', status: 'modified' }],
    [{ filename: 'autopilot/index.html' }, { ...localeChange, patch: localeChange.patch.replace('/es/autopilot/', '/es/') }]]) {
    assert.throws(() => pendingPublication(publicationApi({ detail: { ...publication, changed_files: bad.length }, files: bad })),
      /unverified scope/, JSON.stringify(bad.map(f => f.filename)));
  }
  const twoDates = { ...sitemapChange, additions: 2, deletions: 2, changes: 4,
    patch: sitemapChange.patch.replace('/autopilot/', '/') + '\n' + sitemapChange.patch };
  assert.equal(reportSitemapChange(twoDates), true, 'midnight root and report dates must both be accepted');
  for (const patch of [twoDates.patch.replace('/autopilot/', '/other/'),
    sitemapChange.patch + '\n' + sitemapChange.patch,
    twoDates.patch.replace('+    <lastmod>2026-09-07</lastmod>', '+    <lastmod>2026-09-07</lastmod>changed')]) {
    assert.equal(reportSitemapChange({ ...twoDates, patch }), false, 'unrelated or duplicate replacements must fail');
  }
  for (const bad of [{ ...sitemapChange, patch: undefined }, { ...sitemapChange, status: 'added' },
    { ...sitemapChange, filename: 'sitemap-en.xml' }, { ...sitemapChange, changes: 4 },
    { ...sitemapChange, patch: sitemapChange.patch.replace('/autopilot/', '/other/') },
    { ...sitemapChange, patch: sitemapChange.patch.replace('2026-09-07', '2026-02-30') },
    { ...sitemapChange, patch: sitemapChange.patch + '\n+    <loc>https://unrelated.invalid/</loc>' }]) {
    assert.throws(() => pendingPublication(publicationApi({ detail: { ...publication, changed_files: 2 },
      files: [{ filename: 'autopilot/index.html' }, bad] })), /unverified scope/);
  }
  assert.throws(() => pendingPublication(publicationApi({ files: [sitemapChange] })), /unverified scope/);
  for (const options of [{ list: null }, { list: {} }, { list: [{}] }, { list: [{ ...publication, number: 0 }] },
    { list: [{ ...publication, head: { ...publication.head, ref: null } }] },
    { files: [{ filename: '.github/workflows/decision-monitor.yml' }] }, { files: [] },
    { detail: { ...publication, changed_files: 2 } }, { detail: { ...publication, state: 'closed' } },
    { detail: { ...publication, user: { login: 'attacker' } } },
    { refreshed: { ...publication, head: { ...publication.head, sha: 'b'.repeat(40) } } }, { branch: 'b'.repeat(40) }]) {
    assert.throws(() => pendingPublication(publicationApi(options), () => {}), /pending/, JSON.stringify(options));
  }
  // Re-audit 2026-10-30: one fork PR named like a publication, or 100 open PRs,
  // made every --apply run exit before settlement, recovery and the report. Only
  // the monitor's own PR (this repository's branch, into main, opened by the
  // monitor's account) makes it wait; the others are reported, never read.
  const named = (number, change = {}) => ({ ...publication, ...change, number,
    head: { ...publication.head, ref: `Codex/decision-observe-${number}`, ...change.head } });
  const foreignNamed = [named(400, { head: { repo: { full_name: 'attacker/simplememo' } } }),
    named(401, { head: { repo: null } }), named(402, { user: { login: 'attacker' } }), named(403, { user: null }),
    named(404, { base: { ref: 'claude/other', repo: { full_name: REPO } } })];
  const unreadable = [{ number: 405 }, { number: 406, head: null }, { number: 407, head: { ref: null, repo: null } }];
  const unrelated = number => ({ number, state: 'open', user: { login: `user${number}` },
    head: { ref: `feature-${number}`, sha: 'c'.repeat(40), repo: number % 2 ? { full_name: `user${number}/simplememo` } : { full_name: REPO } },
    base: { ref: 'main', repo: { full_name: REPO } } });
  const watch = (options, expected) => {
    const routes = [], ignored = [];
    const result = pendingPublication(publicationApi({ ...options, routes }), numbers => ignored.push(...numbers));
    assert.deepEqual(result, expected === 'own' ? [{ pr: 321, head: publication.head.sha, draft: false }] : []);
    return { routes, ignored, pages: routes.filter(r => r.startsWith('pulls?')).map(r => Number(new URL(r, 'https://api.github.test/').searchParams.get('page'))) };
  };
  for (const row of unreadable) {
    assert.throws(() => pendingPublication(publicationApi({ list: [publication, row] }), () => {}), /unknown entry/,
      `a list row without a head branch is a broken answer, not a foreign PR: ${JSON.stringify(row)}`);
  }
  const foreignOnly = watch({ list: foreignNamed, detail: foreignNamed[0] }, 'none');
  assert.deepEqual(foreignOnly.ignored, [400, 401, 402, 403, 404], 'a PR named like a publication but not the monitor\'s own is reported by number');
  assert(foreignOnly.routes.every(r => r.startsWith('pulls?')), 'a fork or foreign PR is never read or asserted on');
  assert.deepEqual(watch({ list: [foreignNamed[0], publication, foreignNamed[2]] }, 'own').ignored, [400, 402], 'the own publication still waits beside them');
  const crowd = Array.from({ length: 250 }, (_, i) => unrelated(1000 + i));
  crowd[42] = named(1042, { head: { repo: { full_name: 'attacker/simplememo' } } });
  assert.deepEqual(watch({ list: [...crowd.slice(0, 150), publication] }, 'own').pages, [1, 2], 'a publication on the second page is found');
  assert.deepEqual(watch({ list: [...crowd.slice(0, 99), publication] }, 'own').pages, [1, 2], 'a full first page is followed by an empty one');
  assert.deepEqual(watch({ list: crowd }, 'none').pages, [1, 2, 3], '250 open PRs are read to the end');
  assert.deepEqual(watch({ list: [...crowd.slice(0, 99), publication, publication, crowd[100]] }, 'own').pages, [1, 2],
    'a PR opened between two reads repeats an entry; it is read once');
  for (const options of [{ files: [{ filename: '.github/workflows/decision-monitor.yml' }] }, { detail: { ...publication, state: 'closed' } },
    { branch: 'b'.repeat(40) }]) {
    assert.throws(() => pendingPublication(publicationApi({ ...options, list: [...crowd.slice(0, 150), publication] }), () => {}), /pending/,
      'the own publication on a later page keeps every integrity check');
  }
  // GitHub's answer itself broken still fails closed: a page above the requested
  // size, the same full page again (the page was not advanced), or no end.
  const brokenPages = [
    [() => crowd.slice(0, 101), /pending decision PR inventory is incomplete/],
    [() => crowd.slice(0, 100), /pending decision PR inventory is not advancing/],
    [route => Array.from({ length: 100 }, (_, i) => unrelated(Number(new URL(route, 'https://api.github.test/').searchParams.get('page')) * 1000 + i)),
      new RegExp(`pending decision PR inventory is incomplete after ${PR_INVENTORY_PAGES} pages`)]];
  for (const [pages, error] of brokenPages) {
    let reads = 0;
    assert.throws(() => pendingPublication(route => {
      assert(route.startsWith('pulls?'));
      if (++reads > PR_INVENTORY_PAGES) throw new Error('unbounded inventory');
      return pages(route);
    }, () => {}), error);
    assert(reads <= PR_INVENTORY_PAGES, 'the inventory is bounded');
  }
  // A publication that cannot merge must turn the monitor red instead of waiting quietly.
  const opened = '2026-10-05T15:14:57Z', later = h => new Date(Date.parse(opened) + h * 36e5);
  const blocked = { ...publication, created_at: opened, mergeable_state: 'dirty' };
  assert.equal(stalledPublication({ pr: 321, draft: false }, blocked, later(5)), null, 'a fresh publication is still in flight');
  assert.deepEqual(stalledPublication({ pr: 321, draft: false }, blocked, later(190)),
    { pr: 321, age_hours: 190, mergeable_state: 'dirty' });
  assert.equal(stalledPublication({ pr: 321, draft: true }, blocked, later(190)), null, 'an operator hold stays quiet');
  assert.equal(stalledPublication({ pr: 321, draft: false }, { ...blocked, created_at: undefined }, later(190)), null);
  // The remote attempt counter bounds retries across the original owners.
  const ready = {...publication, mergeable: true, mergeable_state: 'clean'};
  const retryPending = [{pr: ready.number, head: ready.head.sha, draft: false}];
  const validation = {id: 1234, repository: {full_name: REPO}, path: '.github/workflows/seo-check.yml',
    name: 'SEO Validation', event: 'pull_request', head_sha: ready.head.sha, head_branch: ready.head.ref,
    status: 'completed', conclusion: 'success', run_attempt: 1,
    created_at: '2026-09-14T15:18:03Z', updated_at: '2026-09-14T15:30:24Z'};
  const retryNow = new Date('2026-09-14T21:00:00Z');
  const response = rows => ({total_count: rows.length, workflow_runs: rows});
  const plan = (rows = [validation], pr = ready, now = retryNow) => publicationRetryPlan(retryPending[0], pr, response(rows), now);
  assert.equal(plan().state, 'retry_ready');
  for (const pr of [{...ready, draft: true}, {...ready, state: 'closed'}, {...ready, mergeable: null},
    {...ready, mergeable: false}, {...ready, mergeable_state: 'blocked'},
    {...ready, head: {...ready.head, sha: 'b'.repeat(40)}},
    {...ready, head: {...ready.head, ref: 'Codex/unrelated'}},
    {...ready, base: {...ready.base, ref: 'other'}}]) assert.notEqual(plan([validation], pr).state, 'retry_ready');
  for (const change of [{status:'in_progress'}, {status:'queued'}, {status:'unknown'}, {conclusion:'failure'},
    {conclusion:'cancelled'}, {run_attempt:2}, {run_attempt:null}])
    assert.notEqual(plan([{...validation,...change}]).state,'retry_ready');
  assert.equal(plan([validation], ready, new Date('2026-09-14T15:59:00Z')).reason,'allow_original_merge_to_finish');
  for (const change of [{head_sha:'b'.repeat(40)}, {event:'push'}, {repository:{full_name:'other/repo'}},
    {path:'.github/workflows/other.yml'}, {updated_at:'2026-09-15T00:00:00Z'}])
    assert.throws(()=>plan([{...validation,...change}]));
  assert.throws(()=>publicationRetryPlan(retryPending[0],ready,{total_count:31,workflow_runs:[validation]},retryNow));
  assert.throws(()=>plan([validation,validation]));
  assert.equal(plan([{...validation,id:1233,run_attempt:2},validation]).reason,'one_retry_limit_or_unknown_attempt');
  assert.notEqual(plan([validation,{...validation,id:1235,created_at:'2026-09-14T16:00:00Z',updated_at:'2026-09-14T16:01:00Z',conclusion:'failure'}]).state,'retry_ready');
  const attempt = ({fresh=ready, current=validation, lateRows=[validation], branch=ready.head.sha, stopped=false, postError=false}={}) => {
    const calls=[], posts=[]; let prReads=0, inventoryReads=0;
    const result=retryPendingPublication(retryPending,{now:retryNow,stopped:()=>stopped,request:route=>{
      calls.push(route);
      if(route===`pulls/${ready.number}`)return ++prReads===1?ready:fresh;
      if(route.startsWith('actions/workflows/'))return response(++inventoryReads===1?[validation]:lateRows);
      if(route===`actions/runs/${validation.id}`)return current;
      if(route.startsWith('git/ref/'))return {object:{sha:branch}};
      throw new Error('unexpected route');
    },rerun:id=>{posts.push(id);if(postError)throw new Error('private transport details');}});
    return {result,calls,posts};
  };
  assert.deepEqual(attempt().posts,[validation.id]);
  assert.equal(attempt().result.state,'validation_retry_requested');
  for (const options of [{fresh:{...ready,draft:true}}, {fresh:{...ready,state:'closed'}},
    {current:{...validation,run_attempt:2}}, {branch:'b'.repeat(40)}, {stopped:true},
    {lateRows:[validation,{...validation,id:1235,status:'queued'}]}]) assert.equal(attempt(options).posts.length,0);
  const uncertain=attempt({postError:true});assert.equal(uncertain.posts.length,1);
  assert.equal(uncertain.result.reason,'retry_delivery_unconfirmed');
  assert(!JSON.stringify(uncertain.result).includes('private transport'));
  assert.equal(retryPendingPublication([...retryPending,...retryPending],{}).reason,'pending_publication_count');
  const p = { intent: { id: 'x', touches: ['index.html'], eligibility: { reversibility_class: 'R0' } },
    mergeSha: 'a'.repeat(40), headSha: 'b'.repeat(40), checks: { conclusion: 'success' },
    changedAtMerge: ['index.html'], changedSince: [], now: '2026-09-04T01:05:00Z', stopped: false,
    probes: [{ path: 'index.html', known: true, healthy: false }],
    previous: { target_sha: 'a'.repeat(40), detected_at: '2026-09-04T01:00:00Z', probes: [{ path: 'index.html', known: true, healthy: false }] } };
  assert.equal(recoveryPlan(p).action, 'revert');
  for (const change of [{ stopped: true }, { checks: null }, { changedSince: ['index.html'] }, { changedAtMerge: ['.github/workflows/x.yml'] },
    { probes: [{ path: 'index.html', known: false }] }, { probes: [{ path: 'index.html', known: true, healthy: true }] }]) assert.equal(recoveryPlan({ ...p, ...change }).action, 'hold');
  assert.equal(recoveryPlan({ ...p, previous: null }).action, 'observe');
  assert.equal(recoveryPlan({ ...p, intent: { ...p.intent, eligibility: { reversibility_class: 'R1' } } }).action, 'hold');
  const observed = { contract_id: 'x', state: 'observing', ...p.previous, trigger: 'schedule', human_interventions: 0 };
  const pending = pendingRecovery(observed, { head: p.headSha, probes: p.probes, now: p.now, trigger: 'workflow_run' });
  const checkpoint = recoveryCheckpoint(observed, pending);
  const recoveryPR = { number: 123, state: 'MERGED', body: checkpoint };
  const binding = { contractId: 'x', targetSha: p.mergeSha };
  // Simulate a successful PR creation followed by a failed ledger publication:
  // the next process has only the old observation and the already merged PR.
  assert.deepEqual(resumeRecovery(structuredClone(observed), recoveryPR, binding), { ...pending, revert_pr: 123 });
  for (const change of [{ state: 'CLOSED' }, { body: '' }, { body: checkpoint + '\n' + checkpoint }, { number: null }]) {
    assert.throws(() => resumeRecovery(observed, { ...recoveryPR, ...change }, binding));
  }
  assert.throws(() => resumeRecovery({ ...observed, detected_at: p.now }, recoveryPR, binding), /recorded observation/);
  assert.throws(() => resumeRecovery({ ...observed, head_sha: 'c'.repeat(40) }, recoveryPR, binding), /recorded observation/);
  for (const change of [{ contract_id: 'other' }, { target_sha: 'c'.repeat(40) }, { execution_head: null },
    { confirmed_at: observed.detected_at }, { before: { failed: true, probes: [{ path: 'other.html', known: true, healthy: false }] } }]) {
    assert.throws(() => resumeRecovery(observed, { ...recoveryPR, body: recoveryCheckpoint(observed, { ...pending, ...change }) }, binding));
  }
  // The body above is public-ledger data anyone can recompute, so where the PR
  // comes from and who opened it decide trust. Only the monitor's own recovery
  // PR, from this repository's branch into main, is read.
  const revertBranch = `Codex/decision-revert-${p.mergeSha.slice(0, 12)}`;
  const listedPR = (number, repo, change = {}) => ({ number, state: 'closed', merged_at: '2026-09-04T01:10:00Z', body: checkpoint,
    user: { login: 'simplememofast' }, base: { ref: 'main' }, head: { ref: revertBranch, repo: repo && { full_name: repo } }, ...change });
  const lookup = (rows, pages = []) => route => {
    const url = new URL(route, 'https://api.github.test/'), page = Number(url.searchParams.get('page'));
    assert.equal(url.pathname, '/pulls');
    assert.deepEqual(Object.fromEntries(url.searchParams), { state: 'all', head: `simplememofast:${revertBranch}`, per_page: '100', page: String(page) });
    pages.push(page);
    return Array.isArray(rows) ? rows.slice((page - 1) * 100, page * 100) : rows;
  };
  const forkPRs = Array.from({ length: 40 }, (_, i) => listedPR(500 + i, 'attacker/simplememo', { state: 'open', merged_at: null }));
  assert.equal(recoveryPullRequest(revertBranch, lookup([...forkPRs, listedPR(499, null)])), undefined, 'a fork PR is never the recovery PR');
  assert.deepEqual(recoveryPullRequest(revertBranch, lookup([...forkPRs, listedPR(123, REPO)])), { number: 123, state: 'MERGED', body: checkpoint });
  assert.deepEqual(resumeRecovery(structuredClone(observed), recoveryPullRequest(revertBranch, lookup([listedPR(123, REPO)])), binding),
    { ...pending, revert_pr: 123 });
  // A PR from this repository's own branch that the monitor did not open, or
  // that targets another base, is ignored the same way: it can neither stand in
  // for the recovery PR nor, once closed, make the monitor halt as if an
  // operator had closed the real one.
  const foreignOpen = [listedPR(130, REPO, { state: 'open', merged_at: null, user: { login: 'attacker' } }),
    listedPR(129, REPO, { user: { login: 'github-actions[bot]' } }), listedPR(128, REPO, { user: null }),
    listedPR(127, REPO, { base: { ref: 'claude/other' } }), listedPR(126, REPO, { base: null })];
  assert.equal(recoveryPullRequest(revertBranch, lookup(foreignOpen)), undefined, 'only a PR the monitor account opened into main is the recovery PR');
  assert.deepEqual(recoveryPullRequest(revertBranch, lookup([...foreignOpen, listedPR(123, REPO)])), { number: 123, state: 'MERGED', body: checkpoint });
  const foreignClosed = listedPR(131, REPO, { merged_at: null, user: { login: 'attacker' } });
  assert.deepEqual(resumeRecovery(structuredClone(observed), recoveryPullRequest(revertBranch, lookup([foreignClosed, listedPR(123, REPO)])), binding),
    { ...pending, revert_pr: 123 }, 'a closed foreign PR cannot halt recovery');
  assert.equal(recoveryPullRequest(revertBranch, lookup([listedPR(124, REPO, { state: 'open', merged_at: null }), listedPR(123, REPO)])).number, 124, 'newest own PR first, as before');
  assert.equal(recoveryPullRequest(revertBranch, lookup([listedPR(123, REPO, { state: 'open', merged_at: null })])).state, 'OPEN');
  assert.throws(() => resumeRecovery(observed, recoveryPullRequest(revertBranch, lookup([listedPR(123, REPO, { merged_at: null })])), binding), /closed by an operator/);
  assert.equal(recoveryPullRequest(revertBranch, lookup([listedPR(123, REPO, { head: { ref: 'Codex/other', repo: { full_name: REPO } } })])), undefined);
  assert.equal(recoveryPullRequest(revertBranch, lookup([])), undefined);
  for (const rows of [null, {}, [{}]]) assert.throws(() => recoveryPullRequest(revertBranch, lookup(rows)), /recovery PR inventory/);
  // Re-audit 2026-10-30: PRs from the recovery branch into other bases, or by
  // other openers, can be many; 100 of them used to stop the monitor.
  const crowdPRs = Array.from({ length: 150 }, (_, i) => listedPR(600 + i, REPO,
    { state: 'open', merged_at: null, base: { ref: `other-${i}` }, user: { login: 'attacker' } }));
  const recoveryPages = [];
  assert.deepEqual(recoveryPullRequest(revertBranch, lookup([...crowdPRs, listedPR(123, REPO)], recoveryPages)),
    { number: 123, state: 'MERGED', body: checkpoint }, 'the own recovery PR behind 150 others is found');
  assert.deepEqual(recoveryPages, [1, 2]);
  assert.equal(recoveryPullRequest(revertBranch, lookup(crowdPRs)), undefined);
  assert.throws(() => recoveryPullRequest(revertBranch, () => crowdPRs.slice(0, 100)), /recovery PR inventory is not advancing/);
  assert.throws(() => recoveryPullRequest(revertBranch, lookup([listedPR(123, REPO, { state: undefined })])), /state unknown/);
  const humanObservation = { ...observed, trigger: 'workflow_dispatch', human_interventions: 1 };
  const humanPending = pendingRecovery(humanObservation, { head: p.headSha, probes: p.probes, now: p.now, trigger: 'schedule' });
  assert.equal(humanPending.human_interventions, 1);
  assert.equal(resumeRecovery(humanObservation, { ...recoveryPR, body: recoveryCheckpoint(humanObservation, humanPending) }, binding).human_interventions, 1);
  assert.throws(() => resumeRecovery(humanObservation, { ...recoveryPR,
    body: recoveryCheckpoint(humanObservation, { ...humanPending, trigger: 'schedule', human_interventions: 0 }) }, binding), /prior human involvement/);
  assert.equal(recoveryAttribution(observed, 'workflow_dispatch').human_interventions, 1);
  assert.equal(recoveryAttribution({ detected_at: observed.detected_at }, 'schedule').human_interventions, 1);
  assert.equal(recoveryAttribution(null, 'schedule').human_interventions, 0);
  assert.equal(recoveryAttribution(null, native).human_interventions, 0);
  assert.equal(recoveryAttribution(humanObservation, native).human_interventions, 1, 'native execution cannot erase earlier human involvement');
  const nativeIncident = { mode: 'production', before: { failed: true }, target_sha: p.mergeSha, detected_at: p.now,
    ...native, human_interventions: 0, state: 'recovered', revert_sha: p.headSha, validation: 'success', after: { healthy: true }, deployment_verified: true };
  assert.equal(scoreRa([], [], read('data/autonomy-score.json'), { recoveries: [nativeIncident] }).auto_revert_count, 1);
  for (const change of [{ execution_origin: null }, { human_interventions: 1 },
    { execution_origin: { ...native.execution_origin, launch_reason: 'non-ipc demand' } }]) {
    assert.equal(scoreRa([], [], read('data/autonomy-score.json'), { recoveries: [{ ...nativeIncident, ...change }] }).auto_revert_count, 0, 'unverified or manual native execution cannot score');
  }
  assert.equal(pageHealth('<title>good</title><link rel="canonical" href="https://simplememofast.com/">', 200,
    { title: 'good', canonical: 'https://simplememofast.com/' }).healthy, true);
  assert.equal(pageHealth('<title>bad</title>', 200, { title: 'good' }).healthy, false);
  // Audit 2026-11-10: a touched page missing from this checkout, or one with a relative canonical, is an
  // unknown that holds. It used to throw out of main() and stop every contract for up to 28 days.
  const probeRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-probe-test-')));
  try {
    const page = (file, canonical) => {
      fs.mkdirSync(path.dirname(path.join(probeRoot, file)), { recursive: true });
      fs.writeFileSync(path.join(probeRoot, file), `<title>live</title><link rel="canonical" href="${canonical}">`);
    };
    page('blog/relative.html', '/blog/relative');
    page('blog/live.html', 'https://simplememofast.com/blog/live');
    const noRequest = () => assert.fail('a probe without a local baseline must not reach production');
    const unknowns = await Promise.all(['blog/missing.html', 'blog/relative.html'].map(file => probe(file, { root: probeRoot, request: noRequest })));
    assert.deepEqual(unknowns, ['blog/missing.html', 'blog/relative.html'].map(file =>
      ({ path: file, known: false, healthy: false, reason: 'local_baseline_unavailable' })), 'no local baseline is an unknown, not an exception');
    const requested = [];
    const live = await probe('blog/live.html', { root: probeRoot, request: async (url, init) => {
      requested.push(url); assert.equal(init.redirect, 'error');
      return { status: 200, text: async () => fs.readFileSync(path.join(probeRoot, 'blog/live.html'), 'utf8') };
    } });
    assert.deepEqual(live, { path: 'blog/live.html', known: true, healthy: true, reason: 'title_and_canonical' }, 'a present page is still probed');
    assert.deepEqual(requested.map(url => `${url.origin}${url.pathname}:${url.searchParams.has('decision_probe')}`), ['https://simplememofast.com/blog/live:true']);
    const missing = { ...p, intent: { ...p.intent, touches: ['blog/missing.html'] }, changedAtMerge: ['blog/missing.html'], probes: unknowns.slice(0, 1) };
    assert.deepEqual(recoveryPlan(missing), { action: 'hold', reason: 'unknown_transport' }, 'an R0 contract without its page holds');
    assert.deepEqual(recoveryPlan({ ...missing, intent: { ...missing.intent, eligibility: { reversibility_class: 'R1' } } }),
      { action: 'hold', reason: 'R1_requires_recovery_evidence_and_owner_boundary' });
  } finally { fs.rmSync(probeRoot, { recursive: true }); }
  const sample = { total: 42.5, generated_jst: '2026-09-04', components: {
    vdc: { n: 2, hit: 1, points: 15 }, umr: { points: 10 }, ra: { n: 1, points: 5, detect: { hit: 1 }, recover: { hit: 0 }, auto_revert_count: 0 },
    ep: { points: 5, precision: { judged: 0 } }, tuc: { points: 7.5, per_week: 5.3, target: 7 },
  } };
  const report = renderReport('<span data-score-total>0.0</span><tr data-score="vdc"><td>VDC</td><td class="num"><b>0.0</b></td><td class="num">30</td><td>old</td></tr>', sample, {});
  assert(report.includes('data-score-total>42.5</span>'));
  assert(report.includes('<b>15.0</b>'));
  assert(report.includes('出荷2件'));
  // **手で組んだ形を渡さない。**初版は `{ judged: 19, delegated: 19 }` を渡していたが、
  // 実物の ep() が返すのは `delegated_ai` で、**公開ページの分岐は一度も配線されていなかった** ——
  // 19件すべてAIの自己評価なのに「未判定は満点として扱いません」と出続けていた
  // （2026-09-05、main の autopilot/index.html で実際に出ていた）。
  // **描画側を検査したつもりで、描画側の入力を検査していた。**実物を通す。
  const realPrecision = scoreEp([], {
    weights: { ep: 15 },
    ep: { precision_review: { accepted_modes: [], delegations: [{ mode: 'owner_delegated', reviewer: 'codex' }] } },
  }, {
    rules: { rules: [] },
    actions: { actions: Array.from({ length: 19 }, (_, i) => ({ id: `a${i}`, force_owner: 'human',
      owner_needed: i < 10, owner_needed_review: { mode: 'owner_delegated', reviewer: 'codex' } })) },
  }).precision;
  assert.equal(realPrecision.judged, 19, 'ep() の返り値が想定と違う');
  const delegatedSample = structuredClone(sample);
  delegatedSample.components.ep.precision = realPrecision;
  const delegatedReport = renderReport('<tr data-score="ep"><td>EP</td><td class="num"><b>0.0</b></td><td class="num">15</td><td>old</td></tr>', delegatedSample, {});
  assert(delegatedReport.includes('19件はオーナー委任によるAI評価'));
  assert(delegatedReport.includes('独立した人間評価ではありません'));
  const streakTemplate = 'before<!-- run-streaks:start -->stale<!-- run-streaks:end -->after';
  const shippingDays = [1, 2].map(day => ({ date_jst: `2026-09-0${day}`, outcome: 'shipped' }));
  const shippingReport = renderRunStreaks(streakTemplate, shippingDays);
  assert(shippingReport.includes('連続出荷は現在2日</b>で、'));
  assert(shippingReport.includes('2026年9月1日〜2026年9月2日'));
  const failedDays = [...shippingDays, { date_jst: '2026-09-03', outcome: 'failed' }];
  const failureReport = renderRunStreaks(shippingReport, failedDays);
  assert(failureReport.includes('連続稼働は現在<b>3</b>日で、最長も<b>3</b>日（2026年9月1日〜2026年9月3日）'));
  assert(failureReport.includes('最長も<b>3</b>日'));
  assert(failureReport.includes('連続出荷は現在0日</b>で、'));
  assert(failureReport.includes('連続出荷の最長は2日</b>（2026年9月1日〜2026年9月2日）'));
  assert(failureReport.startsWith('before') && failureReport.endsWith('after'));
  assert.equal(renderRunStreaks(failureReport, failedDays), failureReport);
  const gapReport = renderRunStreaks(streakTemplate, [...shippingDays, { date_jst: '2026-09-04', outcome: 'shipped' }]);
  assert(gapReport.includes('連続稼働は現在<b>1</b>日で、'));
  assert(gapReport.includes('最長も<b>2</b>日'));
  assert.equal(renderNoRunDays('無運転日は2日です（8月16日・17日）', [
    { date_jst: '2026-08-16', outcome: 'no_run' }, { date_jst: '2026-08-16', outcome: 'skipped_gate' },
    { date_jst: '2026-12-12', outcome: 'no_run' }, { date_jst: '2026-12-12', outcome: 'no_run' }, { date_jst: '2026-12-13', outcome: 'no_run' }]),
  '無運転日は3日です（8月16日・17日）', 'no-run days are counted by date and nothing else is rewritten');
  // The paragraph is one generated-translation unit. Its shape must not depend on
  // the values, or the first shipped (or first no_run) day has no translation.
  const shape = runs => renderRunStreaks(streakTemplate, runs).replace(/\d+/g, 'N');
  const noRunToday = [...failedDays, { date_jst: '2026-09-04', outcome: 'no_run' }];
  assert.equal(activeStreaks(noRunToday).current.days, 0, 'fixture: an active streak broken today');
  for (const runs of [failedDays, [...shippingDays, { date_jst: '2026-09-04', outcome: 'shipped' }], noRunToday]) {
    assert.equal(shape(runs), shape(shippingDays), 'streak sentences keep one shape for 0 and N days');
  }
  const emptyReport = renderRunStreaks(streakTemplate, []);
  assert(emptyReport.includes('台帳の記録はまだありません。'));
  assert(!emptyReport.includes('null') && !emptyReport.includes('2026'));
  assert.throws(() => renderRunStreaks('missing', failedDays), /missing or ambiguous/);
  assert.throws(() => renderRunStreaks(streakTemplate.repeat(2), failedDays), /missing or ambiguous/);
  // Use the real CLI and its relative imports in both fixtures. Copying all of
  // scripts/ also stages unrelated tests, build tools and local Python caches.
  const { withLocalImports, copyInto } = await import('./lib/cli-fixture.mjs');
  const monitorFiles = withLocalImports('scripts/decision-monitor.mjs');
  function initFixture(run) {
    run('init');
    // A detached repack can recreate .git/objects/pack during cleanup.
    run('config', '--local', 'maintenance.auto', 'false');
    run('config', 'user.name', 'Test');
    run('config', 'user.email', 'test@example.invalid');
  }
  // Exercise an actual reverse patch in a disposable Git repo. This is a drill, never production evidence.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-recovery-test-')));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  try {
    initFixture(g);
    // staticPath includes images (audit 2026-11-10): an incompressible image starting with NUL, about 600 KB on
    // each side, so the reverse patch is binary and larger than execFileSync's 1 MiB default buffer; and an image
    // the regression added, which the rollback deletes.
    const image = () => { const bytes = randomBytes(600 * 1024); bytes[0] = 0; return bytes; };
    const healthyImage = image(), imagePaths = ['assets/img/x.png', 'assets/img/new.png'];
    fs.mkdirSync(path.join(dir, 'assets/img'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), 'healthy\n'); fs.writeFileSync(path.join(dir, 'other.txt'), 'keep\n');
    fs.writeFileSync(path.join(dir, imagePaths[0]), healthyImage);
    g('add', '.'); g('commit', '-m', 'baseline');
    fs.writeFileSync(path.join(dir, 'index.html'), 'broken\n');
    fs.writeFileSync(path.join(dir, imagePaths[0]), image()); fs.writeFileSync(path.join(dir, imagePaths[1]), image());
    g('add', '.'); g('commit', '-m', 'regression');
    const target = g('rev-parse', 'HEAD');
    const rollbackPaths = ['index.html', ...imagePaths];
    applyRevert({ target, expected_head: target, paths: rollbackPaths }, dir);
    assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), 'healthy\n');
    assert.equal(fs.readFileSync(path.join(dir, 'other.txt'), 'utf8'), 'keep\n');
    assert(fs.readFileSync(path.join(dir, imagePaths[0])).equals(healthyImage), 'a changed image is restored byte for byte');
    assert.equal(fs.existsSync(path.join(dir, imagePaths[1])), false, 'an image the regression added is removed');
    assert.throws(() => applyRevert({ target, expected_head: '0'.repeat(40), paths: ['index.html'] }, dir));
    g('add', '.'); g('commit', '-m', 'restore');
    const restored = g('rev-parse', 'HEAD');
    const incident = { target_sha: target, execution_head: target };
    verifyRollback(incident, restored, rollbackPaths, dir);
    fs.writeFileSync(path.join(dir, 'other.txt'), 'unexpected change\n');
    g('add', '.'); g('commit', '--amend', '--no-edit');
    assert.throws(() => verifyRollback(incident, g('rev-parse', 'HEAD'), ['index.html'], dir), /declared reverse patch/);
    fs.writeFileSync(path.join(dir, 'other.txt'), 'another commit\n'); g('add', '.'); g('commit', '-m', 'change after creation');
    assert.throws(() => verifyRollback(incident, g('rev-parse', 'HEAD'), ['index.html'], dir), /changed after creation/);
    // Run the production entry point, with only GitHub replaced. It must wait
    // before reading/settling any contract when a verified publication is live.
    copyInto(dir, monitorFiles);
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data/emergency-stop.json'), JSON.stringify({ stopped: false, agents: { act: { stopped: false } } }));
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
    const adapter = `#!${process.execPath}\nconst p = ${JSON.stringify(publication)};\nconst route = process.argv.at(-1);\nlet value;\nif (route.includes('/pulls?')) value = [p];\nelse if (route.includes('/files?')) value = [{filename:'data/value-contracts.json'}];\nelse if (route.includes('/git/ref/')) value = {object:{sha:p.head.sha}};\nelse value = p;\nconsole.log(JSON.stringify(value));\n`;
    fs.writeFileSync(path.join(bin, 'gh'), adapter, { mode: 0o700 });
    g('add', '.'); g('commit', '-m', 'pending publication CLI fixture');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_EVENT_NAME: 'workflow_dispatch' };
    delete env.DECISION_MONITOR_NATIVE_TIMER;
    const output = execFileSync(process.execPath, [path.join(dir, 'scripts/decision-monitor.mjs'), '--apply'],
      { cwd: dir, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const waiting = JSON.parse(output);
    assert.equal(waiting.state, 'waiting_for_publication', 'actual monitor must use the pending publication gate');
    assert.equal(waiting.pending[0].pr, 321);
    assert.equal(g('status', '--porcelain'), '', 'waiting cannot write or fabricate an observation');
    const publicationTest = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-publication-test-')));
    const previousPath = process.env.PATH;
    try {
      const remote = path.join(publicationTest, 'remote.git');
      execFileSync('git', ['init', '--bare', remote], { stdio: 'pipe' });
      g('remote', 'add', 'origin', remote);
      const starting = g('rev-parse', 'HEAD');
      g('push', 'origin', `${starting}:refs/heads/main`);
      const second = path.join(publicationTest, 'second');
      execFileSync('git', ['clone', '-b', 'main', remote, second], { stdio: 'pipe' });
      const g2 = (...args) => execFileSync('git', args, { cwd: second, encoding: 'utf8', stdio: 'pipe' }).trim();
      g2('config', 'user.name', 'Second fixture'); g2('config', 'user.email', 'test@example.invalid');
      fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nconsole.log('https://github.com/${REPO}/pull/322');\n`);
      process.env.PATH = `${bin}:${previousPath}`;
      const branch = observationBranch(starting);
      assert.equal(branch, `Codex/decision-observe-${starting.slice(0, 16)}`, 'both clocks use the same starting-commit branch');
      fs.writeFileSync(path.join(dir, 'other.txt'), 'first clock observation\n');
      assert.equal(publish(['other.txt'], branch, 'first clock fixture', starting, '', dir).number, 322);
      const published = g('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(second, 'other.txt'), 'second clock observation\n');
      assert.throws(() => publish(['other.txt'], observationBranch(starting), 'second clock fixture', starting, '', second), /branch already exists/);
      assert.equal(g2('ls-remote', '--heads', 'origin', branch).split(/\s+/)[0], published, 'a second clock cannot replace the first clock publication');
      assert.equal(g2('rev-parse', 'HEAD'), starting, 'waiting does not create a second commit');
    } finally {
      process.env.PATH = previousPath;
      fs.rmSync(publicationTest, { recursive: true });
    }
  } finally { fs.rmSync(dir, { recursive: true }); }
  // The checkout leaves old file contents out; a publication completes them in one request, and only then.
  const history = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-history-test-')));
  try {
    const at = where => (...a) => execFileSync('git', a, { cwd: path.join(history, where), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const source = at('source');
    fs.mkdirSync(path.join(history, 'source'));
    source('init', '-b', 'main'); source('config', 'user.name', 'Test'); source('config', 'user.email', 'test@example.invalid');
    source('config', 'uploadpack.allowFilter', 'true');
    for (const text of ['first', 'second', 'third']) {
      fs.writeFileSync(path.join(history, 'source/page.html'), text);
      source('add', '-A'); source('commit', '-m', text);
    }
    const url = `file://${path.join(history, 'source')}`;
    // The workflow's own step, after a checkout of the current files alone.
    const step = fs.readFileSync(path.join(ROOT, '.github/workflows/decision-monitor.yml'), 'utf8')
      .match(/- name: Add the commit history.*\n {8}run: \|\n((?: {10}.*\n)+)/)[1].replace(/^ {10}/gm, '');
    execFileSync('git', ['clone', '-q', '--depth=1', url, path.join(history, 'partial')], { stdio: 'pipe' });
    execFileSync('bash', ['-e', '-c', step], { cwd: path.join(history, 'partial'), stdio: 'pipe' });
    assert.equal(at('partial')('rev-list', '--count', 'HEAD'), '3', 'the workflow must bring every commit');
    execFileSync('git', ['clone', '-q', url, path.join(history, 'full')], { stdio: 'pipe' });
    const missing = where => at(where)('rev-list', '--objects', '--missing=print', 'HEAD').split('\n').filter(line => line.startsWith('?')).length;
    assert.equal(missing('partial'), 2, 'the fixture must lack the two old versions');
    assert.equal(completeHistory(path.join(history, 'partial')), true);
    assert.equal(missing('partial'), 0, 'one request brings every old version');
    at('partial')('remote', 'set-url', 'origin', path.join(history, 'gone'));
    assert.throws(() => completeHistory(path.join(history, 'partial')), /gone/, 'an incomplete history must stop the publication');
    at('full')('remote', 'set-url', 'origin', path.join(history, 'gone'));
    assert.equal(completeHistory(path.join(history, 'full')), false, 'a full clone asks GitHub for nothing');
  } finally { fs.rmSync(history, { recursive: true }); }
  // Audit 2026-11-10: ledger values reach git only as commit SHAs. --check holds the recovery ledger to the
  // shapes the monitor writes; fields absent at an earlier state are fine.
  const sha = ch => ch.repeat(40);
  const observing = { contract_id: 'x', state: 'observing', head_sha: sha('b'), target_sha: sha('a'), probes: [] };
  const recovered = { ...observing, state: 'recovered', execution_head: sha('b'), revert_pr: 12, revert_sha: sha('c') };
  assert.deepEqual(recoveryLedgerProblems({ incidents: [] }), []);
  assert.deepEqual(recoveryLedgerProblems({ incidents: [observing, recovered] }), [], 'the shapes the monitor writes pass');
  assert.deepEqual(recoveryLedgerProblems({ incidents: [{ ...recovered, execution_head: '--output=x', revert_pr: 0 }, null] }),
    ['incident 0: execution_head is not a commit SHA', 'incident 0: revert_pr is not a pull request number', 'incident 1: not an object']);
  assert.deepEqual(recoveryLedgerProblems({ incidents: [{ ...observing, target_sha: null, head_sha: 'main' }] }),
    ['incident 0: target_sha is not a commit SHA', 'incident 0: head_sha is not a commit SHA']);
  assert.deepEqual(recoveryLedgerProblems({}), ['incidents must be a list']);
  // The production entry point (dry run, GitHub replaced) over ledgers that carry option-shaped values.
  const shapes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-ledger-shape-test-')));
  try {
    const sg = (...a) => execFileSync('git', a, { cwd: shapes, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const put = (file, value) => { fs.mkdirSync(path.dirname(path.join(shapes, file)), { recursive: true }); fs.writeFileSync(path.join(shapes, file), JSON.stringify(value, null, 2) + '\n'); };
    copyInto(shapes, monitorFiles);
    const metric = { id: 'shipping_day_rate', tier: 'A', approved_by: 'test-owner', approved_at: '2026-08-01', direction: 'up',
      null_model: { kind: 'trailing_median', window_days: 3 } };
    const intent = { id: 'shape-test', run_id: 'shape-run', metric: metric.id, created_at: '2026-09-04T00:00:00.000Z', metric_policy_hash: hash(metric),
      horizon_days: 1, baseline: 0, null_model: { kind: 'trailing_median', value: 0 }, predicted_delta: .1, p: .8, rank_gap: .1,
      counterfactual: { id: 'runner-up', reason: 'Independent candidate comparison' },
      eligibility: { criteria: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(k => [k, { result: 'pass' }])), reversibility_class: 'R0' },
      touches: ['index.html'], max_changed_lines: 100, max_binary_bytes: 0, predicted_usd: 0 };
    assert.deepEqual(contractProblems(intent, { metrics: [metric] }), [], 'fixture: a valid declaration');
    put('data/emergency-stop.json', { stopped: false, agents: { act: { stopped: false } } });
    put('data/value-metrics.json', { metrics: [metric] });
    put('data/autopilot-runs.json', { runs: [{ run_id: intent.run_id, date_jst: '2026-09-04', outcome: 'shipped', lane: 'A', action: 'refresh', pr: 7 }] });
    put('data/autopilot-cost.json', { runs: [] });
    put('data/decision-review.json', { selections: [] });
    put(`data/decision-intents/${intent.id}.json`, intent);
    const bin = path.join(shapes, 'bin'); fs.mkdirSync(bin);
    // gh answers only the routes a test names (SHAPE_GH: route fragment -> JSON); any other call fails the run.
    fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nconst route = process.argv.at(-1);\n`
      + `for (const [part, value] of Object.entries(JSON.parse(process.env.SHAPE_GH))) if (route.includes(part)) { console.log(JSON.stringify(value)); process.exit(0); }\n`
      + `console.error('unexpected gh route: ' + route); process.exit(1);\n`, { mode: 0o700 });
    const monitor = (ledgers, replies = {}, args = []) => {
      put('data/value-contracts.json', { contracts: [{ id: intent.id, run_id: intent.run_id, horizon_days: 1, intent,
        delivery: { verified: true, intent_hash: hash(intent), merge_sha: sha('a'), deployed_at: new Date().toISOString(), pr: 7, ...ledgers.delivery } }] });
      put('data/decision-recovery.json', { incidents: ledgers.incidents ?? [] });
      sg('add', '-A'); sg('commit', '-q', '--allow-empty', '-m', 'ledger shape fixture');
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_EVENT_NAME: 'workflow_dispatch', SHAPE_GH: JSON.stringify(replies) };
      delete env.DECISION_MONITOR_NATIVE_TIMER;
      try {
        return { code: 0, stdout: execFileSync(process.execPath, [path.join(shapes, 'scripts/decision-monitor.mjs'), ...args], { cwd: shapes, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) };
      } catch (error) { return { code: error.status, stdout: error.stdout, stderr: error.stderr }; }
    };
    initFixture(sg);
    // (1) data/value-contracts.json: a merge SHA shaped like a git option is a warning (the run is red, nothing is
    // saved), never a git argument. Unfixed, git diff took it as --output and wrote this file.
    const written = path.join(shapes, 'written-by-git');
    const optionMerge = monitor({ delivery: { merge_sha: `--output=${written}` } });
    assert.equal(fs.existsSync(written), false, 'a ledger value must not reach git as an option');
    assert.equal(optionMerge.code, 1);
    assert.deepEqual(JSON.parse(optionMerge.stdout).warnings, [{ id: intent.id, reasons: ['invalid delivery merge_sha'] }]);
    assert.match(optionMerge.stderr, /invalid declarations require attention/);
    // (2) data/decision-recovery.json: a rollback execution head of the wrong shape stops before git fetch.
    const pending = { contract_id: intent.id, state: 'revert_pending', mode: 'production', target_sha: sha('a'), head_sha: sha('d'),
      execution_head: '--upload-pack=not-a-commit', revert_pr: 8 };
    const replies = { 'pulls/8': { number: 8, merged: true, merge_commit_sha: sha('b'), head: { sha: sha('c') } },
      '/check-runs': { total_count: 1, check_runs: [{ id: 1, name: 'Cloudflare Pages', head_sha: sha('b'), conclusion: 'success' }] } };
    const optionHead = monitor({ incidents: [pending] }, replies);
    assert.equal(optionHead.code, 1);
    assert.equal(optionHead.stderr.trim(), 'rollback commits required', 'the shape check precedes git fetch');
    // (3) The actual --check reads the same ledger.
    const check = monitor({ incidents: [pending] }, {}, ['--check']);
    assert.equal(check.code, 1);
    assert.match(check.stderr, /incident 0: execution_head is not a commit SHA/);
    assert.equal(monitor({ incidents: [{ ...pending, execution_head: sha('d') }] }, {}, ['--check']).code, 0);
  } finally { fs.rmSync(shapes, { recursive: true }); }
  console.log('decision-monitor: repeated probes, safe scope, stop, stale HEAD, and real Git recovery drill passed');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) selftest().catch(e => { console.error(e); process.exitCode = 1; });
  else if (process.argv.includes('--publish-report')) publishReport().then(() => console.log('Public operating report synchronized.')).catch(e => { console.error(e.message); process.exitCode = 1; });
  else if (process.argv.includes('--check')) {
    const problems = recoveryLedgerProblems(read('data/decision-recovery.json'));
    if (problems.length) { console.error(`decision recovery ledger:\n${problems.join('\n')}`); process.exitCode = 1; }
    else console.log('decision recovery ledger OK');
  } else main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
