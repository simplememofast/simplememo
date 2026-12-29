#!/usr/bin/env node
/**
 * Local checks derived from .github/workflows/seo-check.yml.
 *
 *   node scripts/preflight.mjs [--list] [--only <filter>] [--jobs <n>] [--timings]
 *   node scripts/preflight.mjs --changed [--base <ref>]   (plus the options above)
 *   node scripts/preflight.mjs --selftest
 *
 * --changed runs only the checks related to the files changed since <ref>
 * (origin/main), including uncommitted ones, up to four at a time. With --list it
 * prints them with the reason and runs nothing. lib/preflight-scope.mjs
 * decides which ones; CI still runs all of them.
 *
 * Whole-site Python checks run one after another, each with at most --jobs
 * processes. Without --changed or --jobs they keep their own default.
 * Conditional steps, shell compositions and variables
 * are reported rather than executed. Unknown syntax and empty selections fail.
 * Generators run only in a disposable committed copy beside the repository.
 * Without --only, a run first waits for the one in another working copy.
 */

import { withDirectGit } from './lib/preflight-runner.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { takeTurn } from './lib/preflight-runner.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rewritesTree, runChecks, runChecksParallel } from './lib/preflight-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = path.join(ROOT, '.github/workflows/seo-check.yml');

/**
 * 実行行の形。**インタプリタも取り出す** —— `node` だけを回していたころ、
 * `python3 scripts/generate_sitemap.py --check` は「対象外」として表に出しつつ
 * 一度も回していなかった。2026-09-03 に台帳（check-selftests.mjs）が python を
 * 列挙するようになったので、鏡もここで合わせる。
 * **1か所だけ直すと、鏡が古い版を映し続ける。**
 */
const RUN_RE = /^(node|python3)\s+((?:scripts|growth\/(?:scripts|queries))\/[A-Za-z0-9_.-]+\.(?:m?js|py))(?:\s+(.*))?$/;

// Keep node's test-runner flag and file grouping intact. Only explicit local
// test files are accepted here; unknown options/paths still fail the audit.
const TEST_FILE_RE = /^(?:scripts|growth\/lib)\/[A-Za-z0-9_.-]+\.test\.mjs$/;
export function parseCommand(line) {
  const words = line.trim().split(/\s+/);
  if (words[0] === 'node' && words[1] === '--test') {
    const files = words.slice(2);
    return files.length && files.every((file) => TEST_FILE_RE.test(file))
      ? { runner: 'node', script: '--test', args: files } : null;
  }
  if (words[0] === 'node' && words.length === 2 && TEST_FILE_RE.test(words[1])) {
    return { runner: 'node', script: words[1], args: [] };
  }
  const m = line.match(RUN_RE);
  if (!m) return null;
  const args = m[3]?.trim() || '';
  if (!/^[A-Za-z0-9_./:=,+@%\s-]*$/.test(args)) return null;
  return { runner: m[1], script: m[2], args: args === '' ? [] : args.split(/\s+/) };
}

