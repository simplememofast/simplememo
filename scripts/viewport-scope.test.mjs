// When may a pull request skip the rendering? Real git merges, no network. Run through viewport-workflow.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { notRendered, unchangedBase } from './lib/viewport-scope.mjs';
import { MARKER } from './lib/viewport-health.mjs';
import { misfiled, serve } from './check-viewport-overflow.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
process.env.GIT_CONFIG_GLOBAL = '/dev/null'; // the developer's global git config must not shape the result

test('only ledgers, documents and analysis code count as not rendered', () => {
  for (const file of ['data/autopilot-runs.json', 'data/i18n/code/ar.json', 'docs/obsidian/AUTOPILOT_LOG.md',
    'growth/data/gsc/2026-12-22/queries.json', 'growth/lib/company.mjs', 'growth/queries/web-to-app.sql']) {
    assert.equal(notRendered(file), true, file);
  }
  for (const file of ['index.html', 'data/voice-shift/index.html', 'docs/press-release-next-media/preview.html',
    'docs/press-release-next-media/hero-branded-20260908.png', 'docs/x.js', 'data/x.css', 'data/x.json.html', 'data/x\n.json',
    'assets/data/x.json', 'admin/reddit/drafts.json', 'js/lang.js', 'robots.txt', 'data.json', 'data', 'package.json',
    '.github/node-version', '.github/workflows/viewport-full-report.yml', 'scripts/viewport-scope.mjs',
    'scripts/perf/search-css-profiles.json', undefined]) {
    assert.equal(notRendered(file), false, String(file));
  }
});

test('the measurement and this decision use no file that counts as not rendered', () => {
  const modules = new Set(['scripts/check-viewport-overflow.mjs', 'scripts/viewport-scope.mjs']);
  for (const file of modules) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    // Three spellings of a path: 'data/x.json', path.join(ROOT, 'data', 'x.json') and `${ROOT}/data/x.json`.
    assert.doesNotMatch(source, /['"`][./]*(?:data|docs|growth)\/|,\s*['"`](?:data|docs|growth)['"`]|\}\/(?:data|docs|growth)\//,
      `${file} reads a folder of the list`);
    for (const [, target] of source.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      modules.add(path.posix.join(path.posix.dirname(file), target));
    }
  }
  assert.ok(modules.has('scripts/lib/webkit-driver.mjs') && modules.has('scripts/perf/inline_styles.mjs'), 'the imports were followed');
  assert.deepEqual([...modules].filter(notRendered), []);
});

test('a full measurement notices a page that requests a file from the list, also before the file exists', async t => {
  const { srv, port } = await serve(ROOT);
  t.after(() => srv.close());
  for (const route of ['/robots.txt', '/data/routine-runs.json?v=1', '/docs//not-yet.json']) {
    await (await fetch(`http://127.0.0.1:${port}${route}`)).text();
  }
  assert.deepEqual([...misfiled], ['data/routine-runs.json', 'docs/not-yet.json']);
  const source = fs.readFileSync(path.join(ROOT, 'scripts/check-viewport-overflow.mjs'), 'utf8');
  const counted = source.search(/for \(const f of misfiled\) \{\s+staticResult\.problems\.push\(/);
  assert.ok(counted > 0 && counted < source.indexOf('console.log(MARKER'), 'the report counts them');
});

/** A repository, and `pull(change)`: HEAD becomes the merge of a pull request into main, as actions/checkout leaves it. */
function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'viewport-scope-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, text = 'changed\n') => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'fixture'); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Local Test Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  for (const file of ['index.html', 'assets/site.css', 'data/runs.json', 'docs/log.md']) write(file, `${file}\n`.repeat(9));
  const first = commit();
  const pull = change => {
    git('checkout', '-q', '-B', 'pull', first);
    change();
    const head = commit();
    git('checkout', '-q', '--detach', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', head);
    return head;
  };
  return { repo, git, write, commit, pull, first };
}

test('a merge is skipped only if every file it changes is on the list, by both names of a rename', t => {
  const { repo, git, write, pull, first } = fixture(t);
  const cases = [
    [first, 'ledger and document', () => { write('data/runs.json'); write('docs/new.md'); }],
    [first, 'deleted ledger', () => git('rm', '-q', 'data/runs.json')],
    [null, 'ledger and page', () => { write('data/runs.json'); write('index.html'); }],
    [null, 'deleted page', () => git('rm', '-q', 'index.html')],
    [null, 'asset renamed to a document', () => git('mv', 'assets/site.css', 'docs/site.md')],
    [null, 'document renamed to a page', () => git('mv', 'docs/log.md', 'docs/log.html')],
    [null, 'mode of a page', () => fs.chmodSync(path.join(repo, 'index.html'), 0o755)],
    [null, 'nothing at all', () => {}],
  ];
  for (const [expected, name, change] of cases) assert.equal(unchangedBase({ repo, head: pull(change) }), expected, name);
});

test('the comparison is with the base of the merge, not with an older main or another commit', t => {
  const { repo, git, write, commit, pull, first } = fixture(t);
  git('checkout', '-q', 'main');
  write('index.html');
  const moved = commit();
  const head = pull(() => write('data/runs.json'));
  assert.match(git('diff', '--name-only', first, 'HEAD'), /^index\.html$/m, 'the older main differs by a page');
  assert.equal(unchangedBase({ repo, head }), moved);
  assert.equal(unchangedBase({ repo, head: first }), null, 'the merge of another head');
  git('checkout', '-q', head);
  for (const other of [head, first, '', undefined]) assert.equal(unchangedBase({ repo, head: other }), null, 'not a merge');
});

/** The step itself: what it hands to the measurement step, and what it prints. */
function step(repo, head) {
  const output = path.join(repo, '.git/output');
  fs.writeFileSync(output, '');
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/viewport-scope.mjs')],
    { cwd: repo, encoding: 'utf8', env: { ...process.env, PR_HEAD: head, GITHUB_OUTPUT: output } });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, new RegExp(`^${MARKER}`, 'm'), 'only the measurement step prints the marker');
  return { output: fs.readFileSync(output, 'utf8'), stdout: run.stdout };
}

test('a shallow checkout fetches the base by its id; without it every page is rendered', t => {
  const { repo, git, write, pull, first } = fixture(t);
  const line = `unchanged=${MARKER}${JSON.stringify({ version: 1, unchanged_from: first })}\n`;
  const ledger = pull(() => write('data/runs.json'));
  assert.equal(step(repo, ledger).output, line);
  const clone = `${repo}/.git/clone`;
  const shallow = () => {
    fs.rmSync(clone, { recursive: true, force: true });
    git('branch', '-f', 'merge', 'HEAD');
    git('clone', '-q', '--depth=1', '--branch=merge', pathToFileURL(repo).href, clone);
    assert.equal(git('-C', clone, 'log', '-1', '--format=%P'), '', 'git log hides the parents here');
  };
  shallow();
  git('-C', clone, 'config', 'remote.origin.url', pathToFileURL(`${repo}-gone`).href);
  const failed = step(clone, ledger);
  assert.equal(failed.output, '');
  assert.match(failed.stdout, /comparison with the base failed[\s\S]*Every page is rendered/);
  git('-C', clone, 'config', 'remote.origin.url', pathToFileURL(repo).href);
  assert.equal(step(clone, ledger).output, line);
  const page = pull(() => write('index.html'));
  shallow();
  assert.deepEqual(step(clone, page), { output: '', stdout: 'Every page is rendered.\n' });
});
