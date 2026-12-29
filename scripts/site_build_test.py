"""scripts/site_build.py の自己試験。

手順の表が CI と食い違わないこと、変えた物から選ぶ手順、回す順番を確かめる。
回す側は、小さな見本の道具とページを置いた一時リポジトリで試す（このリポジトリのページは書かない）。
手順の道具が共通で使う部品の試験（site_build_lib_test.py）も、一緒に回す。

  python3 scripts/site_build.py --selftest
"""
import ast
import contextlib
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import site_build as sb
from site_build import Step

BY_NAME = {step.name: step for step in sb.STEPS}


class Table(unittest.TestCase):
    """手順の表そのもの。"""

    # CI が --check を回す Python のうち、公開ページを作る道具ではない物
    NOT_A_STEP = {
        'scripts/codex-routine-observer.py',  # 運転の台帳
        'scripts/page_css_inline.py',         # 「ページの設計」が、同じ切り出しをページごとに行う
    }
    # generators.json の、別名で同じ道具を呼ぶ入口
    SAME_TOOL = {'scripts/sync-shared-chrome.mjs': 'scripts/sync_shared_chrome.py'}

    def tools(self):
        return {command.split()[1] for step in sb.STEPS for command in (step.write, step.check)}

    def test_every_page_generator_ci_checks_has_a_step(self):
        workflow = (sb.ROOT / '.github/workflows/seo-check.yml').read_text(encoding='utf-8')
        checked = set(re.findall(r'python3 (scripts/[\w./-]+\.py) --check(?![\w-])', workflow))
        self.assertGreater(len(checked), 8)
        self.assertEqual(checked - self.tools() - self.NOT_A_STEP, set(), 'STEPS に足す')
        ledger = json.loads((sb.ROOT / 'data/generators.json').read_text(encoding='utf-8'))
        writers = {row['cmd'].split()[0] for row in ledger['run'] if any(name.endswith('*.html') for name in row['writes'])}
        self.assertGreater(len(writers), 3)
        self.assertEqual({self.SAME_TOOL.get(tool, tool) for tool in writers} - self.tools(), set(), 'STEPS に足す')

    def test_commands_exist_and_take_the_options_used(self):
        for step in sb.STEPS:
            for command in (step.write, step.check):
                _, tool, *flags = command.split()
                source = (sb.ROOT / tool).read_text(encoding='utf-8')
                for flag in flags:
                    self.assertIn(flag, source, command)
            self.assertNotEqual(step.write, step.check, step.name)

    def test_old_python_can_read_the_entry_and_switch_to_a_new_one(self):
        # macOS の python3 は 3.9。読めなければ、新しい版で起動し直す所まで届かない
        ast.parse((sb.ROOT / 'scripts/site_build.py').read_text(encoding='utf-8'), feature_version=(3, 9))

    def test_order_that_must_hold(self):
        names = [step.name for step in sb.STEPS]
        for chain in (['定数', '引用用の資料', '言語の head'],
                      ['CTA の目印', 'CTA の行き先', 'ページの設計'],
                      ['英語ページの仕上げ', '関連リンク', 'ページの設計', '訳のページ'],
                      ['CSS と JS の版', 'ページの設計', '共有の枠', 'トップページ', '訳のページ', 'サイトマップ']):
            self.assertEqual([name for name in names if name in chain], chain)
        self.assertEqual(names[-1], 'サイトマップ')


    def test_steps_limited_to_pages_read_no_other_page(self):
        # 直したページだけを回して足りるのは、ほかのページの中身を見ない道具だけ
        probe = ('import runpy, sys\nopened = set()\nsys.path.insert(0, "scripts")\n'
                 'sys.addaudithook(lambda event, args: opened.add(str(args[0])) if event == "open" and str(args[0]).endswith(".html") else None)\n'
                 'sys.argv = sys.argv[1:]\ntry: runpy.run_path(sys.argv[0], run_name="__main__")\nexcept SystemExit: pass\n'
                 'print("opened:", *sorted(opened))')
        for step in sb.STEPS:
            for page in ('index.html', 'blog/obsidian-iphone-memo.html', 'ko/obsidian/index.html') if step.by_page else ():
                with self.subTest(step=step.name, page=page):
                    done = subprocess.run([sys.executable, '-c', probe, *step.check.split()[1:], page], cwd=sb.ROOT, capture_output=True, text=True)
                    opened = done.stdout.rpartition('opened:')[2].split()
                    self.assertEqual([Path(sb.ROOT, name) for name in opened], [sb.ROOT / page], done.stderr)


