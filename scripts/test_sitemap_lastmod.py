"""Regression tests for fabricated dates and content changes hidden by sweeps."""
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import sitemap_signatures
from localization_registry import page_noindex
from sitemap_lastmod import content_signature, content_lastmods, link_destination


PAGE = '<html><head><title>Notes</title><link rel="stylesheet" href="/a.css?v=1"></head><body><h1>Capture</h1><p>Save your note.</p><a href="/guide/">Guide</a><a href="https://apps.apple.com/jp/app/id1?ct=old&amp;ppid=product-a">Store</a><footer>© 2025 Notes</footer></body></html>'


class RobotsTests(unittest.TestCase):
    def check_page(self, html, expected):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'page.html'
            file.write_bytes(html if isinstance(html, bytes) else html.encode())
            self.assertIs(page_noindex(file), expected)

    def test_unambiguous_pages_do_not_need_a_parser(self):
        with patch('localization_registry.RobotsMeta', side_effect=AssertionError('parsed a plain page')):
            self.check_page('<head><meta name="robots" content="index,follow"></head>'
                            '<body>noindex and none are words in the article.</body>', False)

    def test_the_registry_can_still_be_used_by_itself(self):
        with tempfile.TemporaryDirectory() as directory:
            shutil.copyfile(Path(__file__).with_name('localization_registry.py'),
                            Path(directory) / 'localization_registry.py')
            (Path(directory) / 'page.html').write_text('<head><meta name="robots" content="none"></head>')
            result = subprocess.check_output([sys.executable, '-I', '-B', '-c',
                "import sys; sys.path.insert(0, '.')\n"
                "from pathlib import Path\n"
                "from localization_registry import groups, page_noindex\n"
                "print(groups(), page_noindex(Path('page.html')))"], cwd=directory, text=True)
            self.assertEqual(result.strip(), '[] True')

    def test_exclusions_need_the_real_head_and_decoded_attributes(self):
        for tag in (
            '<META content="follow, NoInDeX" name="ROBOTS">',
            '<meta name="googlebot" content="None">',
            '<meta name="r&#111;bots" content="no&#105;ndex">',
            "<meta content='none' name='googlebot' />",
            '<meta name=robots content=noindex>',
            '<meta name="robots" title="a > b" content="none">',
        ):
            with self.subTest(tag=tag):
                self.check_page('<head>' + ' ' * 8184 + tag + '</head>', True)
        hidden = '<meta name="robots" content="noindex">'
        for page in ('<head><!-- ' + hidden + ' --></head>', '<head><script>' + hidden + '</script></head>',
                     '<head></head><body>' + hidden + '</body>', '<head><meta name="other" content="none"></head>'):
            with self.subTest(page=page):
                self.check_page(page, False)

    def test_the_probe_never_limits_the_head_or_requires_a_decodable_body(self):
        self.check_page('<head>' + ' ' * 300000 + '<meta name="robots" content="noindex"></head>', True)
        self.check_page(b'<head></head>' + b' ' * 40000 + b'\xff', False)
        with self.assertRaises(UnicodeDecodeError):
            self.check_page(b'<head>\xff</head>', False)


