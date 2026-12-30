import './admin-retirement.test.mjs';
// Exercise the real publishing shell with synthetic, network-isolated commands.
import './autopilot-act-publish.test.mjs';
import './autopilot-act-reconcile.test.mjs';
import './autopilot-act-prepare.test.mjs';
import './feature-review.test.mjs';
import './lib/preflight.test.mjs';
import './lib/refactor-behavior.test.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { extractCommands, auditExtraction } from './preflight.mjs';
import { makeMirror, runChecks } from './lib/preflight-runner.mjs';
import { run } from './lib/selftest.mjs';

// A failed regression must never fall through to a real external request.
globalThis.fetch = async () => { throw new Error('Network access is disabled in these tests'); };

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
test('workflow extraction preserves inline/block order and deduplicates commands', () => {
  const yaml = `
steps:
  - run: node scripts/a.mjs --check
  - run: |
      node growth/scripts/b.mjs --selftest
      node scripts/a.mjs --check
      node scripts/a.mjs --selftest
  - run: node scripts/refactor.test.mjs
`;
  assert.deepEqual(extractCommands(yaml), [
    { runner: 'node', script: 'scripts/a.mjs', args: ['--check'] },
    { runner: 'node', script: 'growth/scripts/b.mjs', args: ['--selftest'] },
    { runner: 'node', script: 'scripts/a.mjs', args: ['--selftest'] },
    { runner: 'node', script: 'scripts/refactor.test.mjs', args: [] },
  ]);
  assert.equal(auditExtraction(yaml).taken, 5);
});

test('unsupported commands are reported and never partially executed', () => {
  const groups = {
    composed: ['node scripts/a.mjs && echo yes', 'node scripts/a.mjs > result'],
    variable: ['node scripts/a.mjs $filter', 'node scripts/a.mjs $(pwd)', 'node scripts/a.mjs `pwd`'],
    out_of_scope: ['npx playwright test'],
    unknown: ['node scripts/a.mjs.bak', 'node scripts/a.mjs "two words"',
      'node scripts/a.mjs # comment', 'node --test tools/refactor.test.mjs'],
  };
  for (const [kind, lines] of Object.entries(groups)) {
    for (const line of lines) {
      for (const prefix of ['', 'run: ', '- run: ']) {
        assert.deepEqual(extractCommands(prefix + line), [], line);
        assert.deepEqual(auditExtraction(prefix + line).dropped[kind], [line], line);
      }
    }
  }
});

// Every session loads CLAUDE.md in full, so it holds only the rules that apply today.
// History and measurements belong in docs/ops/ and docs/perf/ (it had grown to 57 KB by 2026-12-22).
test('CLAUDE.md stays within 16 KB, keeps the headings other files cite and links to real files', () => {
  const text = read('CLAUDE.md');
  const size = Buffer.byteLength(text);
  assert.ok(size <= 16 * 1024, `CLAUDE.md is ${size} bytes (limit 16384). Move history to docs/ops/ or docs/perf/ and link it`);
  // auto-merge.yml, AUTOPILOT_RUNBOOK.md, devlog-syndication.mjs, routine-ci-scope.md and requirements-fonts.txt cite these.
  const headings = text.split('\n').filter((line) => line.startsWith('#')).join('\n');
  for (const cited of ['自動マージの挙動', '対外的な名乗り', '新しい種類の対外送信は、錠前ができるまで始めない',
    '/autopilot/ の自律スコアは日付で動く', 'Homepage performance assets']) {
    assert.ok(headings.includes(cited), `CLAUDE.md no longer has the cited heading: ${cited}`);
  }
  assert.ok(text.includes('反証条件'), 'auto-merge.yml cites the falsification condition');
  const paths = [...text.matchAll(/`((?:docs|scripts|data|\.github)\/[\w./-]+\.(?:md|m?js|py|json|yml|txt))`/g)].map((m) => m[1]);
  assert.ok(paths.length >= 10, 'path extraction found too little');
  assert.deepEqual(paths.filter((rel) => !fs.existsSync(path.join(ROOT, rel))), []);
});

