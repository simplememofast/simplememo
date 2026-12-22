"""The three commands that keep the shared parts of every page current: what they print, return and write.

They run on pages in a temporary folder (a page may be named by its full path), with the real
stylesheets. Run by: python3 scripts/site_build.py --selftest
"""
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from site_build_lib.assets import asset_url

ROOT = Path(__file__).resolve().parent.parent
DESIGN, CHROME, INLINE = 'sync_page_design.py', 'sync_shared_chrome.py', 'page_css_inline.py'


def page(title='見出し', body_class=''):
    """A page as an author writes it: no shared part is there yet."""
    return f'''<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="{asset_url(ROOT, 'assets/css/style.min.css')}">
</head><body{body_class}><nav class="global-nav"><a class="global-nav__logo" href="/">Old</a><ul id="navLinks"><li><a href="/guides/">Guide</a></li></ul>\
<button class="global-nav__hamburger">Menu</button></nav>
<main><h1>{title}</h1><section><h2>はじめに</h2><p>本文</p></section></main>
<footer class="footer"><nav><a href="/privacy">Privacy</a></nav></footer></body></html>
'''


def unused_name(text):
    """A class of the main stylesheet that the page does not have."""
    names = re.findall(r'\.([a-z][\w-]+)', (ROOT / 'assets/css/style.min.css').read_text())
    return min(name for name in names if name not in text)


class CommandTest(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder)

    def write(self, name, text):
        path = self.folder / name
        path.write_text(text)
        return str(path)

    def run_tool(self, tool, *args):
        done = subprocess.run([sys.executable, 'scripts/' + tool, *args], cwd=ROOT, capture_output=True, text=True)
        return done.returncode, done.stdout, done.stderr

    def finished(self, *names):
        """Pages with every shared part in place, their CSS carried inline."""
        pages = [self.write(name, page(name)) for name in names]
        for tool in (DESIGN, CHROME, INLINE):
            self.assertEqual(self.run_tool(tool, '--write', *pages)[::2], (0, ''))
        return pages

    def test_design_and_chrome_say_which_pages_are_stale_and_renew_only_their_part(self):
        for tool, title, part in ((DESIGN, 'Page design', 'site-design.css'), (CHROME, 'Shared chrome', 'data-site-footer')):
            with self.subTest(tool=tool):
                first, second = self.write('b.html', page('b')), self.write('a.html', page('a'))
                self.assertEqual(self.run_tool(tool, '--check', first, second),
                                 (1, f'{title}: 2 stale pages\n{first}\n{second}\n', ''))
                self.assertEqual(Path(first).read_text(), page('b'))
                self.assertEqual(self.run_tool(tool, '--write', first), (0, f'{title}: 1 updated pages\n', ''))
                self.assertIn(part, Path(first).read_text())
                self.assertEqual(self.run_tool(tool, '--check', first, second), (1, f'{title}: 1 stale pages\n{second}\n', ''))
                self.assertEqual(self.run_tool(tool, '--check', first), (0, f'{title}: 0 stale pages\n', ''))

    def test_a_page_the_tool_cannot_judge_stops_it(self):
        good = self.write('good.html', page())
        bad = self.write('bad.html', page(body_class=' class="sm-editorial"'))
        last = self.write('last.html', page())
        for tool, message, written in ((DESIGN, 'Editorial design is not registered', True), (CHROME, 'Editorial chrome is not registered', False)):
            with self.subTest(tool=tool):
                before = Path(good).read_text()
                for form in ('--check', '--write'):
                    code, out, err = self.run_tool(tool, form, good, bad, last)
                    self.assertEqual((code, out), (1, ''))
                    self.assertEqual(err.splitlines()[-1], f'ValueError: {message} for {bad}')
                # The design is written page by page; the chrome only when every page could be judged.
                self.assertEqual(Path(good).read_text() != before, written)
                self.assertEqual(Path(last).read_text(), page())

    def test_inline_css_reports_links_and_stale_cuts(self):
        path = self.write('a.html', page())
        for tool in (DESIGN, CHROME):
            self.run_tool(tool, '--write', path)
        linked = Path(path).read_text()
        self.assertEqual(self.run_tool(INLINE, '--check', path), (0, 'Inline page CSS: 0 stale pages; 1 pages still use links\n', ''))
        self.assertEqual(self.run_tool(INLINE, '--write', path), (0, 'Inline page CSS: 1 updated pages\n', ''))
        self.assertNotIn('<link rel="stylesheet"', Path(path).read_text())
        self.assertEqual(self.run_tool(INLINE, '--check', path), (0, 'Inline page CSS: 0 stale pages; 0 pages still use links\n', ''))
        self.assertNotEqual(Path(path).read_text(), linked)

    def test_all_three_notice_a_class_that_the_page_did_not_have(self):
        path, other = self.finished('a.html', 'b.html')
        current = Path(path).read_text()
        for tool in (DESIGN, CHROME, INLINE):
            self.assertEqual(self.run_tool(tool, '--check', path, other)[0], 0, tool)
        name = unused_name(current)
        Path(path).write_text(current.replace('<p>本文', f'<p class="{name}">本文'))
        self.assertEqual(self.run_tool(INLINE, '--check', path, other), (
            1, f'Inline page CSS: 1 stale pages; 0 pages still use links\n{path}\nRun: python3 scripts/page_css_inline.py --write\n', ''))
        for tool, title in ((DESIGN, 'Page design'), (CHROME, 'Shared chrome')):
            self.assertEqual(self.run_tool(tool, '--check', path, other), (1, f'{title}: 1 stale pages\n{path}\n', ''))
        self.assertEqual(self.run_tool(CHROME, '--write', path, other), (0, 'Shared chrome: 1 updated pages\n', ''))
        self.assertIn('.' + name, Path(path).read_text())
        for tool in (DESIGN, CHROME, INLINE):
            self.assertEqual(self.run_tool(tool, '--check', path, other)[0], 0, tool)

    def test_a_name_whose_markup_is_gone_leaves_only_with_fresh(self):
        path, = self.finished('a.html')
        current = Path(path).read_text()
        name = unused_name(current)
        Path(path).write_text(current.replace('<p>本文', f'<p class="{name}">本文'))
        self.run_tool(INLINE, '--write', path)
        Path(path).write_text(Path(path).read_text().replace(f' class="{name}"', ''))
        self.assertEqual(self.run_tool(INLINE, '--check', path)[0], 0)
        self.assertIn('.' + name, Path(path).read_text())
        self.assertEqual(self.run_tool(INLINE, '--write', '--fresh', path)[1], 'Inline page CSS: 1 updated pages\n')
        self.assertEqual(Path(path).read_text(), current)

    def test_pages_that_are_not_public_or_belong_to_another_tool_are_left_alone(self):
        for tool, title in ((DESIGN, 'Page design'), (CHROME, 'Shared chrome')):
            self.assertEqual(self.run_tool(tool, '--check', 'admin/index.html', 'fixtures/engine-divergence.html', 'press/index.html'),
                             (0, f'{title}: 0 stale pages\n', ''))
        self.assertEqual(self.run_tool(INLINE, '--check', 'index.html', 'press/index.html'),
                         (0, 'Inline page CSS: 0 stale pages; 0 pages still use links\n', ''))


if __name__ == '__main__':
    unittest.main()
