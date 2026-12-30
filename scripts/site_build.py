#!/usr/bin/env python3
"""公開ページを作り直す入口。変えた物から、要る手順だけを正しい順に回す。

  python3 scripts/site_build.py --plan    # 要る手順と理由を見る（何も動かさない）
  python3 scripts/site_build.py --write   # 要る手順を順に回し、最後に崩れていないかを確かめる
  python3 scripts/site_build.py --check   # 要る手順が古くないかだけを見る（書かない）

macOS の python3（3.9）で起動しても、python3.13 か 3.12 で動かし直す。

「変えた物」は、origin/main から分かれた後のコミットと、まだコミットしていない変更。
--base で比べる相手を変える。--all は、変えた物にかかわらず全部の手順を選ぶ。
--jobs は、同時に確かめる手順の数（--write で書く手順は、いつも1つずつ順に回す）。
ページごとに分ける手順（ページの設計・共有の枠・訳のページ）には、子プロセスの上限としても渡す。
この3つは、同時には1つだけ回す。

手順の並びと、その順でなければならない理由は、下の STEPS だけに書く。文書からはここを指す。
ある手順がどのファイルを読むかは、その道具のコードに出てくる名前から求める（reads）。
読むファイルの一覧を、別に手で保守しない。

終了コード: 0 = 済んだ / 1 = 古い物が残っている・手順が失敗した / 2 = 使い方か環境の問題 /
3 = ほかは済んだが、初回表示の CSS が外れたページがある（回すコマンドを表示する）。

ここで回さない物: 訳の追加と取り込み（docs/site-localization.md）、Chromium が要る初回表示の
CSS（scripts/critical_css.py の冒頭）、日付で変わる /autopilot/ の数字（decision-monitor.mjs）。
最後の関門は CI の SEO Validation で、この道具はその代わりではない。
"""
import argparse
import ast
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from site_build_lib.parallel import default_jobs

ROOT = Path(__file__).resolve().parents[1]
FONTS_PYTHON = '~/.venvs/simplememo-fonts/bin/python'
LOADED_BY_PAGES = ('js/', 'memo-inbox/')  # ページが名前で読み込む物。中のクラス名が、CSS の切り出しに効く
QUICK = 30  # 秒。これより短い手順は、書く前にまとめて確かめ、古い物だけを回す
NOT_RESELECTED = {'index.html'}  # 初回表示の CSS を持つが、critical_css.cjs が選び直しを断るページ（REFUSED）


@dataclass(frozen=True)
class Step:
    name: str
    here: str                # この順に置く理由
    write: str               # 作り直すコマンド
    check: str               # 古くないかを見るコマンド（書かない）
    seconds: int             # check のおよその秒数（目安。2026-12-22、8コアの Mac）
    every_page: bool = True  # どのページを変えても要る。False なら、道具の中に名前が出てくるページだけ
    by_page: bool = False    # ページを引数で渡せる（ページの中身を直しただけなら、その分で足りる）
    clean: str = ''          # 古い物があっても 0 で終わる道具が、古い物が無いときに出す文言
    also: tuple = ()         # 道具の中には名前が出てこないが、読む物（置き場所）
    hint: str = ''           # 失敗したときに出す手がかり
    page_pool: bool = False  # ページごとに子プロセスで処理する。--jobs を渡し、同時には1つだけ回す


