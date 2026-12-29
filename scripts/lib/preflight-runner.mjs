import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

// These overrides take precedence over cwd; inheriting one can make a mirror's
// git add/commit operate on the source repository. Names from git's local-env-vars.
export const GIT_REPOSITORY_ENV = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY', 'GIT_DIR', 'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE', 'GIT_PREFIX',
  'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
];

/** Where the link points, if the same link stays inside the copy: a relative one to a file that is copied too (AGENTS.md). */
function linkInside(root, rel, files) {
  const link = fs.readlinkSync(path.join(root, rel));
  return !path.isAbsolute(link) && files.has(path.join(path.dirname(rel), link)) ? link : null;
}

/** Make a disposable, committed copy beside the repo so sibling inputs remain visible. */
export function makeMirror(root, { git = (args, cwd) => spawnSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}) } = {}) {
  const override = GIT_REPOSITORY_ENV.find((key) => process.env[key] !== undefined);
  if (override) throw new Error(`Cannot safely mirror with Git environment override: ${override}`);
  const checkedGit = (args, cwd) => {
    const result = git(args, cwd);
    if (result.status !== 0) {
      throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr || result.status}`);
    }
    return result.stdout;
  };
  const tracked = checkedGit(['ls-files', '-z'], root).split('\0').filter(Boolean);
  const untracked = checkedGit(['ls-files', '--others', '--exclude-standard', '-z'], root)
    .split('\0').filter(Boolean);
  let directory;
  const cleanup = () => {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  };
  try {
    directory = fs.mkdtempSync(path.join(path.dirname(root), '.preflight-mirror-'));
    const files = new Set([...tracked, ...untracked]);
    for (const rel of files) {
      const src = path.join(root, rel);
      let stat;
      try { stat = fs.lstatSync(src); }
      catch (e) {
        if (e.code === 'ENOENT') continue; // A tracked file deleted in the working tree.
        throw e;
      }
      // Following a link can let a generator modify files outside its disposable copy.
      const link = stat.isSymbolicLink() ? linkInside(root, rel, files) : null;
      if (!link && !stat.isFile()) throw new Error(`Cannot safely mirror non-regular file: ${rel}`);
      const dst = path.join(directory, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (link) fs.symlinkSync(link, dst);
      else fs.copyFileSync(src, dst);
    }
    checkedGit(['-c', 'init.defaultBranch=main', 'init', '-q'], directory);
    checkedGit(['add', '-A'], directory);
    checkedGit(['-c', 'core.hooksPath=/dev/null',
      '-c', 'user.email=preflight@local', '-c', 'user.name=preflight',
      '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'preflight mirror'], directory);
    return { directory, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** The line printed for a command. */
const labelOf = ({ script, args }) => `${script} ${args.join(' ')}`.trim().replace(/^scripts\//, '');

/** Generators rewrite files, so this one only ever runs inside the disposable copy. */
const rewritesTree = ({ script, args }) => script.endsWith('check-generators.mjs') && args.includes('--run');

/** What the serial and the parallel mode share: the disposable copy and the arguments for one command. */
function openSession(root, createMirror) {
  let mirror;
  const cleanup = () => mirror?.cleanup();
  process.once('exit', cleanup);
  return {
    // Throws when the copy cannot be made: never fall back to the user's tree for a destructive check.
    prepare(command) {
      let cwd = root;
      if (rewritesTree(command)) {
        mirror ??= createMirror(root);
        if (!mirror?.directory) throw new Error('検証用の鏡を作れないため実行しません');
        cwd = mirror.directory;
      }
      const runner = !command.runner || command.runner === 'node' ? process.execPath : command.runner;
      return [runner, [command.script, ...command.args], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }];
    },
    close() {
      process.removeListener('exit', cleanup);
      cleanup();
    },
  };
}

/** The output of a failed result as an error; nothing when the check passed. `passes` lists the exit codes that count as passing. */
function assertPassed(result, { passes = [0] }) {
  if (passes.includes(result.status)) return;
  const details = [result.stdout, result.stderr, result.error?.message,
    result.signal && `signal: ${result.signal}`].filter(Boolean).join('\n').trim();
  throw new Error(details || `exit status: ${result.status}`);
}

/** Run checks one at a time, as CI does. `onDone` receives the time each one took. */
export function runChecks(commands, { root, createMirror = makeMirror, execute = spawnSync,
  log = console.log, onDone = () => {} } = {}) {
  const failed = [];
  const session = openSession(root, createMirror);
  try {
    for (const command of commands) {
      const label = labelOf(command);
      const started = performance.now();
      try {
        assertPassed(execute(...session.prepare(command)), command);
        log(`  ok    ${label}`);
      } catch (e) {
        failed.push({ label, out: e.message });
        log(`  FAIL  ${label}`);
      }
      onDone({ label, ms: performance.now() - started });
    }
  } finally {
    session.close();
  }
  return failed;
}

/** spawnSync's result without blocking, so that several checks can run at once. */
const spawnAsync = (runner, args, options) => new Promise((resolve) => {
  const child = execFile(runner, args, options, (error, stdout, stderr) => resolve({
    status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
    signal: error?.signal, error: typeof error?.code === 'string' ? error : undefined, stdout, stderr,
  }));
  child.stdin?.end(); // spawnSync gives an empty input too
});

/**
 * Run up to `jobs` checks at a time. Lines appear in the order of `commands`, as in runChecks.
 * Commands for which `alone` is true share the machine with nothing else.
 */
export async function runChecksParallel(commands, { root, jobs, createMirror = makeMirror, execute = spawnAsync,
  alone = rewritesTree, log = console.log, onDone = () => {} } = {}) {
  const session = openSession(root, createMirror);
  const results = [];
  const running = new Set();
  let printed = 0;
  const start = (command, index) => {
    const label = labelOf(command);
    const started = performance.now();
    const settle = (result) => {
      running.delete(job);
      results[index] = result;
      onDone({ label, ms: performance.now() - started });
      for (; results[printed]; printed += 1) {
        log(`  ${results[printed].out === undefined ? 'ok  ' : 'FAIL'}  ${results[printed].label}`);
      }
    };
    const job = (async () => assertPassed(await execute(...session.prepare(command)), command))()
      .then(() => settle({ command, label }), (e) => settle({ command, label, out: e.message }));
    running.add(job);
    return job;
  };
  try {
    for (const [index, command] of commands.entries()) {
      if (alone(command)) {
        await Promise.all(running);
        await start(command, index);
      } else {
        if (running.size >= jobs) await Promise.race(running);
        start(command, index);
      }
    }
    await Promise.all(running);
  } finally {
    session.close();
  }
  return results.filter((result) => result.out !== undefined);
}

// Exit status 75: someone else still has the lock (file descriptor 3) after this many seconds.
// It also ends when the run that started it was killed.
const LOCK = `import fcntl, os, sys, time
until = time.monotonic() + float(sys.argv[1])
caller = os.getppid()
while True:
    try:
        sys.exit(fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB))
    except BlockingIOError:
        if time.monotonic() >= until or os.getppid() != caller:
            sys.exit(75)
        time.sleep(.2)`;

/**
 * Wait until no other working copy of this repository runs its checks. Two runs at once take twice as long each,
 * fill the memory and make checks with a time limit fail.
 *
 * The lock belongs to the open file, not to the process that asked for it: it stays when python3 ends, and the
 * system releases it when this process ends, however it ends. Without git, python3 or a writable .git, or after
 * `longest` seconds, the checks start all the same.
 */
export function takeTurn(root, { longest = 30 * 60, log = console.log } = {}) {
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  if (git.status !== 0) return;
  const file = path.join(git.stdout.trim(), 'preflight-turn');
  let lock;
  try { lock = fs.openSync(file, 'a'); } catch { return; }
  const taken = (seconds) => spawnSync('python3', ['-c', LOCK, String(seconds)],
    { stdio: ['ignore', 'ignore', 'inherit', lock] }).status !== 75;
  if (!taken(0)) {
    log(`別の作業コピーの事前検査が終わるのを待つ（最長 ${longest / 60} 分）: ${fs.readFileSync(file, 'utf8')}`);
    if (!taken(longest)) return; // the file still names the run that has the lock
  }
  fs.ftruncateSync(lock);
  fs.writeSync(lock, root); // for the message above
}
