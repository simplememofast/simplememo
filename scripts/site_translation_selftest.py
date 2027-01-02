"""The self-test of build_site_translations.py (--selftest): the test modules below and the tests of its parts."""
import contextlib
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_site_translations as build
from localization_registry import ROOT
from site_translation_units import Parser, all_nodes, document_nodes
from site_translation_images import (
    LOSSLESS_WEBP, RESPONSIVE_WEBP, TEMPLATE_PICTURE, TEMPLATE_PNG, apply_template_webp, strip_template_webp,
)
from site_translation_runtime import HANDLER_ONLY_RUNTIME_USERS, runtime_can_defer, runtime_user_digest

MODULES = (
    'site_translation_validation_test', 'site_translation_pipeline_test', 'site_translation_cache_test',
    'editorial_internal_links_test', 'editorial_titles_test', 'route_delivery_source_test', __name__)


def selftest():
    suite = unittest.defaultTestLoader.loadTestsFromNames(MODULES)
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1


class TemplatePictureTests(unittest.TestCase):
    def test_wrap_only_actual_png_image_on_registered_template_page(self):
        route = 'en/obsidian/templates/index.html'
        fallback = f'<img width="1180" src="{TEMPLATE_PNG}" alt="Original">'
        untouched = f'<img data-src="{TEMPLATE_PNG}" src="/another.png">'
        source = fallback + untouched
        wrapped = apply_template_webp(source, route)
        self.assertEqual(wrapped, TEMPLATE_PICTURE + fallback + '</picture>' + untouched)
        self.assertEqual(strip_template_webp(wrapped, route), source)
        self.assertEqual(apply_template_webp(wrapped, route), wrapped)
        self.assertEqual(apply_template_webp(untouched, 'blog/example.html'), untouched)

    def test_every_registered_webp_exists_and_is_named_by_its_digest(self):
        for png, webp in LOSSLESS_WEBP.items():
            self.assertTrue((ROOT / png.lstrip('/')).is_file(), png)
            data = (ROOT / webp.lstrip('/')).read_bytes()
            self.assertTrue(webp.endswith('-' + hashlib.sha256(data).hexdigest()[:12] + '.webp'), webp)

    def test_two_registered_images_on_one_page_are_each_wrapped_once(self):
        (png_a, webp_a), (png_b, webp_b) = list(LOSSLESS_WEBP.items())[:2]
        source = f'<p><img src="{png_a}" alt=""></p><img loading="lazy" src="{png_b}"/>'
        wrapped = apply_template_webp(source, 'obsidian/example/index.html')
        self.assertEqual(wrapped.count('<picture>'), 2)
        self.assertEqual(strip_template_webp(wrapped, 'x.html'), source)
        self.assertEqual(apply_template_webp(wrapped, 'x.html'), wrapped)

    def test_responsive_screenshot_lists_both_sizes_and_unwraps_either_form(self):
        for webp, (srcset, sizes) in RESPONSIVE_WEBP.items():
            png = next(p for p, w in LOSSLESS_WEBP.items() if w == webp)
            files = [part.split(' ')[0] for part in srcset.split(', ')]
            self.assertIn(webp, files)
            for file in files:
                data = (ROOT / file.lstrip('/')).read_bytes()
                self.assertTrue(file.endswith('-' + hashlib.sha256(data).hexdigest()[:12] + '.webp'), file)
            source = f'<img fetchpriority="high" src="{png}">'
            wrapped = apply_template_webp(source, 'obsidian/example/index.html')
            self.assertIn(f'srcset="{srcset}" sizes="{sizes}"', wrapped)
            self.assertEqual(strip_template_webp(wrapped, 'x.html'), source)
            self.assertEqual(apply_template_webp(wrapped, 'x.html'), wrapped)
            plain = f'<picture><source type="image/webp" srcset="{webp}">' + source + '</picture>'
            self.assertEqual(apply_template_webp(plain, 'x.html'), wrapped)


