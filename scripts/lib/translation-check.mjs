// The translation check SEO Validation runs (build_site_translations.py --check), for the Autopilot before a PR exists.
//
// The session translates the public pages it edits (prompt step 4); the publish job does not translate, and its record
// step fails when the generators would rewrite a page outside the record paths. On 2026-10-27 (run 40433175978) a
// refresh day changed eight text units of a translated page without translations: the publish job opened the PR, the
// record step stopped on "8 incomplete translations", and the PR stayed red without its run row. decision-ci
// --verify-local (the session) and verifyHandoff (the publish job, with trusted code) now run the same check first.

import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism, totalmem } from 'node:os';
import { LEDGER, LEDGER_ADDED_ONLY } from './autopilot-paths.mjs';

/**
 * Whether a change set needs the check. The builder reads more than pages and data/i18n/: the scripts named in
 * data/i18n/dynamic-text.json, the diagrams in data/i18n/diagrams.json, reference data under assets/ (2026-10-27
 * review: an SVG, a JS file and a JSON file each made --check fail while a pages-only trigger skipped it). So every
 * change runs it except a day that only writes the run ledgers and declarations (status, runs, cost, LOG, intents).
 */
export function needsTranslationCheck(paths) {
  return (paths ?? []).some(file => !(LEDGER.includes(file) || LEDGER_ADDED_ONLY.some(re => re.test(file))));
}

/**
 * null when --check passed, else a reason code. The codes come from fixed lines of the trusted script, never from the
 * pages (nothing model-written reaches a log through here). 'unchecked': the check did not finish (error, time-out).
 */
export function translationsVerdict({ status, stdout = '', stderr = '', error = null } = {}) {
  if (error || status === null || status === undefined) return 'unchecked';
  if (status === 0) return null;
  if (/ incomplete translations; no HTML written\./.test(String(stderr))) return 'incomplete';
  if (/ untranslated dates; no HTML written\./.test(String(stderr))) return 'dates';
  if (/^Public page is absent from the translation registry: /m.test(String(stderr))) return 'unregistered';
  if (/^\d+ translations; [1-9]\d* stale$/m.test(String(stdout))) return 'stale';
  return 'failed';
}

// The check reads model-written data: no token, and no file a step reads back as workflow commands.
const CHILD_ENV_DROP = /TOKEN|SECRET|PASSWORD|CREDENTIAL|^ACTIONS_|^GITHUB_(?:ENV|OUTPUT|PATH|STATE|STEP_SUMMARY)$/i;

// -E -s ignores PYTHON* variables and the user site, as the record step runs it.
const CHECK = ['-E', '-s', 'scripts/build_site_translations.py', '--check'];

function checkOptions(cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !CHILD_ENV_DROP.test(key)));
  return { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 9 * 60_000, env };
}

// The trusted publish job keeps its single process and nine-minute budget, leaving time for the record step.
export function runTranslationCheck(cwd, runner = spawnSync) {
  return translationsVerdict(runner('python3', [...CHECK], checkOptions(cwd)));
}

// -E selects one process in site_build_lib/parallel.py. Only the local CLI opts into the builder's ordered
// process pool. Allow a GiB per worker (catalogs alone take about 300 MB), reserving one for the parent.
export function localTranslationJobs({
  platform = process.platform, env = process.env, cpus = availableParallelism(),
  memory = Math.min(totalmem(), process.constrainedMemory() || Infinity),
} = {}) {
  if (!['darwin', 'linux'].includes(platform) || env.CI || env.GITHUB_ACTIONS) return 1;
  return Math.max(1, Math.min(6, cpus, Math.floor(memory / 2 ** 30) - 1));
}

// How long the local pool may wait for another command's pool first (LONGEST_WAIT in site_build_lib/one_pool.py).
const TURN = 15 * 60_000;

// spawnSync's timeout terminates only the interpreter. A worker that inherited its pipes could keep the
// caller waiting. Give the local pool its own POSIX process group and cancel the whole group on interruption.
export async function runLocalTranslationCheck(cwd, resources) {
  const jobs = localTranslationJobs(resources);
  if (jobs === 1) return runTranslationCheck(cwd);
  const { env, timeout, maxBuffer } = checkOptions(cwd);
  return new Promise(resolve => {
    const child = spawn('python3', [...CHECK, '--jobs', String(jobs)], {
      cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let cancelled = false;
    function cancel() {
      if (cancelled) return;
      cancelled = true;
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    }
    const timer = setTimeout(cancel, timeout + TURN);
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'];
    for (const event of signals) process.once(event, cancel);
    child.once('error', cancel);
    function collect(stream) {
      const chunks = [];
      let size = 0;
      stream.on('error', cancel);
      stream.on('data', chunk => {
        size += chunk.length;
        if (size > maxBuffer) cancel();
        else if (!cancelled) chunks.push(chunk);
      });
      return () => Buffer.concat(chunks).toString('utf8');
    }
    const stdout = collect(child.stdout), stderr = collect(child.stderr);
    child.once('close', status => {
      clearTimeout(timer);
      for (const event of signals) process.off(event, cancel);
      resolve(cancelled ? 'unchecked' : translationsVerdict({ status, stdout: stdout(), stderr: stderr() }));
    });
  });
}