// docs/SECURITY_PROMISES.md says where each promise is kept and what guards it. A moved or renamed file
// would leave the next editor unable to find the guard, so the table is checked against the code.
test('SECURITY_PROMISES.md points at real files and names, and only at guards that CI runs', () => {
  const text = read('docs/SECURITY_PROMISES.md');
  // What SEO Validation runs: the scripts it names, and the test files those import.
  const named = [...read('.github/workflows/seo-check.yml').matchAll(/scripts\/[\w./-]+\.m?js/g)].map((m) => m[0]);
  const imported = named.filter((file) => file.endsWith('.test.mjs'))
    .flatMap((file) => [...read(file).matchAll(/^import '\.\/([\w.-]+)';/gm)].map((m) => 'scripts/' + m[1]));
  const ci = new Set([...named, ...imported]);
  const rows = text.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| 約束')).map((line) => line.slice(2, -2).split(' | '));
  assert.ok(rows.length >= 14, 'the table was read');
  const links = (cell) => [...cell.matchAll(/\[[^\]]+\]\((\.\.\/[^)#]+)\)(?: の `([^`]+)`(?: と `([^`]+)`)?)?/g)]
    .map(([, target, ...names]) => ({ file: path.posix.join('docs', target), names: names.filter(Boolean) }));
  for (const row of rows) {
    assert.equal(row.length, 3, row[0]);
    const guards = links(row[2]);
    assert.ok(guards.length > 0, `${row[0]}: 見張りが無い`);
    for (const { file } of guards) assert.ok(ci.has(file), `${file}: SEO Validation で回っていない`);
    for (const { file, names } of [...links(row[1]), ...guards]) {
      assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} が無い。移した先に直す`);
      for (const name of names) assert.ok(read(file).includes(name), `${file} に ${name} が無い`);
    }
  }
  assert.equal(fs.readlinkSync(path.join(ROOT, 'AGENTS.md')), 'CLAUDE.md', 'AGENTS.md is a link, not a copy');
});

test('page search returns short literal excerpts from authored languages only', (t) => {
  const { root } = fixture(t);
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const name of ['search_pages.py', 'localization_registry.py']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', name), path.join(root, 'scripts', name));
  }
  const locales = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'es', 'pt-BR', 'id', 'ar', 'tr'];
  const pages = Object.fromEntries(locales.map(lang => [lang, lang + '.html']));
  const existing = { ja: pages.ja, en: pages.en };
  fs.mkdirSync(path.join(root, 'data/i18n'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/i18n/pages.json'), JSON.stringify({
    version: 1, locales, pages: [{ source: pages.ja, sourceLocale: 'ja', existing, pages }],
  }));
  const query = '[保存].*';
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
  write(pages.ja, 'line one\n' + '前'.repeat(500) + query + '後'.repeat(500) + '\n' + query);
  write(pages.en, query);
  write(pages.es, query);
  const run = (...args) => spawnSync('python3', ['scripts/search_pages.py', ...args], { cwd: root, encoding: 'utf8' });
  const result = run('--limit', '0', query);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `ja.html:2: ${'前'.repeat(40)}${query}${'後'.repeat(40)}\nen.html:1: ${query}\n`);
  assert.match(run('--limit', '1', query).stderr, /--limit 0/);
  assert.equal(run('--locale', 'en', query).stdout, `en.html:1: ${query}\n`);
  assert.equal(run('--locale', 'es', query).status, 1);
  assert.equal(run('missing').status, 1);
  assert.equal(run('').status, 2);
  fs.unlinkSync(path.join(root, pages.ja));
  assert.equal(run(query).status, 2);
  fs.symlinkSync(pages.es, path.join(root, pages.ja));
  assert.equal(run(query).status, 2);
});

test('empty input does not produce checks', () => {
  for (const input of [null, undefined, '', '# node scripts/a.mjs']) {
    assert.deepEqual(extractCommands(input), []);
    assert.equal(auditExtraction(input).taken, 0);
  }
});

test('analysis CLI delivers complete JSON to a pipe before exiting', () => {
  const result = spawnSync(process.execPath, ['growth/scripts/analyze.mjs', '--json'], {
    cwd: ROOT, encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(typeof parsed.snapshot, 'string');
  assert.ok(Array.isArray(parsed.unanswered));
  assert.ok(Array.isArray(parsed.opportunities));
});

for (const args of [['--only'], ['--only', '--list'], ['--only', 'no-such-refactor-check'], ['--unknown']]) {
  test(`preflight CLI rejects ${args.join(' ')}`, () => {
    const result = spawnSync(process.execPath, ['scripts/preflight.mjs', ...args], {
      cwd: ROOT, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.doesNotMatch(result.stdout, /0 本失敗/);
  });
}

test('preflight CLI still selects and runs an existing check', () => {
  const result = spawnSync(process.execPath, ['scripts/preflight.mjs', '--only', 'check-css-version'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, // it reads every page; 10 s was too short beside other checks
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 本中 0 本失敗/);
});

const generator = { script: 'scripts/check-generators.mjs', args: ['--run'] };
const readonly = { script: 'scripts/check-generators.mjs', args: ['--check'] };

for (const createMirror of [() => null, () => { throw new Error('copy failed'); }]) {
  test('mirror failure skips the generator and still runs subsequent read-only checks', () => {
    const executed = [];
    const failed = runChecks([generator, readonly], {
      root: '/fixture', createMirror, log() {},
      execute(_node, args, options) { executed.push({ args, cwd: options.cwd }); return { status: 0 }; },
    });
    assert.deepEqual(executed, [{ args: [readonly.script, '--check'], cwd: '/fixture' }]);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].label, 'check-generators.mjs --run');
  });
}

test('runner reports spawn errors, signals and thrown failures, then cleans the mirror', () => {
  const exitListeners = process.listenerCount('exit');
  let cleaned = 0;
  let attempts = 0;
  const failed = runChecks([generator, readonly, readonly], {
    root: '/fixture', log() {},
    createMirror: () => ({ directory: '/mirror', cleanup: () => { cleaned++; } }),
    execute(_node, _args, options) {
      attempts++;
      if (attempts === 1) {
        assert.equal(options.cwd, '/mirror');
        return { status: null, error: new Error('ENOENT') };
      }
      if (attempts === 2) return { status: null, signal: 'SIGTERM' };
      throw new Error('execution failed');
    },
  });
  assert.equal(attempts, 3);
  assert.equal(cleaned, 1);
  assert.equal(process.listenerCount('exit'), exitListeners);
  assert.deepEqual(failed.map((f) => f.out), ['ENOENT', 'signal: SIGTERM', 'execution failed']);
});

test('runner disposes the mirror after a successful generator', () => {
  let cleaned = false;
  assert.deepEqual(runChecks([generator], {
    root: '/fixture', log() {}, execute: () => ({ status: 0 }),
    createMirror: () => ({ directory: '/mirror', cleanup: () => { cleaned = true; } }),
  }), []);
  assert.equal(cleaned, true);
});

test('runner preserves Python and grouped Node test invocations', () => {
  const commands = extractCommands('run: python3 scripts/example.py --check\n'
    + 'run: node --test scripts/first.test.mjs growth/lib/second.test.mjs');
  const calls = [];
  assert.deepEqual(runChecks(commands, {
    root: '/fixture', log() {},
    execute(runner, args) { calls.push([runner, ...args]); return { status: 0 }; },
  }), []);
  assert.deepEqual(calls, [
    ['python3', 'scripts/example.py', '--check'],
    [process.execPath, '--test', 'scripts/first.test.mjs', 'growth/lib/second.test.mjs'],
  ]);
});

test('only local sitemap and translation checks opt into their caches', () => {
  const written = ['scripts/generate_sitemap.py --selftest', 'scripts/generate_sitemap.py --check',
    'scripts/build_site_translations.py --check'];
  const commands = extractCommands(written.map((command) => `run: python3 ${command}`).join('\n'));
  const run = (options) => {
    const calls = [];
    const lines = [];
    assert.deepEqual(runChecks(commands, {
      root: '/fixture', ...options, log: (line) => lines.push(line),
      execute(runner, args) { calls.push(args.join(' ')); return { status: 0 }; },
    }), []);
    assert.equal(lines[1], '  ok    generate_sitemap.py --check', 'reported under the name CI uses');
    return calls;
  };
  assert.deepEqual(run({ remember: true }), [written[0], `${written[1]} --cache`, `${written[2]} --cache`]);
  assert.deepEqual(run({}), written, 'date-lookahead.mjs runs what the workflow says');
  assert.match(read('scripts/preflight.mjs'), /remember: true/);
  assert.doesNotMatch(read('scripts/date-lookahead.mjs'), /remember: true/);
  assert.doesNotMatch(read('.github/workflows/seo-check.yml'), /(generate_sitemap|build_site_translations)\.py.*--cache/, 'CI runs both checks in full');
});

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'simplememo-refactor-'));
  const root = path.join(parent, 'repo');
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return { parent, root };
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('mirror captures edits, untracked files and deletions without changing the source', (t) => {
  const { root, parent } = fixture(t);
  git(['init', '-q'], root);
  fs.writeFileSync(path.join(root, 'edited.txt'), 'before');
  fs.writeFileSync(path.join(root, 'deleted.txt'), 'delete me');
  git(['add', '-A'], root);
  git(['-c', 'user.name=SimpleMemo Developer', '-c', 'user.email=refactor@local',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], root);
  fs.writeFileSync(path.join(root, 'edited.txt'), 'after');
  fs.unlinkSync(path.join(root, 'deleted.txt'));
  fs.writeFileSync(path.join(root, 'new.txt'), 'new');
  const executable = path.join(root, 'executable.sh');
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(executable, 0o755); // Exercise all execute bits even under umask 077.
  const beforeStatus = git(['status', '--porcelain'], root);
  const mirror = makeMirror(root);
  t.after(mirror.cleanup);
  assert.equal(path.dirname(mirror.directory), parent);
  assert.equal(git(['status', '--porcelain'], mirror.directory), '');
  assert.equal(fs.readFileSync(path.join(mirror.directory, 'edited.txt'), 'utf8'), 'after');
  assert.equal(fs.readFileSync(path.join(mirror.directory, 'new.txt'), 'utf8'), 'new');
  assert.equal(fs.existsSync(path.join(mirror.directory, 'deleted.txt')), false);
  assert.equal(fs.statSync(path.join(mirror.directory, 'executable.sh')).mode & 0o111, 0o111);
  fs.writeFileSync(path.join(mirror.directory, 'edited.txt'), 'generator wrote here');
  mirror.cleanup();
  assert.equal(fs.existsSync(mirror.directory), false);
  assert.equal(fs.readFileSync(path.join(root, 'edited.txt'), 'utf8'), 'after');
  assert.equal(git(['status', '--porcelain'], root), beforeStatus);
});

for (const place of ['checkout', 'linked worktree']) {
  test(`mirror of a ${place} reads stored files from the source repository instead of writing them again`, (t) => {
    const { root, parent } = fixture(t);
    git(['init', '-q'], root);
    fs.writeFileSync(path.join(root, 'kept.txt'), 'kept');
    fs.writeFileSync(path.join(root, 'edited.txt'), 'before');
    git(['add', '-A'], root);
    git(['-c', 'user.name=SimpleMemo Developer', '-c', 'user.email=refactor@local',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], root);
    const source = place === 'checkout' ? root : path.join(parent, 'linked');
    if (source !== root) git(['worktree', 'add', '-q', '--detach', source], root);
    fs.writeFileSync(path.join(source, 'edited.txt'), 'after');
    const stored = git(['count-objects'], root);
    const mirror = makeMirror(source);
    t.after(mirror.cleanup);
    const ownObject = (file) => {
      const name = git(['rev-parse', `HEAD:${file}`], mirror.directory).trim();
      return fs.existsSync(path.join(mirror.directory, '.git/objects', name.slice(0, 2), name.slice(2)));
    };
    assert.deepEqual([ownObject('kept.txt'), ownObject('edited.txt')], [false, true]);
    assert.equal(git(['show', 'HEAD:kept.txt', 'HEAD:edited.txt'], mirror.directory), 'keptafter');
    assert.equal(git(['rev-list', '--all', '--count'], mirror.directory).trim(), '1');
    assert.equal(git(['count-objects'], root), stored);
  });
}

for (const failedCommand of ['ls-files', 'init', 'rev-parse', 'add', 'commit']) {
  test(`mirror rejects git ${failedCommand} failure and removes partial copies`, (t) => {
    const { root, parent } = fixture(t);
    assert.throws(() => makeMirror(root, { git(args) {
      return args.includes(failedCommand)
        ? { status: 1, stderr: 'fixture failure' }
        : { status: 0, stdout: '' };
    } }), /fixture failure/);
    assert.deepEqual(fs.readdirSync(parent), ['repo']);
  });
}

test('mirror refuses symlinks rather than exposing their targets to generators', (t) => {
  const { root, parent } = fixture(t);
  fs.writeFileSync(path.join(parent, 'private.txt'), 'untouched');
  fs.symlinkSync('../private.txt', path.join(root, 'link'));
  assert.throws(() => makeMirror(root, { git: () => ({ status: 0, stdout: 'link\0' }) }), /non-regular/);
  assert.deepEqual(fs.readdirSync(parent).sort(), ['private.txt', 'repo']);
  assert.equal(fs.readFileSync(path.join(parent, 'private.txt'), 'utf8'), 'untouched');
});

for (const key of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_CONFIG_COUNT']) {
  test(`mirror refuses ${key} before touching the source or creating a copy`, (t) => {
    const { root, parent } = fixture(t);
    const source = path.join(root, 'source-index');
    fs.writeFileSync(source, 'untouched');
    const previous = process.env[key];
    process.env[key] = key === 'GIT_CONFIG_COUNT' ? '0' : source;
    try {
      assert.throws(() => makeMirror(root), new RegExp(key));
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    assert.deepEqual(fs.readdirSync(parent), ['repo']);
    assert.equal(fs.readFileSync(source, 'utf8'), 'untouched');
  });
}

test('shared selftest runner continues after failures and retains the failure count', () => {
  const originalLog = console.log;
  const logs = [];
  let reached = false;
  console.log = (line) => logs.push(line);
  try {
    assert.equal(run([
      ['broken', () => { throw new Error('deliberate'); }],
      ['later', () => { reached = true; }],
    ]), 1);
  } finally { console.log = originalLog; }
  assert.equal(reached, true);
  assert.deepEqual(logs, ['  FAIL broken\n       deliberate', '  ok   later', '\n  自己テスト 2 件中 1 件失敗']);
});