class RuntimeDeferTests(unittest.TestCase):
    def test_handler_only_users_allow_defer_in_any_locale(self):
        body = ("document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',async function(){"
                "var e=document.querySelector('[data-code=\"'+b.getAttribute('data-copy')+'\"]');try{await navigator.clipboard.writeText(e.textContent);"
                "b.textContent=globalThis.SimpleMemoI18n.text(\"X\");setTimeout(function(){b.textContent=globalThis.SimpleMemoI18n.text(\"Y\")},1600)}"
                "catch(err){b.textContent=globalThis.SimpleMemoI18n.text(\"Z\")}})});")
        self.assertIn(runtime_user_digest(body), HANDLER_ONLY_RUNTIME_USERS)
        self.assertEqual(runtime_user_digest(body), runtime_user_digest(body.replace('"X"', '"other words"')))
        self.assertTrue(runtime_can_defer('<html><head></head><body><script>' + body + '</script></body></html>'))

    def test_unknown_inline_user_or_classic_external_keeps_runtime_synchronous(self):
        top = '<script>var T = globalThis.SimpleMemoI18n.text("a");</script>'
        self.assertFalse(runtime_can_defer('<html><body>' + top + '</body></html>'))
        js = '/js/x.123.js'
        for tag, ok in ((f'<script defer src="{js}"></script>', True),
                        (f'<script type="module" src="{js}"></script>', True),
                        (f'<script src="{js}"></script>', False),
                        (f'<script async src="{js}"></script>', False),
                        ('<script src="/js/unrelated.js"></script>', True)):
            self.assertEqual(runtime_can_defer('<html><body>' + tag + '</body></html>', [js]), ok, tag)


def topic(source):
    """A real topic, with only two of the languages that are made here."""
    group, = [group for group in build.groups() if group['source'] == source]
    languages = [*group['existing'], 'es', 'ar']
    return {**group, 'pages': {locale: file for locale, file in group['pages'].items() if locale in languages}}