class Selection(unittest.TestCase):
    """変えた物から選ぶ手順（このリポジトリの実際の道具を読んで求める）。"""

    def steps_for(self, file):
        return {step.name for step in sb.STEPS if sb.reads(sb.ROOT, step, file)}

    def test_files_and_the_steps_they_need(self):
        shared = {'CSS と JS の版', 'ページの設計', '共有の枠', '訳のページ'}
        for file, wanted, unwanted in (
            ('blog/obsidian-iphone-memo.html', {'定数', 'FAQ の構造化データ', 'CTA の目印', 'サイトマップ'} | shared, {'トップページ', '開発日誌のフィード'}),
            ('index.html', {'トップページ', '訳のページ', 'サイトマップ'}, set()),
            ('ar/index.html', {'サイトマップ'}, {'トップページ'}),
            ('en/devlog/index.html', {'開発日誌のフィード'}, {'トップページ'}),
            ('en/devlog/feed.xml', {'開発日誌のフィード'}, shared | {'サイトマップ'}),
            ('assets/css/site-chrome.css', shared, {'サイトマップ', 'FAQ の構造化データ'}),
            ('assets/css/home-editorial.css', {'CSS と JS の版', 'トップページ'}, {'サイトマップ'}),
            ('js/i18n/ko/a-new-script.js', shared - {'CSS と JS の版'}, {'サイトマップ'}),
            ('data/site-constants.json', {'定数', '引用用の資料', 'アプリのバナー'}, {'サイトマップ'}),
            ('data/i18n/pages.json', {'言語の head', '共有の枠', '訳のページ', 'サイトマップ'}, {'定数'}),
            ('data/i18n/translations/ko.json', {'訳のページ'}, {'共有の枠', 'サイトマップ'}),
            ('data/topic-clusters.json', {'関連リンク', '訳のページ'}, {'共有の枠', 'サイトマップ'}),
            ('assets/img/autopilot/autonomy-timeline.svg', {'訳のページ'}, {'共有の枠', 'サイトマップ'}),  # 訳した図を作る元
            ('data/cpp-map.json', {'CTA の行き先'}, {'サイトマップ'}),
            ('scripts/site_locales.py', {'共有の枠', '訳のページ'}, {'サイトマップ', '定数'}),   # 読み込まれる道具
            ('scripts/lib/site-files.js', {'定数', 'CTA の目印'}, {'訳のページ'}),               # require される道具
            ('scripts/perf/verify_home.py', {'CSS と JS の版'}, {'訳のページ'}),                 # 別のプロセスとして動く道具
            ('scripts/perf/critical-css.json', shared, {'サイトマップ'}),
            ('scripts/generate_sitemap.py', {'サイトマップ'}, shared),
        ):
            with self.subTest(file=file):
                got = self.steps_for(file)
                self.assertEqual(wanted - got, set(), '要る手順が選ばれない')
                self.assertEqual(unwanted & got, set(), '要らない手順が選ばれる')

    def test_css_named_only_in_a_settings_file(self):
        settings = (sb.ROOT / 'scripts/perf/search-css-profiles.json').read_text(encoding='utf-8')
        self.assertIn('ページの設計', self.steps_for(re.search(r'assets/top-speed/section-\w+\.css', settings)[0]))

    def test_unrelated_files_need_nothing(self):
        for file in ('CLAUDE.md', 'docs/site-localization.md', 'scripts/preflight.mjs', 'data/autopilot-status.json',
                     'growth/lib/analytics.test.mjs', '.github/workflows/seo-check.yml', 'scripts/site_build.py'):
            with self.subTest(file=file):
                self.assertEqual(self.steps_for(file), set())


