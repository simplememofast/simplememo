#!/usr/bin/env node
// Decides whether this main run reads every pinned public asset (full-public-assets-readback.mjs --live).
// That takes six minutes, and the answer changes only with the inputs named here or with something outside the
// repository. So main reads them on its first run of each UTC day, after a changed input for an hour and on at
// least two commits, and after a run that did not end green. Only in the remaining runs does this write skip=true.
//
// GitHub's own list of this workflow's runs is the memory; a workflow_run may not write to the Actions cache.
// A green run of today with the same inputs is enough, because this file and the workflow are inputs as well:
// that run followed the same rule, so it read every file or relied on an earlier run that did.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const MANIFEST = 'data/full-public-assets-manifest.json';
const CHECKER = [MANIFEST, 'scripts/full-public-assets-readback.mjs', 'scripts/full-public-assets-due.mjs',
  '.github/workflows/gsc-indexing.yml', '.github/node-version'];

/** Can a change of this file alter how a pinned URL is answered, or how the answer is judged? */
export function inputFilter({ entries, secondaryHtml = [] }) {
  const named = new Set([...CHECKER, ...entries.map((e) => e.path.slice(1)), ...secondaryHtml.map((e) => e.sourceFile)]);
  return (file) => named.has(file) || /^functions\/|^_|(?:^|\/)\.gitattributes$/.test(file)
    || (!file.includes('/') && !/\.(?:html|ico|md|txt|xml)$/.test(file)); // other root files may configure the hosting
}

/** runs: GitHub's list, newest first. changedInput(sha): an input that differs from that commit, or undefined. */
export function decide(runs, today, changedInput) {
  const read = (because) => ({ read: true, because });
  const mainRuns = runs.filter((r) => ['workflow_run', 'push'].includes(r.event));
  // A run whose job never ran (skipped) has checked nothing, but it shows which commit main was at.
  const last = mainRuns.find((r) => r.status === 'completed' && r.conclusion !== 'skipped');
  if (last?.run_started_at.slice(0, 10) !== today) return read(`no run that started on ${today} (UTC) has finished yet`);
  // A merge can go live late (in December 2026 after 32 minutes at most), or only with the next one. So the run on
  // the commit before has to fit as well, and every run back to the first that started an hour before the last one:
  // then a commit with these inputs was live when the files were read.
  const older = mainRuns.slice(mainRuns.indexOf(last));
  const before = older.find((r) => r.head_sha !== last.head_sha);
  if (!before) return read('no run on an earlier commit is known since yesterday');
  const hourBefore = Date.parse(last.run_started_at) - 3_600_000;
  const settled = older.findIndex((r) => Date.parse(r.run_started_at) <= hourBefore);
  for (const r of settled < 0 ? older : older.slice(0, settled + 1)) {
    const file = changedInput(r.head_sha);
    if (file) return read(`${file} is not the same as in run ${r.id} (${r.head_sha})`);
  }
  // Runs overlap. The last one knew how every run had ended that was over before it started. A run that was
  // still going then, or is going now, has to fit by itself.
  for (const r of mainRuns.filter((r) => r === before || !(r.status === 'completed' && r.updated_at < last.run_started_at))) {
    if (r.status === 'completed' && !['success', 'skipped'].includes(r.conclusion)) return read(`run ${r.id} ended as ${r.conclusion}`);
    if (r.run_attempt !== 1) return read(`run ${r.id} was started again by hand and checks out its old commit`);
    const file = changedInput(r.head_sha);
    if (file) return read(`${file} is not the same as in run ${r.id} (${r.head_sha})`);
  }
  return { read: false, because: `run ${last.id} of today (${last.run_started_at}) ended green with the same inputs` };
}

const sh = (command, args) => execFileSync(command, args,
  { encoding: 'utf8', timeout: 20_000, maxBuffer: 16 * 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe'] });

/** Runs since yesterday: an older one is over long before a run of today starts. */
function listRuns(now) {
  const since = new Date(now - 86_400_000).toISOString().slice(0, 10);
  return sh('gh', ['api', '--paginate',
    `repos/simplememofast/simplememo/actions/workflows/gsc-indexing.yml/runs?branch=main&created=%3E%3D${since}&per_page=100`,
    '--jq', '.workflow_runs[] | {id, event, status, conclusion, head_sha, run_attempt, run_started_at, updated_at}',
  ]).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** Fetches the trees of that commit, not the files. Each commit is compared once. */
const compared = new Map();
function changedInput(sha) {
  if (!compared.has(sha)) compared.set(sha, compare(sha));
  return compared.get(sha);
}
function compare(sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('a run without a commit id');
  if (sha === sh('git', ['rev-parse', 'HEAD']).trim()) return undefined;
  sh('git', ['fetch', '--quiet', '--depth=1', '--filter=blob:none', 'origin', sha]);
  return sh('git', ['diff-tree', '-r', '-z', '--no-renames', '--name-only', sha, 'HEAD']).split('\0').filter(Boolean)
    .find(inputFilter(JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))));
}

function main() {
  let result;
  try {
    const now = Date.now();
    result = process.env.GITHUB_RUN_ATTEMPT !== '1' ? { read: true, because: 'this run was started again by hand' }
      : decide(listRuns(now), new Date(now).toISOString().slice(0, 10), changedInput);
  } catch (error) { // whatever is not known is read
    result = { read: true, because: `the earlier runs could not be compared (${error.message.trim().replace(/\s*\n\s*/g, ' / ')})` };
  }
  if (result.read) return console.log(`The pinned public assets are read in this run: ${result.because}.`);
  console.log(`NOT READ: this run does not request the pinned public assets and says nothing about them.
Reason: ${result.because}. That run read them all, or relied on an earlier run of today that did.
To read them now, re-run this job.`);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'skip=true\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