/** Shared classification keeps extraction and audit in agreement. */
function* workflowCommands(yamlText) {
  let condition = null;
  for (const raw of String(yamlText ?? '').split('\n')) {
    let line = raw.trim();
    if (line.startsWith('- ')) { condition = null; line = line.slice(2).trim(); }
    if (/^if:\s/.test(line)) { condition = line.slice(3).trim(); continue; }
    const inline = line.match(/^run:\s+(.+)$/);
    if (inline) line = inline[1].trim();
    if (!/^(node|python3|npx)(?:\s|$)/.test(line)) continue;
    if (/[|&;><]/.test(line)) { yield { kind: 'composed', line }; continue; }
    if (/\$|`/.test(line)) { yield { kind: 'variable', line }; continue; }
    if (condition !== null) { yield { kind: 'conditional', line, condition }; continue; }
    const command = parseCommand(line);
    if (command) yield { kind: 'taken', line, command };
    else yield { kind: /^npx\s/.test(line) ? 'out_of_scope' : 'unknown', line };
  }
}

export function extractCommands(yamlText) {
  const out = [];
  const seen = new Set();
  for (const entry of workflowCommands(yamlText)) {
    if (entry.kind !== 'taken') continue;
    const key = JSON.stringify(entry.command);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(entry.command);
    }
  }
  return out;
}

export function auditExtraction(yamlText) {
  const dropped = { composed: [], variable: [], conditional: [], out_of_scope: [], unknown: [] };
  let taken = 0;
  for (const entry of workflowCommands(yamlText)) {
    if (entry.kind === 'taken') taken += 1;
    else dropped[entry.kind].push(entry.line);
  }
  return { taken, dropped };
}

/**
 * 既定では回さない行のうち、PR の CI が必ず回す物。`--changed` だけが使う。
 *   - `X || EXIT_CODE=$?`: 終了コード 1（警告だけ）を通す検査。seo-check.js の本体がこの形
 *   - routine_scope の出力が条件の段: 変えたパスによって必須になる、台帳の鮮度の検査。
 *     flags は、その出力の名前 → 真偽
 */
export function pullRequestCommands(yamlText, flags) {
  const out = [];
  for (const { kind, line, condition } of workflowCommands(yamlText)) {
    const tolerant = kind === 'composed' && line.match(/^(.+?)\s*\|\|\s*EXIT_CODE=\$\?$/);
    const flag = kind === 'conditional' && condition.match(/\bsteps\.routine_scope\.outputs\.(\w+) == 'true'/)?.[1];
    if (!tolerant && !flags[flag]) continue;
    const command = parseCommand(tolerant ? tolerant[1] : line);
    if (!command) throw new Error(`ワークフローの行を読めない: ${line}`);
    out.push(tolerant ? { ...command, passes: [0, 1] } : { ...command, required: true });
  }
  return out;
}

/** 検査の総数（PR用の検査を含む）と、変更に関係する検査 → 選んだ理由 の Map を返す。 */
async function changedChecks(workflow, commands, base) {
  const scope = await import('./lib/preflight-scope.mjs');
  const { routineScopeForPaths } = await import('./lib/routine-ci-scope.mjs');
  const { from, files, deleted } = scope.changesSince(ROOT, base);
  if (files.length === 0) throw new Error(`${base} から変わったファイルが無い（--base を確かめる）`);
  const routine = routineScopeForPaths(files, { deletedPaths: deleted });
  const flags = { required: routine.required, waiting_required: routine.waitingRequired, page_required: routine.pageRequired };
  const old = scope.textAt(ROOT, from, path.relative(ROOT, WORKFLOW));
  const before = [...extractCommands(old), ...pullRequestCommands(old, flags)];
  const candidates = [...commands, ...pullRequestCommands(workflow, flags)];
  const chosen = scope.selectChecks(candidates, { files, before }, scope.openRepository(ROOT, deleted));
  return { total: candidates.length, why: new Map(chosen.map(({ command, why }) => [command, why])) };
}

// **import されたときに走らせない。**export しているものを import した側が
// `--check` を持っていると、ここが `process.exit()` を呼んで
// **呼び出し側のコードを1行も走らせずに exit 0 する**（2026-08-28 に実測）。
// 検査は scripts/check-module-entry.mjs。
/**
 * **導出そのものを固定する。**
 *
 * この道具が壊れる形は毎回同じ —— **拾えなくなるだけなので、残りが全部通れば緑になる。**
 * 実際に2回起きている:
 *   - 2026-09-01: 1行形式の `run: node ...` を拾わず、CI 108 本のうち 47 本（43%）を
 *     落としたまま「61 本中 N 本失敗」と出していた
 *   - 2026-09-03: `.mjs` しか拾わず、`seo-check.js` など 8 本を落としていた
 *     （data/autopilot-actions.json#act-ci-selftest-ratchet-js-blind と同じ形）
 *
 * どちらも症状に出ない。だから**境界を検体で留めておく。**
 */
function selftest() {
  const cases = [];
  const t = (name, fn) => cases.push([name, fn]);
  const yaml = (...lines) => lines.join('\n');
  const names = (text) => extractCommands(text).map((c) => `${c.script} ${c.args.join(' ')}`.trim());

  t('1行形式の run: を拾う（2026-09-01 まで 47 本落としていた）', () => {
    const got = names(yaml('      - name: x', '        run: node scripts/a.mjs --check'));
    assertEq(got.join(), 'scripts/a.mjs --check');
  });
  t('ブロック形式も拾う', () => {
    const got = names(yaml('      - name: x', '        run: |', '          node scripts/b.mjs'));
    assertEq(got.join(), 'scripts/b.mjs');
  });
  t('**`.js` も拾う**（2026-09-03 まで主検査を落としていた）', () => {
    const got = names(yaml('      - name: x', '        run: node scripts/seo-check.js --selftest'));
    assertEq(got.join(), 'scripts/seo-check.js --selftest');
  });
  t('growth/scripts も拾う', () => {
    const got = names(yaml('        run: node growth/scripts/c.mjs --check'));
    assertEq(got.join(), 'growth/scripts/c.mjs --check');
  });
  t('growth/queries の実SQL検体も実行対象へ入れる', () => {
    const text = yaml('        run: python3 growth/queries/voice-shift-v2.test.py');
    const got = extractCommands(text);
    assertEq(got.length, 1);
    assertEq(`${got[0].runner} ${got[0].script}`, 'python3 growth/queries/voice-shift-v2.test.py');
    assertEq(auditExtraction(text).taken, 1);
    assertEq(auditExtraction(text).dropped.unknown.length, 0);
  });
  // 手元で回すと検査ではなく**副作用**になる。IndexNow の実送信がこれ。
  t('**`if:` 付きのステップは取らない**（手元では意味が違う）', () => {
    const text = yaml('      - name: x', "        if: github.ref == 'refs/heads/main'",
      '        run: node scripts/d.js --since 1');
    assertEq(names(text).join(), '');
    assertEq(auditExtraction(text).dropped.conditional.join(), 'node scripts/d.js --since 1');
  });
  t('`if:` は次のステップへ漏れない', () => {
    const text = yaml('      - name: x', "        if: github.ref == 'refs/heads/main'",
      '        run: node scripts/d.mjs', '      - name: y', '        run: node scripts/e.mjs');
    assertEq(names(text).join(), 'scripts/e.mjs');
  });
  t('合成された行は取らない', () => {
    assertEq(names(yaml('        run: |', '          node scripts/f.mjs || EXIT=$?')).join(), '');
  });
  t('変数を含む行は取らない', () => {
    assertEq(names(yaml('        run: node scripts/g.mjs --x ${{ github.sha }}')).join(), '');
  });
  t('同じ script+args は1本にまとめる', () => {
    const text = yaml('        run: node scripts/h.mjs --check', '        run: node scripts/h.mjs --check');
    assertEq(names(text).length, 1);
  });
  // **台帳が python を列挙するようになったら、鏡もここで合わせる。**
  // 2026-09-03 まで python は「対象外」として表に出しつつ一度も回していなかった。
  t('**python の検査も回す**（2026-09-03 まで対象外にしていた）', () => {
    const text = yaml('      - name: x', '        run: python3 scripts/generate_sitemap.py --check');
    const got = extractCommands(text);
    assertEq(got.length, 1);
    assertEq(`${got[0].runner} ${got[0].script} ${got[0].args.join(' ')}`,
      'python3 scripts/generate_sitemap.py --check');
  });
  t('インタプリタを取り違えない（node の行は node で回す）', () => {
    const got = extractCommands(yaml('        run: node scripts/a.mjs'));
    assertEq(got[0].runner, 'node');
  });
  t('growth/lib の直接実行テストを拾う', () => {
    const text = yaml('        run: node growth/lib/x.test.mjs');
    assertEq(names(text).join(), 'growth/lib/x.test.mjs');
    assertEq(auditExtraction(text).taken, 1);
  });
  t('node --test の複数ファイルを同じコマンドとして実行する', () => {
    const text = yaml('        run: node --test scripts/a.test.mjs growth/lib/b.test.mjs');
    const got = extractCommands(text);
    assertEq(JSON.stringify(got), JSON.stringify([
      { runner: 'node', script: '--test', args: ['scripts/a.test.mjs', 'growth/lib/b.test.mjs'] },
    ]));
    assertEq(auditExtraction(text).taken, 1);
  });
  t('node --test の未知の引数・パスを対象外扱いで隠さない', () => {
    for (const command of [
      'node --test', 'node --test tools/a.test.mjs',
      'node --test scripts/a.test.mjs --watch',
      'node --test scripts/a.test.mjs growth/lib/../send.mjs',
      'node growth/lib/production.mjs',
    ]) {
      const text = yaml(`        run: ${command}`);
      assertEq(extractCommands(text).length, 0);
      assertEq(auditExtraction(text).dropped.unknown.length, 1);
    }
  });
  t('テスト形式でも条件付き・合成・変数を実行しない', () => {
    for (const [text, reason] of [
      [yaml('      - name: x', '        if: inputs.run', '        run: node --test scripts/a.test.mjs'), 'conditional'],
      ['run: node --test scripts/a.test.mjs || true', 'composed'],
      ['run: node --test scripts/a.test.mjs $TEST_FILES', 'variable'],
    ]) {
      assertEq(extractCommands(text).length, 0);
      assertEq(auditExtraction(text).dropped[reason].length, 1);
    }
  });
  t('実CLI: 後ろのテストファイルの失敗でも一括検証を失敗させる', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-node-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
      fs.copyFileSync(fileURLToPath(import.meta.url), path.join(dir, 'scripts/preflight.mjs'));
      fs.mkdirSync(path.join(dir, 'scripts/lib'));
      fs.copyFileSync(path.join(ROOT, 'scripts/lib/preflight-runner.mjs'), path.join(dir, 'scripts/lib/preflight-runner.mjs'));
      fs.writeFileSync(path.join(dir, '.github/workflows/seo-check.yml'),
        'run: node --test scripts/first.test.mjs scripts/second.test.mjs\n');
      const first = path.join(dir, 'scripts/first.test.mjs');
      const second = path.join(dir, 'scripts/second.test.mjs');
      fs.writeFileSync(first, 'import { test } from "node:test"; test("first", () => {});\n');
      fs.writeFileSync(second, 'import { test } from "node:test"; test("second", () => { throw new Error("fixture failure"); });\n');
      const run = () => spawnSync(process.execPath, ['scripts/preflight.mjs'], { cwd: dir, encoding: 'utf8' });
      const failed = run();
      assertEq(failed.status, 1);
      if (!failed.stdout.includes('1 本中 1 本失敗')) throw new Error(failed.stdout + failed.stderr);
      fs.writeFileSync(second, 'import { test } from "node:test"; test("second", () => {});\n');
      const passed = run();
      assertEq(passed.status, 0);
      if (!passed.stdout.includes('1 本中 0 本失敗')) throw new Error(passed.stdout + passed.stderr);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  t('npx は対象外', () => {
    const d = auditExtraction(yaml('        run: npx playwright test')).dropped;
    assertEq(d.out_of_scope.join(), 'npx playwright test');
  });
  t('実CLI: 鏡を作れないときは生成器を本物の木で実行せず失敗する', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-mirror-failure-'));
    try {
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
      fs.copyFileSync(fileURLToPath(import.meta.url), path.join(dir, 'scripts/preflight.mjs'));
      fs.mkdirSync(path.join(dir, 'scripts/lib'));
      fs.copyFileSync(path.join(ROOT, 'scripts/lib/preflight-runner.mjs'), path.join(dir, 'scripts/lib/preflight-runner.mjs'));
      fs.writeFileSync(path.join(dir, '.github/workflows/seo-check.yml'),
        'run: node scripts/check-generators.mjs --run\nrun: node scripts/seo-check.js\n');
      fs.writeFileSync(path.join(dir, 'scripts/check-generators.mjs'),
        'import fs from "node:fs"; fs.writeFileSync("generator-ran", "changed original tree");\n'
        + 'fs.appendFileSync("link.js", "// changed original tree\\n");\n');
      fs.writeFileSync(path.join(dir, 'scripts/seo-check.js'),
        'require("node:fs").writeFileSync("later-check-ran", "checked");\n');
      const run = () => spawnSync(process.execPath, ['scripts/preflight.mjs'], { cwd: dir, encoding: 'utf8' });
      const refused = (reason) => {
        const result = run();
        if (!result.stdout.includes(reason)) throw new Error(result.stdout + result.stderr);
        assertEq(fs.existsSync(path.join(dir, 'generator-ran')), false);
        assertEq(result.status, 1);
        if (!result.stdout.includes('2 本中 1 本失敗')) throw new Error(result.stdout + result.stderr);
        assertEq(fs.existsSync(path.join(dir, 'later-check-ran')), true);
        fs.unlinkSync(path.join(dir, 'later-check-ran'));
      };
      refused('git ls-files failed'); // No Git repository: makeMirror cannot list the files.
      const git = args => {
        const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
        assertEq(result.status, 0);
      };
      git(['init', '-q']);
      git(['add', '-A']);
      git(['-c', 'user.email=preflight@local', '-c', 'user.name=preflight', 'commit', '-qm', 'fixture']);
      fs.symlinkSync(path.join(dir, 'scripts'), path.join(dir, 'directory-link'), 'dir');
      refused('Cannot safely mirror non-regular file: directory-link'); // An untracked link to a directory.
      fs.unlinkSync(path.join(dir, 'directory-link'));
      const link = path.join(dir, 'link.js');
      const linked = path.join(dir, 'scripts/seo-check.js');
      for (const target of [linked, '/scripts/seo-check.js', `../${path.basename(dir)}/scripts/seo-check.js`, 'scripts', 'missing.js']) {
        fs.symlinkSync(target, link);
        refused('Cannot safely mirror non-regular file: link.js'); // Absolute, out of the repository, a directory, or nothing there.
        fs.unlinkSync(link);
      }
      fs.symlinkSync('scripts/seo-check.js', link); // Like AGENTS.md, which links to CLAUDE.md.
      const before = fs.readFileSync(linked, 'utf8');
      const passed = run();
      assertEq(passed.status, 0);
      assertEq(fs.existsSync(path.join(dir, 'generator-ran')), false); // Ran only in the disposable mirror.
      assertEq(fs.readFileSync(linked, 'utf8'), before); // The copied link leads to the copied file.
      assertEq(fs.existsSync(path.join(dir, 'later-check-ran')), true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  // **見たことのない書き方は「たぶん要らない」ではなく「まだ分かっていない」。**
  t('--changed: 変わったファイルごとに、関係する検査だけを選ぶ', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-changed-'));
    const write = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    };
    const git = (...args) => assertEq(spawnSync('git', ['-c', 'user.email=preflight@local', '-c', 'user.name=preflight',
      '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir }).status, 0);
    const cli = (...args) => spawnSync(process.execPath, ['scripts/preflight.mjs', '--changed', '--base', 'HEAD', ...args], { cwd: dir, encoding: 'utf8' });
    /** そのファイルを変えたときに選ばれる検査。終わったら元に戻す。 */
    const chosen = (name, text = 'changed\n') => {
      write(name, text);
      const { status, stdout, stderr } = cli('--list');
      if (status !== 0) throw new Error(stdout + stderr);
      const counts = stdout.match(/関係する検査: (\d+) 本（全部で (\d+) 本/);
      if (!counts || Number(counts[1]) > Number(counts[2])) throw new Error(stdout);
      git('stash', '-q', '--include-untracked');
      return [...stdout.matchAll(/^node (?:--test )?scripts\/(\S+)/gm)].map(([, script]) => script).join(' ');
    };
    const workflow = yaml('run: node scripts/by-name.mjs', 'run: node scripts/by-folder.mjs', 'run: node scripts/pages.mjs',
      'run: node scripts/by-ledger.mjs', 'run: node scripts/by-import.mjs', 'run: node scripts/alone.mjs',
      'run: node scripts/by-launch.mjs', 'run: node --test scripts/fixture.test.mjs', 'run: node --test scripts/declared.test.mjs',
      'run: node --test scripts/real.test.mjs', 'run: node --test scripts/split.test.mjs',
      'node scripts/seo-check.js || EXIT_CODE=$?',
      '- name: x', "if: github.event_name == 'pull_request' && steps.routine_scope.outputs.required == 'true'", 'run: node scripts/required.mjs --check', '');
    try {
      for (const name of ['preflight.mjs', 'lib/preflight-runner.mjs', 'lib/preflight-scope.mjs', 'lib/routine-ci-scope.mjs']) {
        write(`scripts/${name}`, fs.readFileSync(path.join(ROOT, 'scripts', name), 'utf8'));
      }
      write('.github/workflows/seo-check.yml', workflow);
      write('scripts/by-name.mjs', "import fs from 'node:fs'; fs.readFileSync('data/a.json');\n");
      write('scripts/by-folder.mjs', "import fs from 'node:fs'; for (const dir of ['docs', 'growth/docs']) fs.readdirSync(dir).filter((f) => f.endsWith('.md'));\n");
      write('scripts/pages.mjs', "import fs from 'node:fs'; fs.readdirSync('.').filter((f) => f.endsWith('.html'));\n");
      write('scripts/by-ledger.mjs', "import fs from 'node:fs'; fs.readFileSync('data/list.json');\n");
      write('data/list.json', '{ "tools": ["scripts/listed.py"] }\n');
      write('scripts/by-import.mjs', "import './lib/shared.mjs';\n");
      write('scripts/lib/shared.mjs', "for (const f of fs.readdirSync('growth/shared')) if (f.endsWith('.md')) read(f);\n");
      write('scripts/alone.mjs', '');
      // 起動する物: パスだけの文字列と、台帳の "cmd"。文章に出るだけのスクリプト（told.mjs）は、中まで追わない
      write('scripts/by-launch.mjs', "import { execFileSync } from 'node:child_process'; // scripts/commented.mjs\n"
        + "for (const { cmd } of read('data/commands.json')) execFileSync('node', [cmd]);\n"
        + "execFileSync('node', ['scripts/launched.mjs']); console.log('scripts/told.mjs を直す');\n");
      write('data/commands.json', '{ "run": [{ "cmd": "scripts/generator.py --write" }] }\n');
      write('scripts/launched.mjs', "import './lib/of-launched.mjs';\n");
      write('scripts/told.mjs', "import './lib/of-told.mjs';\n");
      write('scripts/generator.py', '"""Like commented.mjs."""\nimport generator_part\n');
      // 見本を動かす試験: 部品が読むフォルダは見本の方。試験そのものが読むと書いてある所と、部品だけを見る
      write('scripts/fixture.test.mjs', "import './lib/reads-docs.mjs'; fs.readFileSync('data/b.json');\n");
      write('scripts/lib/reads-docs.mjs', "for (const f of fs.readdirSync('docs')) if (f.endsWith('.md')) read(f);\n");
      // 部品を本物で動かすと書いた試験と、分けて置いた試験: どちらも、読むと書いてあるフォルダは本物の方
      write('scripts/real.test.mjs', "// 部品も本物を読む: 見本ではなく docs を渡す\nimport './lib/reads-docs.mjs';\n");
      write('scripts/split.test.mjs', "import './split-part.test.mjs';\n");
      write('scripts/split-part.test.mjs', "for (const f of fs.readdirSync('growth/notes')) if (f.endsWith('.md')) read(f);\n");
      // 本物から読む物を先頭に書いた試験: ほかの名前は見本の中のファイル
      write('scripts/declared.test.mjs', "// 本物から読む物: data/c.json scripts/launched.mjs\nimport './lib/declared-part.mjs'; fs.readFileSync('data/b.json');\n");
      write('scripts/required.mjs', '');
      write('scripts/seo-check.js', 'process.exit(1);\n'); // 1 は警告だけ。CI は通す
      for (const name of ['data/a.json', 'data/b.json', 'data/c.json', 'docs/a.md', 'growth/docs/a.md', 'growth/notes/a.md', 'growth/shared/a.md', 'index.html', 'assets/a.css', 'scripts/listed.py',
        'scripts/commented.mjs', 'scripts/generator_part.py', 'scripts/lib/of-told.mjs', 'scripts/lib/of-launched.mjs', 'scripts/lib/declared-part.mjs', 'data/autopilot-runs.json']) write(name, '\n');
      git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'fixture');

      assertEq(cli('--list').status, 2); // 何も変えていないのは、調べる元の間違い
      assertEq(chosen('data/a.json'), 'by-name.mjs');
      assertEq(chosen('docs/b.md'), 'by-folder.mjs real.test.mjs');
      assertEq(chosen('growth/docs/a.md'), 'by-folder.mjs real.test.mjs');
      assertEq(chosen('growth/notes/a.md'), 'split.test.mjs');
      assertEq(chosen('index.html'), 'pages.mjs');
      assertEq(chosen('assets/a.css'), 'pages.mjs');
      assertEq(chosen('scripts/listed.py'), 'by-ledger.mjs');
      assertEq(chosen('scripts/lib/shared.mjs'), 'by-import.mjs');
      assertEq(chosen('growth/shared/a.md'), 'by-import.mjs');
      assertEq(chosen('scripts/alone.mjs', '// changed\n'), 'alone.mjs');
      assertEq(chosen('scripts/commented.mjs', '// changed\n'), '');
      assertEq(chosen('scripts/lib/of-told.mjs', '// changed\n'), '');
      assertEq(chosen('scripts/generator_part.py'), 'by-launch.mjs');
      assertEq(chosen('scripts/lib/of-launched.mjs', '// changed\n'), 'by-launch.mjs declared.test.mjs');
      assertEq(chosen('scripts/lib/reads-docs.mjs', '// changed\n'), 'fixture.test.mjs real.test.mjs');
      assertEq(chosen('data/b.json'), 'fixture.test.mjs');
      assertEq(chosen('data/c.json'), 'declared.test.mjs');
      assertEq(chosen('scripts/lib/declared-part.mjs', '// changed\n'), 'declared.test.mjs');
      // 書いてあるファイルが無くなっていたら、その行を信用しない
      write('scripts/declared.test.mjs', "// 本物から読む物: data/gone.json\nfs.readFileSync('data/b.json');\n");
      git('commit', '-qam', 'stale declaration');
      assertEq(chosen('data/b.json'), 'fixture.test.mjs declared.test.mjs');
      assertEq(chosen('data/autopilot-runs.json'), 'required.mjs'); // CI が必須にする検査は、関係を調べずに選ぶ
      assertEq(chosen('.github/workflows/seo-check.yml', `run: node scripts/new.mjs\n${workflow}`), 'new.mjs');
      // 選び方そのものを変えたら、選ばずに全部
      assertEq(chosen('scripts/lib/preflight-scope.mjs', `${fs.readFileSync(path.join(ROOT, 'scripts/lib/preflight-scope.mjs'), 'utf8')}\n`).split(' ').length, 12);

      const run = (code) => {
        write('scripts/seo-check.js', `process.exit(${code}); // changed\n`);
        return cli();
      };
      assertEq(run(1).status, 0);
      const failed = run(2);
      assertEq(failed.status, 1);
      if (!failed.stdout.includes('1 本中 1 本失敗')) throw new Error(failed.stdout + failed.stderr);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  // **見たことのない書き方は「たぶん要らない」ではなく「まだ分かっていない」。**
  // 既知の除外を広げすぎると、ここが構造的に到達不能になる（実際に一度そうした）。
  t('分類できない実行行は unknown に落ちる（＝緑にしない）', () => {
    assertEq(auditExtraction(yaml('        run: node tools/j.mjs')).dropped.unknown.length, 1);
  });
  t('python でも scripts/ の外なら unknown', () => {
    assertEq(auditExtraction(yaml('        run: python3 tools/j.py')).dropped.unknown.length, 1);
  });
  t('実データ: 取りこぼしの分類に unknown が無い', () => {
    const d = auditExtraction(fs.readFileSync(WORKFLOW, 'utf8')).dropped;
    assertEq(d.unknown.join(' / '), '');
  });
  t('実データ: 1本も拾えない、が起きていない', () => {
    const n = extractCommands(fs.readFileSync(WORKFLOW, 'utf8')).length;
    if (!(n > 100)) throw new Error(`導出が ${n} 本しかない — 壊れている可能性`);
  });

  let failed = 0;
  for (const [name, fn] of cases) {
    try { fn(); console.log(`  ok   ${name}`); }
    catch (e) { failed += 1; console.log(`  FAIL ${name}\n       ${e.message}`); }
  }
  console.log(`\n  自己テスト ${cases.length} 件中 ${failed} 件失敗`);
  return failed === 0 ? 0 : 1;
}

function assertEq(got, want) {
  if (got !== want) throw new Error(`got ${JSON.stringify(got)} / want ${JSON.stringify(want)}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
const argv = process.argv.slice(2);
if (argv.includes('--selftest')) process.exit(selftest());
const SWITCHES = ['--list', '--timings', '--changed'];
const WITH_VALUE = ['--only', '--jobs', '--base'];
const options = {};
const refuse = (what) => {
  console.error(`不正な引数: ${what} — --changed [--base <ref>] / --list / --only <filter> / --jobs <n> / --timings を指定してください`);
  process.exit(2);
};
for (let i = 0; i < argv.length; i++) {
  if (SWITCHES.includes(argv[i])) options[argv[i]] = true;
  else if (WITH_VALUE.includes(argv[i]) && argv[i + 1] && !argv[i + 1].startsWith('--')) options[argv[i]] = argv[++i];
  else refuse(argv[i]);
}
const only = options['--only'] ?? null;
const jobs = Number(options['--jobs'] ?? (options['--changed'] ? Math.min(4, os.availableParallelism()) : 1));
if (!Number.isInteger(jobs) || jobs < 1) refuse(`--jobs ${options['--jobs']}`);
if (options['--base'] && !options['--changed']) refuse('--base（--changed と一緒に使う）');

if (process.platform === 'darwin') process.env.PATH = withDirectGit(process.env.PATH);

let workflow;
let cmds;
// Before anything is read: an edit made while this run waits must also decide which checks run.
if (only === null && !options['--list']) takeTurn(ROOT);
try {
  workflow = fs.readFileSync(WORKFLOW, 'utf8');
  cmds = extractCommands(workflow);
} catch (e) {
  console.error(`ワークフローが読めない: ${WORKFLOW}\n${e.message}`);
  process.exit(2);
}
if (cmds.length === 0) {
  // **0本を「全部通った」と出さない。**導出が壊れたときに緑になるのが一番まずい
  console.error('ワークフローから1本も拾えなかった — 導出が壊れている');
  process.exit(2);
}
// **取らなかった行を先に出す。**本数が減っただけの導出は、残りが全部通れば
// 緑になる（2026-09-01 まで47本を落としたまま緑を出していた）。
{
  const audit = auditExtraction(workflow);
  const d = audit.dropped;
  const n = d.composed.length + d.variable.length + d.conditional.length
    + d.out_of_scope.length + d.unknown.length;
  if (n > 0) {
    console.log(`導出で取らなかった ${n} 行（理由つき。**黙って減らさない**）:`);
    const show = (label, xs) => {
      for (const x of xs) console.log(`  ${label}  ${x}`);
    };
    show('合成    ', d.composed);
    show('変数    ', d.variable);
    show('条件付き', d.conditional);
    show('対象外  ', d.out_of_scope);
    show('**不明**', d.unknown);
    console.log('');
  }
  if (d.unknown.length) {
    // 見たことのない書き方は「たぶん要らない」ではなく「まだ分かっていない」。
    console.error('導出が分類できない実行行がある — 緑にしない');
    process.exit(2);
  }
}
let why = null; // --changed のとき: 検査 → 選んだ理由
if (options['--changed']) {
  let total;
  try { ({ total, why } = await changedChecks(workflow, cmds, options['--base'] ?? 'origin/main')); }
  catch (e) { console.error(`変わったファイルを調べられない: ${e.message}`); process.exit(2); }
  cmds = [...why.keys()];
  console.log(`変わった所に関係する検査: ${cmds.length} 本（全部で ${total} 本。CI は全部を回す）\n`);
  if (cmds.length === 0) process.exit(0);
}
if (only !== null) cmds = cmds.filter((c) => `${c.script} ${c.args.join(' ')}`.includes(only));
if (cmds.length === 0) {
  console.error(`条件に一致する検査がありません: ${only}`);
  process.exit(2);
}

if (options['--list']) {
  for (const c of cmds) console.log(`${c.runner ?? 'node'} ${c.script} ${c.args.join(' ')}`.trim() + (why ? `\n    ${why.get(c)}` : ''));
  console.log(`\n${cmds.length} 本（.github/workflows/seo-check.yml から導出）`);
  process.exit(0);
}

console.log(`CI から導出した ${cmds.length} 本のローカル検査を回す\n`);
const times = [];
const started = performance.now();
const session = { root: ROOT, onDone: (time) => times.push(time),
  jobs: options['--jobs'] || options['--changed'] ? jobs : undefined };
let failed = jobs === 1 ? runChecks(cmds, session) : await runChecksParallel(cmds, session);
if (jobs > 1 && failed.length) {
  // もともと単独で回したものの失敗はそのまま残す。並行実行の影響だけを切り分ける。
  const retry = failed.map(({ command }) => command).filter(command => !rewritesTree(command));
  if (retry.length) {
    console.log(`\n同時に回して落ちた ${retry.length} 本を、1本ずつ回し直す（こちらの結果を採る）`);
    const again = runChecks(retry, session);
    failed = [...failed.filter(({ command }) => rewritesTree(command)), ...again];
  }
}
const elapsed = performance.now() - started;

console.log(`\n${cmds.length} 本中 ${failed.length} 本失敗`);
for (const f of failed) {
  console.log(`\n--- ${f.label} ---`);
  console.log(f.out.split('\n').slice(-12).join('\n'));
}
if (failed.length) {
  console.log('\n**手元で落ちるものもここに出る。**外部の資格情報や BigQuery が要るものは');
  console.log('手元では通らないが、**それを skip に分類して黙らせていない** ——');
  console.log('分類を持つと、本当に落ちたものがそこに紛れる。');
}
if (options['--timings']) {
  const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
  console.log('\n所要時間（長い順）:');
  for (const { label, ms } of times.toSorted((a, b) => b.ms - a.ms)) console.log(`${seconds(ms).padStart(10)}  ${label}`);
  const sum = times.reduce((total, { ms }) => total + ms, 0);
  console.log(`1本ごとの合計 ${seconds(sum)} / かかった時間 ${seconds(elapsed)}（同時に ${jobs} 本まで）`);
}
process.exitCode = failed.length ? 1 : 0;
}