# ── 回す側: 見本の道具は、起動されるたびに ../log へ1行書く ─────────────

TOOL = '''import subprocess, sys
from pathlib import Path
name, form, pages = Path(__file__).stem, sys.argv[1], sys.argv[2:]
with open('../log', 'a') as log: log.write(' '.join([name, *sys.argv[1:]]) + '\\n')
tracked = subprocess.check_output(['git', 'ls-files', '*.html'], text=True).split()
stale = 0
def put(path, text):
    global stale
    path = Path(path)
    if not path.is_file() or path.read_text() != text:
        stale += 1
        if form == '--write': path.parent.mkdir(exist_ok=True); path.write_text(text)
'''
FRAME = TOOL + '''
shared = Path('data/frame.txt').read_text()
for page in pages or tracked:
    put(page, Path(page).read_text().split('<!--')[0] + '<!--' + shared + '-->')
stuck = any('STUCK' in Path(page).read_text() for page in pages or tracked)
sys.exit((stale > 0 or stuck) and form == '--check')
'''
COPIES = TOOL + '''
for page in tracked:
    if page.startswith('ko/'): continue
    text = Path(page).read_text()
    if 'BROKEN' in text: sys.exit('no translation for ' + page)
    put('ko/' + page, text.replace('<p>', '<p lang="ko">'))
sys.exit(stale > 0 and form == '--check')
'''
LISTING = TOOL + '''
put('map.txt', '\\n'.join(sorted(tracked + [str(p) for p in Path('ko').glob('*.html')]))
    + '\\n' + str(sum(len(Path(p).read_text()) for p in tracked)))
print('Summary:', stale, 'changed')
'''
SAMPLE = (
    Step('枠', '', 'python3 scripts/frame.py --write', 'python3 scripts/frame.py --check', 60, by_page=True),
    Step('写し', '', 'python3 scripts/copies.py --write', 'python3 scripts/copies.py --check', 60, hint='訳を足す'),
    Step('一覧', '', 'python3 scripts/listing.py --write', 'python3 scripts/listing.py --check', 60, clean='Summary: 0 changed'),
)


def git(root, *args):
    subprocess.run(['git', '-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'commit.gpgsign=false',
                    '-c', 'core.hooksPath=/dev/null', *args], cwd=root, check=True, capture_output=True)


def commit(root):
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'x')