STEPS = (
    Step('定数', '価格などの値を先に直す。後の手順は、直った後の値を読む',
         'node scripts/sync_constants.js --write', 'node scripts/sync_constants.js --check', 21),
    Step('引用用の資料', 'ページを丸ごと書く道具なので、ページに書き足す手順より先',
         'python3 scripts/build-citation-assets.py', 'python3 scripts/build-citation-assets.py --check', 1, every_page=False),
    Step('言語の head', 'canonical と hreflang。後の手順は head の中身を前提にする',
         'python3 scripts/normalize_i18n_head.py', 'python3 scripts/normalize_i18n_head.py --dry-run', 22, clean='Summary: 0 changed'),
    Step('FAQ の構造化データ', '見えている FAQ から作る。訳の元になる',
         'python3 scripts/inject_faq_schema.py', 'python3 scripts/inject_faq_schema.py --check', 14),
    Step('英語ページの仕上げ', '英語のリンクとパンくず。英語のページと FAQ がそろった後',
         'python3 scripts/finalize_split_pages.py --apply', 'python3 scripts/finalize_split_pages.py --check', 8),
    Step('関連リンク', '本文の下の欄。本文のリンクがそろった後で、欄の CSS も切り出す手順（ページの設計）より先',
         'python3 scripts/related_links.py --write', 'python3 scripts/related_links.py --check', 1),
    Step('言語の初期値', '英語ページの head に1行',
         'python3 scripts/inject_locale_seed.py', 'python3 scripts/inject_locale_seed.py --check', 1),
    Step('アプリのバナー', 'head に1行',
         'python3 scripts/smart-app-banner.py', 'python3 scripts/smart-app-banner.py --check', 12),
    Step('CTA の目印', 'data- 属性を書く。CSS を切り出す手順（ページの設計から後）は、属性の中の名前も見る',
         'node scripts/tag-cta-placements.js --write', 'node scripts/tag-cta-placements.js --check', 5),
    Step('CTA の行き先', '同じく、CSS を切り出す手順より先',
         'node scripts/apply-cpp-ppid.js --write', 'node scripts/apply-cpp-ppid.js --check', 1),
    Step('GA4 の既定', '静的なページで計測を動かさない',
         'node scripts/ga4-static-default-off.mjs --write', 'node scripts/ga4-static-default-off.mjs --check', 2),
    Step('計測タグの版', '計測のスクリプトの版をそろえる',
         'node scripts/enable-sitewide-app-routes.mjs --write', 'node scripts/enable-sitewide-app-routes.mjs', 1, clean='"changed_pages": 0'),
    Step('CSS と JS の版', '?v= を今の中身にそろえる。古い ?v= のままだと、後の手順は CSS を切り出せずに止まる',
         'node scripts/check-css-version.mjs --write', 'node scripts/check-css-version.mjs', 6),
    Step('ページの設計', '共有の枠より先に、本文の骨組みを決める',
         'python3 scripts/sync_page_design.py --write', 'python3 scripts/sync_page_design.py --check', 55, by_page=True, also=LOADED_BY_PAGES, page_pool=True),
    Step('共有の枠', 'ヘッダ・フッタ・言語メニュー。訳のページは、この枠ごと写す',
         'python3 scripts/sync_shared_chrome.py --write', 'python3 scripts/sync_shared_chrome.py --check', 110, by_page=True, also=LOADED_BY_PAGES, page_pool=True),
    Step('トップページ', '日本語と英語のトップは訳の元なので、訳より先',
         f'{FONTS_PYTHON} scripts/perf/build_home.py --write', f'{FONTS_PYTHON} scripts/perf/build_home.py --check', 1, every_page=False, also=LOADED_BY_PAGES,
         hint='専用の Python が要る。作り方は CLAUDE.md の「Homepage performance assets」。'),
    Step('訳のページ', '元のページと共有の物が全部そろってから',
         'python3 scripts/build_site_translations.py --write', 'python3 scripts/build_site_translations.py --check', 340, also=LOADED_BY_PAGES + ('assets/downloads/', 'assets/templates/'),
         hint='訳が足りないと言われたら、docs/site-localization.md の 1〜3 で訳を足してから、もう一度 --write。', page_pool=True),
    Step('開発日誌のフィード', '記事の見出しと日付から作る',
         'python3 scripts/generate_dev_feed.py', 'python3 scripts/generate_dev_feed.py --check', 1, every_page=False),
    Step('サイトマップ', '必ず最後。訳のページの中身が、日付の元になる',
         'python3 scripts/generate_sitemap.py --cache', 'python3 scripts/generate_sitemap.py --check --cache', 90),
)


# ── ある手順がどのファイルを読むか ─────────────────────────────

CODE = ('.py', '.js', '.mjs', '.cjs')
JS_COMMENT = re.compile(r'^\s*(?://|/?\*).*$', re.M)
JS_LOCAL = re.compile(r'''['"](\.{1,2}/[^'"\n]+)['"]''')
TOOL = re.compile(r'''['"]((?:scripts|growth)/[^'"\s]+\.(?:py|js|mjs|cjs))['"]''')
NAME = re.compile(r'[\w.@+-]+(?:/[\w.@+-]+)*')
SETTINGS = re.compile(r'scripts/.+\.(?:json|txt)|data/i18n/diagrams\.json')  # 中に、読むファイルの名前が並ぶ物
FOLDERS = {'assets', 'data', 'js', 'scripts', 'functions'}  # ページではない物の置き場所