@patch('site_build_lib.one_pool.POOL_LOCK', '')  # never wait for another session
class BuildTests(unittest.TestCase):
    """The whole build: the number of processes changes nothing, and a preview is not a check."""

    def test_generated_files_round_trip_text_and_write_only_stale_paths(self):
        files = build.GeneratedFiles()
        files.update({'js/app.js': 'const t = "é";', 'es/a.html': 'old'})
        files['es/a.html'] = '見出し📌\n¡hola! e\u0301\n'
        self.assertEqual(list(files.items()), [('js/app.js', 'const t = "é";'), ('es/a.html', '見出し📌\n¡hola! e\u0301\n')])
        with tempfile.TemporaryDirectory() as folder, patch.object(build, 'ROOT', Path(folder)):
            build.write(files, ['es/a.html'])
            self.assertEqual((build.ROOT / 'es/a.html').read_bytes(), files['es/a.html'].encode('utf-8'))
            self.assertFalse((build.ROOT / 'js/app.js').exists())

    def test_more_processes_make_the_same_files_in_the_same_order(self):
        topics = [topic(source) for source in ('press/index.html', 'memo-inbox/guide.html', 'resources/obsidian-inbox/index.html')]
        one, problems = build.translate_all(topics, jobs=1)
        self.assertEqual(problems, [])
        self.assertEqual([file for file in one if file.endswith('.html')],
                         [group['pages'][locale] for group in topics for locale in group['pages'] if locale not in group['existing']])
        self.assertTrue(any(file.endswith('.js') for file in one), 'the translated scripts come with the pages')
        self.assertEqual(build.materials.cache_info().currsize, 0)
        # The parent must not load each dictionary a second time for its scripts.
        with patch.object(build, 'locale_assets', side_effect=AssertionError('parent read the catalog')):
            several, problems = build.translate_all(topics, jobs=2)
        self.assertEqual(problems, [])
        self.assertEqual(list(several.items()), list(one.items()))
        # Three copies, so that there are pages enough for two processes.
        pages = {f'copy-{number}/{file}': source for number in range(3) for file, source in one.items() if file.endswith('.html')}
        self.assertEqual(list(build.deliver_all(dict(pages), jobs=2).items()), list(build.deliver_all(dict(pages), jobs=1).items()))

    def test_scripts_follow_the_first_generated_page_even_when_it_fails(self):
        groups = [topic('press/index.html'), topic('memo-inbox/guide.html'), topic('resources/obsidian-inbox/index.html')]
        groups[0]['pages'].pop('es')
        self.assertEqual(list(build.first_languages(groups)), [{'ar'}, {'es'}, set()])
        with patch.object(build, 'locale_assets', side_effect=ValueError('bad script')), \
                patch.object(build, 'translate_document', side_effect=ValueError('bad page')):
            files, problems = build.translate_all(groups)
        self.assertEqual(files, {})
        self.assertEqual(problems[:-1], ['bad script', 'bad page', 'bad script', 'bad page', 'bad page', 'bad page', 'bad page'])
        self.assertEqual(build.materials.cache_info().currsize, 0)

    def test_more_processes_report_the_same_errors_in_the_same_order(self):
        # The English page is not the source of these topics, so the catalogs do not have its text.
        broken = [{**topic(source), 'source': 'en/' + source, 'sourceLocale': 'en'} for source in ('press/index.html', 'resources/obsidian-inbox/index.html')]
        topics = [broken[0], topic('memo-inbox/guide.html'), broken[1]]
        output, problems = build.translate_all(topics, jobs=1)
        self.assertEqual(output, {})
        self.assertEqual([line.split(': ')[0] for line in problems[:-1]],
                         [group['source'] + ' → ' + locale for group in broken for locale in group['pages'] if locale not in group['existing']])
        self.assertEqual(problems[-1], '4 incomplete translations; no HTML written.')
        self.assertEqual(build.translate_all(topics, jobs=3), (output, problems))

    def test_steps_in_a_row_read_the_same_text_once(self):
        source, other, third = '<h1>A &amp; b</h1><!-- c -->', '<h1>2</h1>', '<h1>3</h1>'
        with patch('site_translation_units.Parser', side_effect=Parser) as read:
            nodes = document_nodes(source)
            document_nodes(other)
            self.assertIs(document_nodes(''.join(['<h1>A &amp; b', '</h1><!-- c -->'])), nodes)
            self.assertEqual(read.call_count, 2)
            document_nodes(third), document_nodes(other)
            self.assertEqual(read.call_count, 4, 'only the last two texts are kept')
        self.assertEqual(nodes, tuple(all_nodes(Parser(source).root)))

    def test_a_build_reads_the_catalogs_again(self):
        guide = [topic('memo-inbox/guide.html')]
        self.assertEqual(build.translate_all(guide)[1], [])
        with tempfile.TemporaryDirectory() as empty, patch.object(build, 'CATALOGS', Path(empty)):
            self.assertRegex(build.translate_all(guide)[1][-1], r'^\d+ incomplete translations; no HTML written\.$')
        self.assertEqual(build.shared_text.cache_info().currsize, 0)

    def test_catalogs_share_only_equal_source_text(self):
        self.addCleanup(build.clear_inputs)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'catalog.json'
            path.write_text('{"same key": {"source": "original text", "text": "uno"}}')
            a = build.read_catalog(path)
            path.write_text('{"same key": {"source": "original text", "text": "one"}}')
            b = build.read_catalog(path)
            path.write_text('{"same key": {"source": "stale text", "text": "one"}}')
            c = build.read_catalog(path)
        self.assertIs(next(iter(a)), next(iter(b)))
        self.assertIs(a['same key']['source'], b['same key']['source'])
        self.assertNotEqual(a['same key']['text'], b['same key']['text'])
        self.assertEqual(c['same key']['source'], 'stale text')

    def test_a_preview_writes_one_topic_and_never_looks_like_a_passed_check(self):
        topics = [{'source': file, 'sourceLocale': 'en', 'existing': {'en': file}, 'pages': {'en': file, 'es': 'es/' + file}}
                  for file in ('a.html', 'b.html')]

        def run(*arguments):
            out = io.StringIO()
            with patch('sys.argv', ['build_site_translations.py', *arguments]), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                try:
                    return build.main(), out.getvalue()
                except SystemExit as stop:
                    return stop.code, out.getvalue()

        with tempfile.TemporaryDirectory() as directory, contextlib.ExitStack() as stack:
            root = Path(directory)
            for change in (
                    patch.object(build, 'ROOT', root), patch.object(build, 'CATALOGS', root),
                    patch.object(build, 'groups', return_value=topics),
                    patch.object(build, 'locale_assets', return_value=({}, {}, [])),
                    patch.object(build, 'translate_document', side_effect=lambda group, *rest: 'made from ' + group['source']),
                    patch.object(build, 'deliver', side_effect=lambda source, file: source)):
                stack.enter_context(change)
            self.assertEqual(run('--write', '--cache')[0], 2)
            code, line = run('--write', '--only', 'b.html')
            self.assertEqual((code, (root / 'es/b.html').read_text()), (0, 'made from b.html'))
            self.assertFalse((root / 'es/a.html').exists(), 'the other topic is not touched')
            self.assertTrue(line.startswith('partial: '), line)
            self.assertNotRegex(line, r'\d+ translations; \d+', 'the line of a whole build')
            self.assertEqual(run('--check', '--only', 'b.html'), (2, ''))
            self.assertEqual(run('--write', '--only', 'unknown.html'), (2, ''))