class Running(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """全部の手順が済んだ状態のリポジトリを1つ作る。試験ごとに、その写しを使う。"""
        cls.sample = Path(tempfile.mkdtemp())
        cls.addClassCleanup(shutil.rmtree, cls.sample)
        site = cls.sample / 'site'
        for file, text in {'scripts/frame.py': FRAME, 'scripts/copies.py': COPIES, 'scripts/listing.py': LISTING,
                           'data/frame.txt': 'v1', 'a.html': '<p>a', 'b.html': '<p>b', 'README.md': 'x',
                           'scripts/perf/critical-css.json': '{}'}.items():
            (site / file).parent.mkdir(parents=True, exist_ok=True)
            (site / file).write_text(text)
        git(site, 'init', '-q', '-b', 'main')
        for tool in ('frame', 'copies', 'frame', 'copies', 'listing'):
            subprocess.run([sys.executable, f'scripts/{tool}.py', '--write'], cwd=site, check=True, capture_output=True)
            git(site, 'add', '-A')
        commit(site)

    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder)
        self.root = self.folder / 'site'
        shutil.copytree(self.sample / 'site', self.root)

    def edit(self, file, text):
        (self.root / file).write_text(text)

    def test_whole_site_tools_share_the_limit_for_checks_and_writes(self):
        tools = [step for step in sb.STEPS if step.page_pool]
        self.assertEqual([step.name for step in tools], ['ページの設計', '共有の枠', '訳のページ'])
        for jobs, limit, expected in [(1, 8, '1'), (3, 8, '3'), (16, 8, '8'), (4, 1, '1')]:
            build = sb.Build(self.root, base='main', everything=True, jobs=jobs)
            with patch.object(sb, 'default_jobs', return_value=limit), patch.object(sb.subprocess, 'run') as run:
                for step in tools:
                    for form in ('check', 'write'):
                        build.run(step, form)
                        self.assertEqual(run.call_args.args[0][-2:], ['--jobs', expected])

    def test_page_tools_take_turns_and_the_other_steps_do_not_wait(self):
        build = sb.Build(self.root, base='main', everything=True, jobs=2)
        steps = [SAMPLE[0], BY_NAME['共有の枠'], SAMPLE[1], BY_NAME['訳のページ'], SAMPLE[2]]
        to_run, others_done = [step for step in steps if not step.page_pool], threading.Event()
        live, seen = [], []

        def check(step, form):
            if step.page_pool:
                live.append(step)
                seen.append((len(live), others_done.wait(10)))
                live.remove(step)
            else:
                to_run.remove(step)
                if not to_run:
                    others_done.set()
            return False, step.name, 0

        with patch.object(build, 'run', side_effect=check), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(build.stale(steps), [(step, step.name) for step in steps])
        self.assertEqual(seen, [(1, True), (1, True)])

    def run_tool(self, *flags, steps=SAMPLE):
        """(終了コード, 画面の文字, 動いた道具) を返す。"""
        (self.folder / 'log').write_text('')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sb.main(sb.options([*flags, '--base', 'main', '--jobs', '1']), self.root, steps)
        return code, out.getvalue(), (self.folder / 'log').read_text().splitlines()

    def test_nothing_runs_when_nothing_needs_it(self):
        self.edit('README.md', 'changed')
        for form in ('--write', '--check'):
            self.assertEqual(self.run_tool(form)[::2], (0, []))
        self.assertIn('作り直す物は無い', self.run_tool('--plan')[1])

    def test_plan_starts_nothing(self):
        self.edit('a.html', '<p>new')
        code, text, started = self.run_tool('--plan')
        self.assertEqual((code, started), (0, []))
        self.assertLess(text.index('枠'), text.index('写し'))
        self.assertIn('変わった物: 1件 a.html\n     python3 scripts/frame.py --write（変えたページだけ）', text)
        self.assertEqual(text.count('（変えたページだけ）'), 1)

    def test_page_edit_runs_in_order_and_rechecks_what_a_later_step_changed(self):
        self.edit('a.html', '<p>new')
        self.assertEqual(self.run_tool('--check')[0], 1)
        code, _, started = self.run_tool('--write')
        self.assertEqual(code, 0)
        self.assertEqual(started, [
            'frame --check a.html',    # 直したページの分だけなら短いので、先に確かめる
            'frame --write a.html',
            'copies --write',
            'listing --write',
            'frame --check a.html ko/a.html',  # 「写し」が ko/a.html を変えたので、最後に確かめ直す
        ])
        self.assertEqual((self.root / 'ko/a.html').read_text(), '<p lang="ko">new<!--v1-->')
        self.assertEqual(self.run_tool('--check')[0], 0)

    def test_step_that_was_fine_is_rechecked_when_a_later_step_changes_its_pages(self):
        self.edit('a.html', '<p>new<!--v1-->')
        self.assertEqual(self.run_tool('--write')[::2], (0, [
            'frame --check a.html', 'copies --write', 'listing --write', 'frame --check a.html ko/a.html']))

    def test_second_write_changes_nothing(self):
        self.edit('data/frame.txt', 'v2')
        self.assertEqual(self.run_tool('--write')[0], 0)
        before = sb.Files(self.root)
        self.assertEqual(self.run_tool('--write', '--all')[0], 0)
        self.assertEqual(before.changed(), {})

    def test_shared_input_or_new_page_means_every_page(self):
        self.edit('data/frame.txt', 'v2')
        self.edit('a.html', '<p>new')
        self.assertIn('frame --write', self.run_tool('--write')[2])
        commit(self.root)
        self.edit('c.html', '<p>c')
        git(self.root, 'add', 'c.html')
        code, text, started = self.run_tool('--write')
        self.assertIn('frame --write', started)
        self.assertEqual(code, 1, '「写し」が作った ko/c.html は、まだ git に入っていない')
        self.assertIn('ko/c.html', text)
        git(self.root, 'add', '-A')
        self.assertEqual(self.run_tool('--write')[0], 0)

    def test_page_outside_git_stops_before_anything_runs(self):
        self.edit('c.html', '<p>c')
        self.assertEqual(self.run_tool('--write')[::2], (2, []))

    def test_write_that_leaves_its_own_check_failing_is_a_failure(self):
        self.edit('a.html', '<p>STUCK')
        code, _, started = self.run_tool('--write', steps=SAMPLE[:1])
        self.assertEqual((code, started), (1, ['frame --check a.html', 'frame --write a.html', 'frame --check a.html']))

    def test_first_failure_stops_the_rest(self):
        self.edit('a.html', '<p>BROKEN')
        code, text, started = self.run_tool('--write')
        self.assertEqual(code, 1)
        self.assertNotIn('listing --write', started)
        self.assertIn('no translation for a.html', text)
        self.assertIn('訳を足す', text)

    def test_tool_that_always_exits_0_is_read_by_its_text(self):
        self.edit('map.txt', 'old')
        code, text, _ = self.run_tool('--check')
        self.assertEqual(code, 1)
        self.assertIn('Summary: 1 changed', text)

    def test_lost_first_paint_css_is_reported(self):
        self.edit('scripts/perf/critical-css.json', json.dumps({'a.html': {'sheets': [{}]}, 'b.html': {'sheets': [{}]}}))
        self.edit('a.html', '<p data-critical-css="x">a')
        self.run_tool('--write')
        commit(self.root)
        self.edit('a.html', '<p>a<b>')
        self.edit('b.html', '<p>b<b>')  # こちらは前から外れているので、出さない
        code, text, _ = self.run_tool('--write')
        self.assertEqual(code, 3)
        self.assertIn('critical_css.cjs a.html\n', text)
        self.assertNotIn('選び直せない', text)
        self.assertEqual(self.run_tool('--write', '--allow-blocking-css')[0], 0)

    def test_first_paint_command_is_one_the_browser_tool_accepts(self):
        pages = [f'{name}.html' for name in 'abcde']
        for lost, command in ((pages[:2], 'a.html b.html'), (pages[:3], '--all'), (['index.html'], None), (['a.html', 'index.html'], 'a.html')):
            with self.subTest(lost=lost), contextlib.redirect_stdout(io.StringIO()) as out:
                sb.show_first_paint(pages, lost)
            self.assertEqual(re.findall('critical_css.cjs ([a-z-].*)', out.getvalue()), [command] if command else [])
            self.assertEqual('選び直せない' in out.getvalue(), 'index.html' in lost)
        refused = re.search(r'REFUSED = new Set\(\[(.*?)\]\)', (sb.ROOT / 'scripts/perf/critical_css.cjs').read_text(encoding='utf-8'))[1]
        listed = json.loads((sb.ROOT / 'scripts/perf/critical-css.json').read_text(encoding='utf-8'))
        self.assertEqual({page for page in re.findall("'(.*?)'", refused) if page in listed}, sb.NOT_RESELECTED)

    def test_unknown_base_is_an_error(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sb.main(sb.options(['--check', '--base', 'no-such-ref']), self.root, SAMPLE), 2)


def run():
    suite = unittest.defaultTestLoader.loadTestsFromNames([__name__, 'site_build_lib_test', 'shared_parts_test'])
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1


if __name__ == '__main__':
    raise SystemExit(run())
