/**
 * `preflight --changed` が「変わったファイルに関係する検査」を選ぶための判定。
 *
 * 検査ごとの担当表は持たない。検査のコードを読んで、変わったファイルに触れそうかを毎回求める。
 * 次のどれかに当たれば選ぶ（どれも「読むかもしれない」であって「読む」ではない。広めに選ぶ）:
 *
 *   コード      その検査のスクリプト本体・import している物・起動しているスクリプト
 *   名前        コードに、そのファイルの名前が書いてある
 *   フォルダ    コードがそのフォルダを一覧・複写するか、中のファイル名を実行時に組み立てる
 *   ページ      ページを読む検査。HTML と、ページから参照される物（CSS・画像など）が対象
 *   台帳        コードに名前がある台帳（json・yml など）に、そのファイルのパスが載っている
 *   全ファイル  追跡中のファイルを全部見る検査。いつも選ぶ
 *
 * 一時フォルダに作った見本だけを動かす試験は、コードに出る名前のほとんどが見本の中のファイルで、上の判定では
 * 毎回選ばれる。重い試験は、本物から読む物を自分の先頭に1行で書いておく（下の DECLARED）。
 *
 * ここで選び漏れても、CI は全部を回す。手元で見つからないだけで、壊れた物が出ていくことはない。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** 選び方そのもの。ここが変わったときは、選び方を信用せずに全部を回す。 */
const SELECTOR = new Set(['scripts/preflight.mjs', 'scripts/lib/preflight-runner.mjs', 'scripts/lib/preflight-scope.mjs']);

const CODE = /\.(?:mjs|cjs|js|py|sh)$/;
const LEDGER = /\.(?:json|jsonl|yml|yaml|csv|txt)$/;
/** ページから参照されうる物。サイトの外（scripts/ など）には当てない。 */
const PUBLIC_ASSET = /^(?!(?:scripts|growth|data|docs|tools|functions|\.\w+)\/).*\.(?!html$)\w+$/;

const LISTS = /\breaddir(?:Sync)?\b|\bopendir|\bls-files\b|\b(?:collect|walk)HtmlFiles\b|\br?glob(?:Sync)?\(|\bos\.walk\b|\biterdir\b|\bscandir\b|\blistdir\b|\bcp(?:Sync)?\(|\bcopytree\b/;
/** ほかのスクリプトを、名前で起動するか読み込む書き方。 */
const LAUNCHES = /\bspawn(?:Sync)?\b|\bexecFile(?:Sync)?\b|\bexecSync\b|\bfork\(|\bpathToFileURL\b|\bsubprocess\b|\brunpy\b|\bspec_from_file_location\b/;

// 長い識別子の途中から同じ末尾を何度も探さない。先頭で一致しないなら、途中からでも
// 同じ区切りまでしか進めない。DYNAMIC は「'dir', name」の n まで消費するので、
// 直前の一致の続きになりうる2文字目も、これまで通り開始位置にする。
const PATH = String.raw`(?<![\w@.-]{2})(?:[\w@.-]+\/)*[\w@.-]+`;
/** 文字列がフォルダ名で終わっている形。後ろの DYNAMIC は、続きを実行時に決める書き方。 */
const FOLDER = new RegExp(String.raw`(${PATH})\/?(?=['"\`]|\$\{|\*)`, 'g');
const DYNAMIC = new RegExp(String.raw`(${PATH})(?:\/?\$\{|\/\*|\/?['"\`]\s*,\s*[A-Za-z_$\`]|\/['"\`]\s*\+)`, 'g');

const memo = (fn) => {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, fn(key));
    return known.get(key);
  };
};

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${(result.error?.message ?? result.stderr).trim()}`);
  return result.stdout;
}

/** その時点でのファイルの中身。無ければ空。 */
export function textAt(root, ref, file) {
  return spawnSync('git', ['show', `${ref}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '';
}

/** 分かれた所からの変更。コミット済み・未コミット・まだ追跡していない物を合わせる。 */
export function changesSince(root, base) {
  const from = git(root, 'merge-base', base, 'HEAD').trim();
  const list = (...args) => git(root, ...args, '-z').split('\0').filter(Boolean);
  const diff = (...filter) => list('diff', '--name-only', '--no-renames', ...filter, from);
  return {
    from,
    files: [...new Set([...diff(), ...list('ls-files', '--others', '--exclude-standard')])].sort(),
    deleted: diff('--diff-filter=D'),
  };
}

/**
 * 試験の先頭に書く「// 本物から読む物: data/a.json scripts/b.mjs」。import している物のほかに、このリポジトリから
 * 読むか起動するファイルを並べる。あればコードの文面からは推測しない。書き漏れた物が変わったときは、CI だけが気づく。
 */