def read_script(path, scripts):
    """1つのファイルの (読み込む道具, 中に書いてある文字列)。コメントと docstring は、読む物を表さないので外す。

    別のプロセスとして起動する道具は、道だけの文字列（'scripts/x.py'）で見分ける（inputs）。
    """
    source = path.read_text(encoding='utf-8')
    if path.suffix != '.py':
        text = JS_COMMENT.sub('', source)
        return [path.parent / (name + end) for name in JS_LOCAL.findall(text) for end in ('', '.js', '.mjs', '.cjs')], text
    tree = ast.parse(source)
    prose = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    text, modules = [], []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules += [name.name for name in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules += [node.module] + [f'{node.module}.{name.name}' for name in node.names]
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in prose:
            text.append(f'"{node.value}"')
    files = [name.replace('.', '/') + '.py' for name in modules] + [name.split('.')[0] + '/__init__.py' for name in modules]
    return [folder / name for name in files for folder in (scripts, path.parent)], '\n'.join(text)


@lru_cache(maxsize=None)
def inputs(root, entries):
    """手順の道具（読み込む道具と、道具の設定ファイルも含む）と、その中に書いてある名前。

    starts は、続きを組み立てる名前の先頭（フォルダや 'assets/img/qr-' のような形）。
    """
    code, names, starts = set(), set(), set()
    todo = [root / entry for entry in entries]
    while todo:
        path = Path(os.path.normpath(todo.pop()))
        file = path.relative_to(root).as_posix() if path.is_relative_to(root) else None
        if not file or file in code or not path.is_file():
            continue
        code.add(file)
        if path.suffix not in CODE and not SETTINGS.fullmatch(file):
            continue
        wanted, text = read_script(path, root / 'scripts')
        todo += wanted + [root / tool for tool in TOOL.findall(text)]
        for word in NAME.finditer(text):
            name = word[0].rstrip('.')
            names.add(name)
            if SETTINGS.fullmatch(name):
                todo.append(root / name)
            if '/' in name and text[word.end():word.end() + 2].lstrip('/')[:1] in set('"\'`${*%'):
                starts.add(name)
    return code, names, starts


def reads(root, step, file):
    """この手順の出力が、このファイルで変わりうるか。迷う形は「変わりうる」に倒す。"""
    code, names, starts = inputs(root, tuple(sorted({command.split()[1] for command in (step.write, step.check)})))
    if file in code or file.startswith(step.also) or (step.every_page and file.endswith('.html')):
        return True
    parts = file.split('/')
    if (parts[0] in ('scripts', 'growth') and file.endswith(CODE)) or (parts[0] != 'assets' and file.endswith('.md')):
        return False  # 使う道具は、たどれば全部 code に入っている。文書の名前は、案内の文に出てくるだけ
    tails = ['/'.join(parts[i:]) for i in range(len(parts))]
    if any(tail in names for tail in tails if tail != 'index.html' or len(parts) == 1):
        return True
    # 'en/devlog' のようなページの道は、ページにだけ当てる
    return (parts[0] in FOLDERS or file.endswith('.html')) and any(file[:end] in starts for end in range(1, len(file)))


# ── 何が変わったか ────────────────────────────────────

def git(root, *args):
    return subprocess.run(['git', *args], cwd=root, check=True, capture_output=True, text=True).stdout


def changed_since(root, base):
    """base から分かれた所と、そこから変わったファイル {道: 'A' 足した / 'M' 直した / 'D' 消した}。"""
    start = git(root, 'merge-base', base, 'HEAD').strip()
    fields = git(root, 'diff', '--name-status', '-z', '--no-renames', start).split('\0')[:-1]
    found = dict(zip(fields[1::2], fields[::2]))
    found.update((file, 'A') for file in git(root, 'ls-files', '-z', '--others', '--exclude-standard').split('\0')[:-1])
    return start, found


class Files:
    """手順の前後で中身が変わったファイルを知る。同じ中身の書き直しは数えない。"""

    def __init__(self, root):
        self.root, self.seen = root, {}
        self.changed()

    def changed(self):
        before, self.seen = self.seen, {}
        for file in git(self.root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')[:-1]:
            path = self.root / file
            if not path.is_file():
                continue
            stat = path.stat()
            stamp = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
            known = before.get(file)
            digest = known[1] if known and known[0] == stamp else hashlib.sha256(path.read_bytes()).digest()
            self.seen[file] = (stamp, digest)
        found = {file: 'M' if file in before else 'A' for file, (_, digest) in self.seen.items()
                 if file not in before or before[file][1] != digest}
        found.update((file, 'D') for file in before if file not in self.seen)
        return found


# ── 手順を選んで回す ───────────────────────────────────

class Build:
    def __init__(self, root=ROOT, steps=STEPS, base='origin/main', everything=False, jobs=4):
        self.root, self.all_steps, self.everything, self.jobs = root, steps, everything, jobs
        self.start, self.changes = changed_since(root, base)

    def why(self, step):
        return [file for file in sorted(self.changes) if reads(self.root, step, file)]

    def needed(self):
        return [step for step in self.all_steps if self.everything or self.why(step)]

    def pages(self, step):
        """中身を直したページだけなら、その一覧。ページの増減や共有の物の変更があれば None（全ページ）。"""
        files = self.why(step)
        only_edits = all(file.endswith('.html') and self.changes[file] == 'M' for file in files)
        return files if step.by_page and only_edits and not self.everything else None

    def seconds(self, step):
        return 1 if self.pages(step) else step.seconds

    def run(self, step, form):
        """1つ回して (成功したか, 出力, 秒)。"""
        tool, *args = getattr(step, form).split()
        tool = sys.executable if tool == 'python3' else os.path.expanduser(tool)
        if step.page_pool:
            args.extend(['--jobs', str(min(self.jobs, default_jobs()))])
        began = time.monotonic()
        try:
            done = subprocess.run([tool, *args, *(self.pages(step) or ())], cwd=self.root, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            passed, output = done.returncode == 0, done.stdout
        except FileNotFoundError:
            passed, output = False, f'{tool} が無い\n'
        if form == 'check' and step.clean not in output:
            passed = False
        return passed, output, time.monotonic() - began

    def stale(self, steps):
        """確かめて、通らなかった手順を (手順, 出力) で返す。確かめる形は書かないので、同時に回す。

        ページごとに子プロセスで処理する手順（page_pool）は、1つの枠で順に回す。ほかの手順は待たない。
        """
        def one(step):
            passed, output, took = self.run(step, 'check')
            print(f'  {"✓" if passed else "✗ 古い"} {step.name}（{took:.0f}秒）', flush=True)
            return passed, output
        with ThreadPoolExecutor(self.jobs) as pool:
            pages = pool.submit(lambda: {step: one(step) for step in steps if step.page_pool})
            others = {step: pool.submit(one, step) for step in steps if not step.page_pool}
        results = {**pages.result(), **{step: done.result() for step, done in others.items()}}
        return [(step, results[step][1]) for step in steps if not results[step][0]]

    def check(self, steps):
        """古い手順があれば、その出力を見せて False。"""
        problems = self.stale(steps)
        for step, output in problems:
            show_failure(step, 'check', output)
        return not problems

    def write(self):
        """上から順に回し、最後に確かめる。

        確かめるのは、短い手順と、回した後に別の手順が読む物を変えた手順。長い手順を
        回した直後にもう一度確かめることはしない（書く形と確かめる形は、同じ計算をする）。
        """
        files = Files(self.root)
        quick = [step for step in self.needed() if self.seconds(step) <= QUICK]
        if quick:
            print('▶ 短い手順は、先に確かめる', flush=True)
        fresh = set(quick) - {step for step, _ in self.stale(quick)}
        for step in self.all_steps:
            if step in fresh or step not in self.needed():
                continue
            print(f'▶ {step.name} …', flush=True)
            passed, output, took = self.run(step, 'write')
            changed = files.changed()
            for file, status in changed.items():
                self.changes[file] = 'A' if self.changes.get(file) == 'A' and status == 'M' else status
            if not passed:
                show_failure(step, 'write', output)
                return False
            fresh = {other for other in fresh if not any(reads(self.root, other, file) for file in changed)}
            if step not in quick:
                fresh.add(step)
            print(f'  {took:.0f}秒。変わったファイル: {summary(changed)}')
        again = [step for step in self.needed() if step not in fresh]
        if again:
            print('▶ 最後に確かめる', flush=True)
        return self.check(again)

    def first_paint(self):
        """初回表示の CSS（scripts/critical_css.py）を持つページと、分かれた所では効いていたのに、いまの中身で外れたページ。"""
        listing = self.root / 'scripts/perf/critical-css.json'
        routes = json.loads(listing.read_text(encoding='utf-8')) if listing.is_file() else {}
        lost = []
        for page in sorted(set(routes) & set(self.changes)):
            path = self.root / page
            active = path.read_text(encoding='utf-8').count('data-critical-css=') if path.is_file() else 0
            if active < len(routes[page]['sheets']):
                old = subprocess.run(['git', 'show', f'{self.start}:{page}'], cwd=self.root, capture_output=True, text=True)
                if active < old.stdout.count('data-critical-css='):
                    lost.append(page)
        return list(routes), lost

    def untracked_pages(self):
        return git(self.root, 'ls-files', '-z', '--others', '--exclude-standard', '*.html').split('\0')[:-1]


# ── 画面に出す ──────────────────────────────────────

def summary(files, most=4):
    names = sorted(files)
    return f'{len(names)}件 ' + ' '.join(names[:most]) + (' …' if len(names) > most else '') if names else '無い'


def show_failure(step, form, output):
    print(f'✗ {step.name}: {"古い" if form == "check" else "失敗した"}（{getattr(step, form)}）')
    print('\n'.join('    ' + line for line in output.strip().splitlines()[-25:]))
    if step.hint or form == 'check':
        print('  ' + (step.hint or f'直すには: {step.write}'))


def show_first_paint(listed, lost):
    redo = [page for page in lost if page not in NOT_RESELECTED]
    print(f'初回表示の CSS が外れたページがある（見た目は同じだが、最初の表示が遅くなる）: {summary(lost)}')
    if redo:
        print('  Chromium で選び直してから、もう一度 --write:\n'
              '  node scripts/perf/critical_css.cjs ' + ('--all' if len(redo) > len(listed) / 2 else ' '.join(redo)))
    if len(redo) < len(lost):
        print('  日本語のトップは、この道具では選び直せない（critical_css.cjs の REFUSED）。このまま出すなら --allow-blocking-css')


def show_plan(build):
    steps = build.needed()
    for number, step in enumerate(steps, 1):
        reason = step.here if build.everything else f'変わった物: {summary(build.why(step), 3)}'
        only = '（変えたページだけ）' if build.pages(step) else ''
        print(f'{number:3}. {step.name}（約{build.seconds(step)}秒）… {reason}\n     {step.write}{only}')
    others = [step.name for step in build.all_steps if step.every_page and step not in steps]
    if steps and others:
        print('これらがページを書き換えたときは、次も回す: ' + '、'.join(others))
    print(f'{len(steps)}手順。確かめる時間を足すと約{sum(map(build.seconds, steps))}秒（--check は同時に回す）。'
          if steps else '作り直す物は無い。')


# ── 入口 ────────────────────────────────────────

def options(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--plan', action='store_true', help='要る手順と理由を見る')
    mode.add_argument('--write', action='store_true', help='要る手順を順に回す')
    mode.add_argument('--check', action='store_true', help='要る手順が古くないかを見る')
    mode.add_argument('--selftest', action='store_true', help='この道具の自己試験（scripts/site_build_test.py）')
    parser.add_argument('--all', action='store_true', help='変えた物にかかわらず、全部の手順を選ぶ')
    parser.add_argument('--base', default='origin/main', help='どこからの変更を見るか（既定: origin/main）')
    parser.add_argument('--jobs', type=int, default=4, help='同時に回す手順の数。ページごとに分ける手順には、子プロセスの上限としても渡す（既定: 4）')
    parser.add_argument('--allow-blocking-css', action='store_true', help='初回表示の CSS が外れたページがあっても 0 で終わる')
    return parser.parse_args(argv)


def main(args, root=ROOT, steps=STEPS):
    try:
        build = Build(root, steps, args.base, args.all, max(1, args.jobs))
    except subprocess.CalledProcessError as error:
        print(f'比べる相手 {args.base} が見つからない（--base で指定する）: {error.stderr.strip()}')
        return 2
    print(f'変えた物: {summary(build.changes)}')
    if args.plan:
        show_plan(build)
        return 0
    if new := build.untracked_pages():
        print(f'先に git add する（共有の枠などの道具は、git に入っているページだけを見る）: {summary(new, 20)}')
        return 2
    passed = build.check(build.needed()) if args.check else build.write()
    if new := build.untracked_pages():
        print(f'新しいページができた。git add してから、もう一度 --write: {summary(new, 20)}')
        passed = False
    listed, lost = build.first_paint()
    if lost:
        show_first_paint(listed, lost)
    if not passed:
        return 1
    if lost and not args.allow_blocking_css:
        return 3
    print('済んだ。')
    return 0


if __name__ == '__main__':
    if sys.version_info < (3, 12):  # CI と同じ版から。古い版では、正しいファイルを誤って落とす道具がある
        for name in ('python3.13', 'python3.12'):
            try:
                os.execvp(name, [name, *sys.argv])
            except FileNotFoundError:
                continue
        raise SystemExit('Python 3.12 以上が要る（macOS なら brew install python@3.13）')
    chosen = options()
    if chosen.selftest:
        import site_build_test
        raise SystemExit(site_build_test.run())
    raise SystemExit(main(chosen))