class SignatureTests(unittest.TestCase):
    def test_mechanical_changes_do_not_refresh_content(self):
        changed = PAGE.replace('v=1', 'v=2').replace('ct=old', 'ct=new')
        changed = changed.replace('© 2025', '© 2026').replace('<p>', '<div class="table-scroll"><p class="wide">').replace('</p>', '</p></div>')
        changed = changed.replace('</body>', '<script src="/metrics.js?v=2">track()</script></body>')
        self.assertEqual(content_signature(PAGE), content_signature(changed))

    def test_text_link_media_and_heading_changes_are_detected(self):
        for changed in [PAGE.replace('your note', 'to your folder'), PAGE.replace('/guide/', '/setup/'),
                        PAGE.replace('product-a', 'product-b'), PAGE.replace('<h1>', '<h2>').replace('</h1>', '</h2>'),
                        PAGE.replace('</p>', '</p><img src="/step.png" alt="Folder setting">'),
                        PAGE.replace('</head>', '<meta name="description" content="Different intent"></head>')]:
            with self.subTest(changed=changed):
                self.assertNotEqual(content_signature(PAGE), content_signature(changed))

    def test_schema_dates_and_formatting_are_ignored_but_facts_are_not(self):
        old = '<script type="application/ld+json">{"dateModified":"2026-01-01","price":3}</script>'
        timestamp = '<script type="application/ld+json">{ "price":3, "dateModified":"2026-09-06" }</script>'
        self.assertEqual(content_signature(PAGE + old), content_signature(PAGE + timestamp))
        self.assertNotEqual(content_signature(PAGE + old), content_signature(PAGE + old.replace('"price":3', '"price":5')))
        self.assertNotEqual(content_signature(PAGE + old), content_signature(PAGE + old.replace('3}', '3')))

    def test_speakable_markup_does_not_refresh_content(self):
        base = '<script type="application/ld+json">{"@type":"Article","headline":"Notes"}</script>'
        with_speakable = '<script type="application/ld+json">{"@type":"Article","headline":"Notes","speakable":{"@type":"SpeakableSpecification","cssSelector":["h1"]}}</script>'
        self.assertEqual(content_signature(PAGE + base), content_signature(PAGE + with_speakable))

    def test_tracking_normalization_preserves_functional_queries(self):
        self.assertEqual(link_destination('/search?q=notes&utm_source=x'), '/search?q=notes')
        self.assertNotEqual(link_destination('/search?q=notes'), link_destination('/search?q=tasks'))
        self.assertNotEqual(link_destination('https://example.org/?ct=a'), link_destination('https://example.org/?ct=b'))


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Sitemap fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'commit.gpgsign', 'false')
        self.git('config', 'core.hooksPath', '/dev/null')

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args, date=None):
        env = dict(os.environ)
        if date:
            env.update(GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
        return subprocess.check_output(['git', *args], cwd=self.root, env=env, text=True, stderr=subprocess.PIPE)

    def commit(self, day, message):
        self.git('add', '.')
        self.git('commit', '-qm', message, date=day + 'T01:00:00+09:00')
        return self.git('rev-parse', 'HEAD').strip()

    def results(self, files, today='2026-09-06', signatures=None):
        return content_lastmods(self.root, files, today, signatures)

    def test_large_real_change_survives_large_and_small_mechanical_changes(self):
        files = [self.root / f'p{i}.html' for i in range(41)]
        for p in files:
            p.write_text(PAGE)
        self.commit('2026-01-01', 'Create 41 pages')
        for p in files:
            p.write_text(PAGE.replace('/guide/', '/setup/'))
        substantive = self.commit('2026-01-02', 'Change all 41 destinations')
        for p in files:
            p.write_text(p.read_text().replace('v=1', 'v=2').replace('ct=old', 'ct=new'))
        self.commit('2026-01-03', 'Refresh 41 asset references and attribution tokens')
        files[0].write_text(files[0].read_text().replace('<p>', '<p class="new-layout">'))
        self.commit('2026-01-04', 'Small mechanical update')
        result = self.results(files)
        self.assertEqual(len(result), 41)
        self.assertEqual({r['date'] for r in result.values()}, {'2026-01-02'})
        self.assertEqual({r['commit'] for r in result.values()}, {substantive})
        self.assertEqual(result, self.results(files, today='2026-09-07'))

    def test_first_parent_merge_date_and_jst_boundary(self):
        p = self.root / 'a.html'; p.write_text(PAGE)
        self.commit('2026-01-01', 'Initial')
        self.git('checkout', '-qb', 'article')
        p.write_text(PAGE.replace('your note', 'to Obsidian'))
        self.commit('2026-01-02', 'Article')
        self.git('checkout', '-q', 'main')
        self.git('merge', '--no-ff', '-qm', 'Publish article', 'article', date='2026-01-03T16:00:00+00:00')
        result = self.results([p])['a.html']
        self.assertEqual(result['date'], '2026-01-04')
        self.assertEqual(result['commit'], self.git('rev-parse', 'HEAD').strip())

    def test_working_changes_and_new_files_are_explicit(self):
        p = self.root / 'a.html'; p.write_text(PAGE)
        self.commit('2026-01-01', 'Initial')
        p.write_text(PAGE.replace('v=1', 'v=2'))
        self.assertEqual(self.results([p])['a.html']['date'], '2026-01-01')
        p.write_text(PAGE.replace('your note', 'a voice memo'))
        new = self.root / 'new.html'; new.write_text(PAGE)
        self.assertEqual({r['basis'] for r in self.results([p, new]).values()}, {'unpublished_content'})
        self.assertEqual({r['date'] for r in self.results([p, new]).values()}, {'2026-09-06'})

    def pages_with_every_kind_of_history(self):
        """Pages with a real change, a mechanical change, an uncommitted change, and no commit yet."""
        files = [self.root / name for name in ('real.html', 'mechanical.html', 'working.html', 'new.html')]
        for p in files[:3]:
            p.write_text(PAGE)
        self.commit('2026-01-01', 'Initial')
        files[0].write_text(PAGE.replace('your note', 'to Obsidian'))
        self.commit('2026-01-02', 'Real')
        for p in files[:3]:
            p.write_text(p.read_text().replace('v=1', 'v=2'))
        self.commit('2026-01-03', 'Mechanical')
        files[2].write_text(PAGE.replace('your note', 'a voice memo'))
        files[3].write_text(PAGE)
        return files

    def test_signatures_of_an_earlier_run_change_no_date_and_save_the_reading(self):
        files = self.pages_with_every_kind_of_history()
        expected = self.results(files)
        self.assertEqual([record['date'] for record in expected.values()], ['2026-09-06', '2026-01-02', '2026-01-01', '2026-09-06'])
        kept = {}
        self.assertEqual(self.results(files, signatures=kept), expected)
        with patch('sitemap_lastmod.content_signature', side_effect=AssertionError('a kept version was read again')):
            self.assertEqual(self.results(files, signatures=kept), expected)
        files[0].write_text(PAGE.replace('your note', 'to a new place'))
        self.assertEqual(self.results(files, signatures=kept), self.results(files))

    def test_only_versions_in_use_are_kept_and_each_is_read_once(self):
        files = self.pages_with_every_kind_of_history()
        kept = {'f' * 40: '0' * 64}
        with patch('sitemap_lastmod.content_signature', wraps=content_signature) as signed:
            self.results(files, signatures=kept)
        self.assertNotIn('f' * 40, kept)
        self.assertEqual(signed.call_count, len(kept))
        self.assertLessEqual({self.git('hash-object', p.name).strip() for p in files}, set(kept))

    def test_shallow_history_fails_instead_of_inventing_dates(self):
        p = self.root / 'a.html'; p.write_text(PAGE)
        self.commit('2026-01-01', 'Initial')
        p.write_text(PAGE.replace('v=1', 'v=2'))
        self.commit('2026-01-02', 'Mechanical')
        clone = self.root / 'shallow'
        self.git('clone', '-q', '--depth', '1', self.root.as_uri(), str(clone))
        with self.assertRaisesRegex(ValueError, 'Full Git history required'):
            content_lastmods(clone, [clone / 'a.html'])

    def test_index_uses_child_file_modification_not_article_maximum(self):
        import generate_sitemap as sm
        p = self.root / 'sitemap-ja.xml'
        old = '<urlset><url><loc>https://x/</loc><lastmod>2025-01-01</lastmod></url></urlset>'
        p.write_text(old)
        self.commit('2026-01-04', 'Correct an old article date')
        with patch.object(sm, 'REPO_ROOT', self.root), patch.object(sm, 'TODAY', '2026-09-06'):
            self.assertEqual(sm.child_lastmod(p, old), '2026-01-04')
            self.assertEqual(sm.child_lastmod(p, old.replace('2025-01-01', '2025-01-02')), '2026-09-06')


class KeptSignatureTests(unittest.TestCase):
    """The file that carries signatures from one local run to the next."""
    SIGNATURES = {'a' * 40: '1' * 64, 'b' * 40: '2' * 64}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        with patch.dict(os.environ, XDG_CACHE_HOME=self.tmp.name):
            self.path = sitemap_signatures.place()

    def test_what_was_kept_is_read_back(self):
        self.assertEqual(sitemap_signatures.load(self.path), {})
        sitemap_signatures.save(self.path, self.SIGNATURES)
        self.assertEqual(sitemap_signatures.load(self.path), self.SIGNATURES)
        self.assertEqual([p.name for p in self.path.parent.iterdir()], [self.path.name], 'no draft is left')

    def test_other_rules_or_a_damaged_file_mean_computing_again(self):
        sitemap_signatures.save(self.path, self.SIGNATURES)
        with patch('sys.version', 'another Python'):
            other = sitemap_signatures.rules()
        with patch.object(sitemap_signatures, 'RULES', other):
            self.assertEqual(sitemap_signatures.load(self.path), {})
        saved = json.loads(self.path.read_text())
        for text in ('', self.path.read_text()[:-20], '[]', '{}', 'null', '\xff',
                     json.dumps({**saved, 'signatures': list(self.SIGNATURES)}),
                     json.dumps({**saved, 'signatures': {**self.SIGNATURES, 'c' * 40: None}}),
                     json.dumps({**saved, 'signatures': {**self.SIGNATURES, 'c' * 40: ''}}),
                     json.dumps({**saved, 'rules': 'old'})):
            with self.subTest(text=text[:60]):
                self.path.write_text(text, encoding='latin-1')
                self.assertEqual(sitemap_signatures.load(self.path), {})

    def test_two_pythons_do_not_erase_each_other(self):
        """site_build.py and preflight.mjs run the same check with different Pythons on one machine."""
        kept = {}
        with patch.dict(os.environ, XDG_CACHE_HOME=self.tmp.name):
            for number, version in enumerate([(3, 9), (3, 13)]):
                with patch('sys.version_info', version), patch.object(sitemap_signatures, 'RULES', str(version)):
                    kept[version] = {str(number) * 40: str(number) * 64}
                    sitemap_signatures.save(sitemap_signatures.place(), kept[version])
            for version, signatures in kept.items():
                with patch('sys.version_info', version), patch.object(sitemap_signatures, 'RULES', str(version)):
                    self.assertEqual(sitemap_signatures.load(sitemap_signatures.place()), signatures)

    def test_an_edit_during_a_run_never_gets_the_signatures_of_the_old_rules(self):
        scripts, out = Path(__file__).resolve().parent, Path(self.tmp.name) / 'scripts'
        for name in ('sitemap_signatures.py', 'sitemap_lastmod.py', 'site_build_lib/html_text.py'):
            (out / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(scripts / name, out / name)

        def run(code):
            return subprocess.run([sys.executable, '-c', 'import sitemap_signatures as s\n' + code], cwd=out, check=True, text=True,
                                  stdout=subprocess.PIPE, env={**os.environ, 'XDG_CACHE_HOME': self.tmp.name}).stdout.strip()

        save, load = f's.save(s.place(), {self.SIGNATURES})', 'print(s.load(s.place()))'
        run(save)
        self.assertEqual(run(load), str(self.SIGNATURES))
        run("open('sitemap_lastmod.py', 'a').write('# counts something else')\n" + save)
        self.assertEqual(run(load), '{}')

    def test_a_failed_save_leaves_no_draft(self):
        self.path.mkdir(parents=True)
        with contextlib.redirect_stderr(io.StringIO()) as said:
            sitemap_signatures.save(self.path, self.SIGNATURES)
        self.assertIn('not kept', said.getvalue())
        self.assertEqual([p.name for p in self.path.parent.iterdir()], [self.path.name])

    def test_a_folder_that_cannot_be_written_stops_nothing(self):
        self.path.parent.write_text('a file is in the way')
        with contextlib.redirect_stderr(io.StringIO()) as said:
            sitemap_signatures.save(self.path, self.SIGNATURES)
        self.assertIn('not kept', said.getvalue())

    def test_only_the_local_entries_ask_for_kept_signatures(self):
        scripts = Path(__file__).resolve().parent
        files = [*scripts.parent.glob('.github/workflows/*.yml'), *scripts.parent.glob('growth/**/*.*js'),
                 *(p for kind in ('*js', 'py', 'sh') for p in scripts.glob(f'**/*.{kind}'))]
        # Keyed by path, since lib/ has files of the same names. The paths start below this folder:
        # site_build.py would take a full one for a tool that the sitemap step runs.
        texts = {os.path.relpath(p, scripts): p.read_text(encoding='utf-8') for p in files}
        callers = {name for name, text in texts.items() if 'generate_sitemap' in text and re.search(r'--cache(?![\w-])', text)}
        self.assertEqual(callers - {'generate_sitemap.py', 'sitemap_signatures.py', Path(__file__).name, 'refactor.test.mjs'},
                         {'site_build.py', 'lib/preflight-runner.mjs'})


def run_tests():
    cases = (RobotsTests, SignatureTests, HistoryTests, KeptSignatureTests)
    suite = unittest.TestSuite([unittest.defaultTestLoader.loadTestsFromTestCase(cls) for cls in cases])
    return unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful()


if __name__ == '__main__':
    raise SystemExit(0 if run_tests() else 1)
