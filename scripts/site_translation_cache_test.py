"""Regression tests for the optional local translation check, using a disposable Git tree."""
import contextlib
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from site_translation_cache import recheck


class LocalCheckTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.checked = self.root / '.git/count'
        self.page = self.root / 'article.html'
        self.script = self.root / 'scripts/build_site_translations.py'
        self.script.parent.mkdir()
        self.script.write_text("""
from pathlib import Path
import sys
assert sys.argv[1:] == ['--check', '--jobs', '2']
count = Path('.git/count')
count.write_text(count.read_text() + 'x' if count.exists() else 'x')
page = Path('article.html')
if page.read_text() == 'edit':
    page.write_text('done')
sys.exit(int(page.read_text() == 'fail'))
""")
        self.page.write_text('pass')
        (self.root / '.gitignore').write_text('ignored.json\n')
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        for key in ('CI', 'GITHUB_ACTIONS', 'PYTHONPATH', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'):
            os.environ.pop(key, None)
        for args in (['init', '-q'], ['add', '.']):
            subprocess.run(['git', *args], check=True, cwd=self.root)

    def run_check(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return recheck(self.root, 2)

    def test_reuse_requires_the_same_pages_and_checker(self):
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.checked.read_text(), 'x')
        stamp = self.page.stat()
        self.page.write_text('fail')
        os.utime(self.page, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertEqual(self.run_check(), 1)
        self.assertEqual(self.run_check(), 1)
        self.page.write_text('pass')
        self.assertEqual(self.run_check(), 0)
        self.script.write_text(self.script.read_text() + '\nsys.exit(0)\n')
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.checked.read_text(), 'xxxxx')

    def test_changes_during_a_run_do_not_warm_the_cache(self):
        self.page.write_text('edit')
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.page.read_text(), 'done')
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.checked.read_text(), 'xx')

    def test_finder_metadata_is_harmless_but_a_linked_directory_is_not(self):
        self.assertEqual(self.run_check(), 0)
        (self.root / '.DS_Store').write_text('local')
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.checked.read_text(), 'x')
        scripts = self.script.parent
        scripts.rename(self.root / '.git/moved')
        scripts.symlink_to(self.root / '.git/moved', target_is_directory=True)
        self.assertIsNone(self.run_check())

    def test_unusable_cache_does_not_turn_an_error_into_a_pass(self):
        self.page.write_text('fail')
        with patch('site_translation_cache.tempfile.TemporaryDirectory', side_effect=OSError):
            self.assertIsNone(self.run_check())
        self.assertEqual(self.run_check(), 1)
        self.assertFalse((self.root / '.git/simplememo-translations.checked').exists())

    def test_bad_receipt_unknown_files_and_ci_do_not_supply_a_pass(self):
        self.assertEqual(self.run_check(), 0)
        (self.root / '.git/simplememo-translations.checked').write_bytes(b'bad')
        self.assertEqual(self.run_check(), 0)
        self.assertEqual(self.checked.read_text(), 'xx')
        for key in ('CI', 'GITHUB_ACTIONS', 'GIT_INDEX_FILE', 'PYTHONPATH'):
            with self.subTest(key=key), patch.dict(os.environ, {key: '1'}):
                self.assertIsNone(self.run_check())
        for name in ('ignored.json', 'new.html'):
            path = self.root / name
            path.write_text('new')
            self.assertIsNone(self.run_check())
            path.unlink()
        self.page.unlink()
        self.assertIsNone(self.run_check())
        self.page.symlink_to(self.script)
        self.assertIsNone(self.run_check())