const DECLARED = /^\/\/ 本物から読む物: *(.*)$/gm;

/**
 * 見本だけでなく、このリポジトリのファイルでも部品を動かす試験に書く「// 部品も本物を読む: 理由」（Python では #）。
 * その試験では、部品が読むフォルダ・ページ・台帳も本物と数える。書き漏れると、手元では選ばれず CI だけが気づく。
 */
const RUNS_ON_REAL = /^(?:\/\/|#) 部品も本物を読む/m;

/** 台帳の "cmd" に書いてあるスクリプト。起動する側のコードには、名前が出てこない。 */
const LISTED_COMMAND = /"cmd"\s*:\s*"(?:(?:node|python3) )?([\w./-]+\.(?:m?js|py|sh))\b/g;

/** 文字列だけを並べた配列。['scripts', 'growth/scripts'] は、1つのパスではなくフォルダの一覧。 */
const STRING_LIST = /\[\s*((?:'[^'\n]*'|"[^"\n]*")(?:\s*,\s*(?:'[^'\n]*'|"[^"\n]*"))*)\s*,?\s*\]/g;

/** 自己試験だけが使うファイル。--check などで動かすときは、読み込む文があっても中身を数えない。 */
const TEST_FILE = /(?:^|[._-])(?:self)?test(?:[._-]|$)/i;
const isTest = (file) => TEST_FILE.test(path.posix.parse(file).name);

/** 文章の中に出てくるファイル名を、使っている物と取り違えないように、説明文と行末のコメントを外す。 */
const DOCSTRING = /^[ \t]*[rR]?("""|''')[^]*?\1/gm;
const TRAILING_COMMENT = /\s(?:\/\/|#)\s.*$/;

/** 起動するスクリプトの書き方: 引用符の中が、パスだけか、node・python3 などで始まるコマンドだけ。 */
const COMMAND = /(['"`])((?:(?:node|python3?|bash|sh)\s[^'"`\n]*)|[^'"`\s]+)\1/g;

/** コードに書いてあること。文字列を並べた形（'a', 'b' や 'a' / 'b'）も a/b と読む。 */
function readCode(source, python) {
  const lines = (python ? source.replace(DOCSTRING, '') : source).split('\n')
    .filter((line) => !/^\s*(?:\/\/|\/?\*|#)/.test(line)).map((line) => line.replace(TRAILING_COMMENT, ''));
  const code = lines.join('\n').replaceAll('\\.', '.');
  const joined = code.replace(/(['"`])\s*[,/]\s*\1/g, '/');
  const listed = [...code.matchAll(STRING_LIST)].flatMap(([, list]) => list.match(/[\w@./-]+/g) ?? []);
  const lists = lines.some((line) => LISTS.test(line) && !/html/i.test(line)); // HTML だけの一覧は「ページ」で見る
  const folders = (pattern) => new Set([...joined.matchAll(pattern)].map(([, name]) => name.replace(/^(?:\.{1,2}\/)+/, '')));
  return {
    code, lists, launches: LAUNCHES.test(code), folders: new Set([...folders(FOLDER), ...listed]), opened: folders(DYNAMIC),
    names: new Set(code.match(/[\w@.-]+/g)),
    commands: new Set([...code.matchAll(COMMAND)].flatMap(([, , text]) => text.match(/[\w@.-]+/g) ?? []).filter((name) => CODE.test(name))),
    pairs: new Set([...joined.matchAll(/(?<![\w@.-])([\w@.-]+)(?=\/([\w@.-]+))/g)].map(([, a, b]) => `${a}/${b}`)),
    // 名前の付かない拡張子（'.json'、/\.ya?ml$/、/\.(?:svg|png)$/）。その種類のファイルを、名前を決めずに扱っている印
    extensions: new Set([...code.matchAll(/(?<![\w@-])\.(\((?:\?:)?[\w|?]+\)|[a-z][\w?]*)/g)]
      .flatMap(([, names]) => names.replace(/^\((?:\?:)?|\)$/g, '').split('|'))
      .flatMap((name) => [name.replace(/\w\?/g, ''), name.replaceAll('?', '')])),
    whole: lines.some((line) => /\bls-files\b/.test(line) && !/\*\.\w/.test(line)),
  };
}

const SELFTEST = /^(?:export )?(?:async )?function selftest\b[^]*?^\}|^def selftest\b[^]*?(?=^\S)/gm;

/** リポジトリのファイルと、その中に書いてあること。どちらも、要る物だけを1回ずつ読む。 */
export function openRepository(root, deleted = []) {
  // 消したファイルも入れておく。消したことに気づくべき検査を、名前で引けるように。
  const files = new Set([...git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean), ...deleted]);
  const byName = new Map();
  const folders = new Set();
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.' && !folders.has(dir); dir = path.posix.dirname(dir)) folders.add(dir);
    const name = path.posix.basename(file);
    if (byName.has(name)) byName.get(name).push(file);
    else byName.set(name, [file]);
  }
  const text = memo((file) => {
    try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch { return ''; }
  });
  const facts = memo((file) => readCode(text(file), file.endsWith('.py')));
  const withoutSelftest = memo((file) => {
    const source = text(file);
    const rest = source.replace(SELFTEST, '');
    return rest === source ? facts(file) : readCode(rest, file.endsWith('.py'));
  });

  const imports = memo((file) => {
    const { code } = facts(file);
    if (!file.endsWith('.py')) {
      return [...code.matchAll(/(?:\bfrom|\bimport\(?|\brequire(?:\.resolve)?\(|\bcreateRequire\([^)]*\)\(|\bnew URL\()\s*(['"`])(\.{1,2}\/[^'"`]+)\1/g)]
        .map(([, , name]) => path.posix.join(path.posix.dirname(file), name))
        .flatMap((name) => [name, `${name}.js`, `${name}.mjs`, `${name}.json`, `${name}/index.js`].find((f) => files.has(f)) ?? []);
    }
    const modules = [...code.matchAll(/^\s*import\s+([\w., ]+)/gm)].flatMap(([, names]) => names.match(/[\w.]+/g));
    for (const [, from, names] of code.matchAll(/^\s*from\s+\.*([\w.]*)\s+import\s+\(?([^)\n#]*)/gm)) {
      modules.push(from, ...(names.match(/\w+/g) ?? []).map((name) => (from ? `${from}.${name}` : name)));
    }
    modules.push(...[...code.matchAll(/['"](\w+_test)['"]/g)].map(([, name]) => name)); // unittest へ名前で渡す形
    return modules.filter(Boolean).map((name) => name.split('.'))
      .flatMap((parts) => [`${parts.join('/')}.py`, ...parts.map((_, n) => `${parts.slice(0, n + 1).join('/')}/__init__.py`)])
      .flatMap((name) => (byName.get(path.posix.basename(name)) ?? []).filter((f) => `/${f}`.endsWith(`/${name}`)));
  });

  /** 台帳に載っているファイルとフォルダ。値の全体か先頭がパスの物だけで、説明文の途中に出る名前は数えない。 */
  const listed = memo((ledger) => {
    const found = new Set();
    const add = (name) => {
      if (files.has(name) || (name.includes('/') && folders.has(name))) found.add(name);
      else if (byName.get(name)?.length === 1) found.add(byName.get(name)[0]);
    };
    // 台帳の値を配列にためず、区切りがあるときだけ先頭のパスも調べる。
    const json = /\.jsonl?$/.test(ledger);
    const pattern = json ? /"((?:[^"\\\n]|\\.)*)"/g : /([\w@./-]+)/g;
    for (const [, raw] of text(ledger).matchAll(pattern)) {
      const value = json ? raw.replace(/^(?:(?:node |python3 )\/?|\/)/, '') : raw;
      add(value);
      const end = value.search(/[#?: ]/);
      if (end !== -1) add(value.slice(0, end));
    }
    return found;
  });

  const commandsIn = memo((ledger) => [...text(ledger).matchAll(LISTED_COMMAND)].map(([, name]) => name));

  /** 試験が「本物から読む物」に並べたファイル。書いていないか、無いファイルが混ざっていれば null（文面から推測する）。 */
  const declared = memo((file) => {
    const lines = [...text(file).matchAll(DECLARED)].map(([, names]) => names);
    const names = lines.join(' ').split(/\s+/).filter(Boolean);
    return lines.length && names.every((name) => files.has(name)) ? names : null;
  });

  const runsOnReal = memo((file) => RUNS_ON_REAL.test(text(file)));

  /** このコードが、そのファイルに触れそうな理由。無ければ null。 */
  const about = memo((file) => {
    const { dir, base, ext } = path.posix.parse(file);
    const parts = dir === '' ? [] : dir.split('/');
    return {
      base, ext: ext.slice(1), root: dir === '', asset: PUBLIC_ASSET.test(file),
      alone: byName.get(base)?.length === 1 || dir === '', // index.html のような、何枚もある名前ではない
      pair: `${parts.at(-1)}/${base}`, parents: parts.map((_, n) => parts.slice(0, n + 1).join('/')),
      inside: parts.flatMap((_, from) => parts.slice(from).map((__, n) => parts.slice(from, from + n + 1).join('/'))),
    };
  });
  const relation = (code, file, real = true) => {
    const { base, ext, root: top, asset, alone, pair, inside } = about(file);
    const folder = inside.some((name) => code.folders.has(name));
    if (code.names.has(base) && (alone || folder || code.pairs.has(pair))) return '名前';
    if (!real) return null;
    if ((folder || top) && code.extensions.has(ext)) return 'フォルダ';
    if ((folder && code.lists) || inside.some((name) => code.opened.has(name))) return 'フォルダ';
    if ((ext === 'html' || asset) && code.extensions.has('html')) return 'ページ';
    return null;
  };
  const isListed = (ledger, file) => listed(ledger).has(file) || about(file).parents.some((dir) => listed(ledger).has(dir));
  return { files, byName, facts, withoutSelftest, imports, commandsIn, declared, runsOnReal, isListed, relation };
}

/** 1つの検査が使うコードと台帳。 */
export function scopeOf({ script, args }, repo) {
  const entries = script === '--test' ? args : [script];
  const test = script === '--test' || args.includes('--selftest') || /[._]test\./.test(script);
  // 自己試験の中にしか出ない名前は、自己試験を回すときだけ数える。
  const view = (file) => (test && entries.includes(file) ? repo.facts(file) : repo.withoutSelftest(file));
  const follow = (queue) => {
    const seen = new Set();
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file) || !repo.files.has(file)) continue;
      seen.add(file);
      if (CODE.test(file)) queue.push(...repo.imports(file).filter((name) => !isTest(name) || (test && (isTest(file) || entries.includes(file)))));
    }
    return [...seen];
  };
  const declared = new Map(test ? entries.map((file) => [file, repo.declared(file)]).filter(([, names]) => names) : []);
  const guessed = entries.filter((file) => !declared.has(file));
  const named = (file, kind, names) => names.filter((name) => kind.test(name)).flatMap((name) => repo.byName.get(name) ?? []);
  const own = follow([...guessed]);
  const launched = own.filter((file) => CODE.test(file) && view(file).launches)
    .flatMap((file) => [...named(file, CODE, [...view(file).commands]), ...named(file, LEDGER, [...view(file).names]).flatMap(repo.commandsIn)])
    .filter((file) => test || !isTest(file));
  const files = new Set(follow([...own, ...launched]));
  const sources = [...files].filter((file) => CODE.test(file) && !SELECTOR.has(file)).map((file) => ({ file, code: view(file) }));
  // 自己試験は、一時フォルダに作った見本で部品を動かす。部品が読むフォルダ・ページ・台帳は、見本の方のもの。
  // 本物を読むのは、試験のコード（分けて置いた試験も）に書いてある所と、部品が名指しするファイル。印のある試験は別。
  const onReal = new Set(test ? follow(entries.filter(repo.runsOnReal)) : []);
  const reads = sources.filter(({ file }) => !test || entries.includes(file) || isTest(file) || onReal.has(file));
  const ledgers = new Set(reads.flatMap(({ file, code }) => named(file, LEDGER, [...code.names])));
  for (const file of follow([...declared].flat(2))) files.add(file);
  return { files, sources, reads: new Set(reads), ledgers: [...ledgers], whole: reads.find(({ code }) => code.whole)?.file };
}

/** その検査が、このファイルに触れそうな理由。無ければ null。 */
export function whyRelated(file, scope, repo) {
  if (scope.files.has(file)) return 'コード';
  for (const used of scope.sources) {
    const why = repo.relation(used.code, file, scope.reads.has(used));
    if (why) return `${why}（${used.file}）`;
  }
  const ledger = scope.ledgers.find((name) => repo.isListed(name, file));
  if (ledger) return `台帳（${ledger}）`;
  return scope.whole ? `全ファイル（${scope.whole}）` : null;
}

/**
 * 変わったファイルに関係する検査を、選んだ理由つきで返す。
 *   required  変えたパスによって CI が必須にする検査（preflight の pullRequestCommands）。関係を調べずに選ぶ
 *   before    分かれた所のワークフローに在った検査。そこに無い物は新しい検査なので、必ず選ぶ
 */
export function selectChecks(commands, { files, before }, repo) {
  const key = ({ runner, script, args }) => [runner, script, ...args].join(' ');
  const known = new Set(before.map(key));
  const selector = files.find((file) => SELECTOR.has(file));
  const reason = (command) => {
    if (selector) return `選び方が変わった（${selector}）`;
    if (command.required) return '変えたパスで CI が必須にする';
    if (!known.has(key(command))) return '新しい検査';
    const scope = scopeOf(command, repo);
    for (const file of files) {
      const why = whyRelated(file, scope, repo);
      if (why) return `${file}: ${why}`;
    }
    return null;
  };
  return commands.map((command) => ({ command, why: reason(command) })).filter(({ why }) => why);
}
