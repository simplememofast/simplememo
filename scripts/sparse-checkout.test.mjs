// The small jobs check out only the files they read (`sparse-checkout`), because the whole site is
// about 600 MB. A file missing from the list would stop such a job only after a merge: these
// workflows always run from main. So each list is compared with what the job's steps name.
// Run through scripts/ci-security.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKFLOWS = '.github/workflows';
const PATH_IN_STEP = /(^|[\s'"`(/}])((?:\.github|assets|data|docs|growth|js|scripts|tools)\/[\w./-]*\w)/g;
const LOCAL_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

const uncommented = (text) => text.split('\n').filter((line) => !/^\s*(?:#|\/\/)/.test(line)).join('\n');

/** The jobs of a workflow that check out a part of the repository, each with its patterns. */
function sparseJobs(text) {
  const jobs = text.slice(text.search(/^jobs:$/m)).split(/^(?=  [\w-]+:$)/m).slice(1);
  return jobs.filter((job) => /^ +sparse-checkout: /m.test(uncommented(job))).map((job) => {
    const [, name] = /^  ([\w-]+):/.exec(job);
    assert.equal(job.match(/actions\/checkout@/g).length, 1, `${name}: one checkout per job, or this test cannot tell them apart`);
    const [, indent, first, rest] = /^( +)sparse-checkout: (.+)\n([\s\S]*)/m.exec(job);
    const patterns = first === '|' ? [] : [first];
    for (const line of first === '|' ? rest.split('\n') : []) {
      if (!line.startsWith(`${indent}  `)) break;
      patterns.push(line.trim());
    }
    return { name, job: uncommented(job).replace(/^ +sparse-checkout: [\s\S]*?(?=^ +sparse-checkout-cone-mode:)/m, ''), patterns };
  });
}

const covers = (patterns, file) => patterns.some((p) => p === `/${file}` || (p.endsWith('/') && `/${file}`.startsWith(p)));

const isFolder = (file) => fs.statSync(path.join(ROOT, file)).isDirectory();

/** Every file and quoted folder the steps name (a bare folder is prose), and every module those load with a literal path. */
function filesUsed(job) {
  const files = new Set([...job.matchAll(PATH_IN_STEP)].filter(([, before, file]) => fs.existsSync(path.join(ROOT, file))
    && (/['"`]/.test(before) || !isFolder(file))).map((m) => m[2]));
  for (const file of files) {
    if (!/\.(?:mjs|cjs|js)$/.test(file)) continue;
    for (const [, target] of uncommented(fs.readFileSync(path.join(ROOT, file), 'utf8')).matchAll(LOCAL_IMPORT)) {
      const imported = path.posix.join(path.posix.dirname(file), target);
      if (fs.existsSync(path.join(ROOT, imported))) files.add(imported);
    }
  }
  return [...files];
}

const jobs = fs.readdirSync(path.join(ROOT, WORKFLOWS)).filter((file) => file.endsWith('.yml'))
  .flatMap((file) => sparseJobs(fs.readFileSync(path.join(ROOT, WORKFLOWS, file), 'utf8')).map((job) => ({ ...job, file })));

test('the jobs with a partial checkout are the known ones', () => {
  assert.deepEqual(jobs.map(({ file, name }) => `${file} ${name}`), [
    'auto-merge.yml auto-merge', 'auto-merge.yml merge-after-approval',
    'autopilot-act.yml routine-intake', 'autopilot-act.yml cron-recovery-intake', 'cron-health.yml check',
  ]);
});

for (const { file, name, job, patterns } of jobs) {
  test(`${file} ${name}: the partial checkout has every file its steps use`, (t) => {
    assert.match(job, /^ +sparse-checkout-cone-mode: false$/m, 'the patterns are written for non-cone mode');
    for (const pattern of patterns) {
      assert.match(pattern, /^\/[\w.-]+(?:\/[\w.-]+)*\/?$/, `${pattern}: name one folder or one file from the root`);
      assert.ok(fs.existsSync(path.join(ROOT, pattern)), `${pattern} does not exist`);
    }
    const used = filesUsed(job);
    assert.ok(used.some((f) => f.startsWith('scripts/')), 'no script found: the test does not see the steps');
    assert.deepEqual(used.filter((f) => !covers(patterns, f)), [], 'used by the job but not checked out');

    // A module may also read a file while it loads. Load each one where nothing else exists.
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'sparse-checkout-'));
    t.after(() => fs.rmSync(tree, { recursive: true, force: true }));
    for (const f of used.filter((name) => !isFolder(name))) {
      fs.mkdirSync(path.join(tree, path.dirname(f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(tree, f));
    }
    const modules = used.filter((f) => /\.(?:mjs|cjs|js)$/.test(f)).map((f) => `import(${JSON.stringify(path.join(tree, f))})`);
    const inTree = (args) => {
      const run = spawnSync(process.execPath, args, { cwd: tree, encoding: 'utf8' });
      assert.equal(run.status, 0, `${args.join(' ')}\n${run.stdout}${run.stderr}`);
    };
    inTree(['--input-type=module', '-e', `await Promise.all([${modules}]);`]);

    // A command reads more files once it runs. Try the job's own ones with everything its checkout has.
    const commands = [...job.matchAll(/^ +(?:- )?run: node (.+)$/gm)].map((m) => m[1].split(' '));
    if (commands.length) for (const pattern of patterns) fs.cpSync(path.join(ROOT, pattern), path.join(tree, pattern), { recursive: true });
    commands.forEach(inTree);
  });
}
