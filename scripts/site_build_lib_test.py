"""Fixed answers for the parts in scripts/site_build_lib/. Run by: python3 scripts/site_build.py --selftest"""
import concurrent.futures
import contextlib
import fcntl
import io
import os
import re
import shutil
import sys
import tempfile
import time
import unittest
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from site_build_lib import css_text, html_text
from site_build_lib.css_text import css_blocks, css_selectors, page_tokens, prunable, purge_unused, required_names
from site_build_lib.html_text import active_stylesheets
from site_build_lib.parallel import default_jobs, in_order


class CssTextTest(unittest.TestCase):
    """Reading CSS as text: every cut (articles, homepage, search profiles) uses these rules."""

    def test_blocks_ignore_braces_and_semicolons_inside_strings_comments_and_brackets(self):
        for css, blocks in (
            ('a{color:red}  b { x:y }', [('a', 'color:red'), ('b ', ' x:y ')]),
            ('.a::before{content:"}"}.b{x:y}', [('.a::before', 'content:"}"'), ('.b', 'x:y')]),
            (r".a{content:'\'}'}.b{x:y}", [('.a', r"content:'\'}'"), ('.b', 'x:y')]),
            ('/* .no{x:y} */.a{/* } */x:y}', [('/* .no{x:y} */', None), ('.a', '/* } */x:y')]),
            ('@import url(a;b.css);.a{x:y}', [('@import url(a;b.css);', None), ('.a', 'x:y')]),
            ('@media (width > 1px){.a{x:y}.b{x:y}}c{x:y}', [('@media (width > 1px)', '.a{x:y}.b{x:y}'), ('c', 'x:y')]),
            ('.a', [('.a', None)]),
            ('', []),
        ):
            with self.subTest(css=css):
                self.assertEqual(css_blocks(css), blocks)

    def test_selectors_split_only_at_top_level_commas(self):
        self.assertEqual(css_selectors('.a, .b:is(.c, .d),[title="x,y"]'), ['.a', ' .b:is(.c, .d)', '[title="x,y"]'])

    def test_required_names_leave_out_names_that_are_only_conditions(self):
        for selector, names in (
            ('main .a.b > #c', ['a', 'b', 'c']),
            ('.a:not(.x) .b:is(.y,.z):hover', ['a', 'b']),
            ('.a:has(.x:not(.y)) + .b', ['a', 'b']),
            ('.a[class~=".x"]:nth-child(2n + 1).b[href$=.x]', ['a', 'b']),
            ('.a/* .x */::part(b)', ['a']),
            ('::slotted(.x), p', []),
        ):
            with self.subTest(selector=selector):
                self.assertEqual(required_names(selector), names)

    def test_purge_keeps_order_text_and_every_rule_that_could_apply(self):
        css = ('/* note */@charset "utf-8"; @font-face{font-family:x} .a{x:1}\n.b , .a:hover{x:2}.b{x:3}p{x:4}'
               '@media print{.b{x:5}}@media screen{.b{x:6} .a{x:7}}@keyframes b{to{x:8}}@layer z{@supports (x:y){#a{x:9}.b{x:0}}}')
        self.assertEqual(purge_unused(css, {'a'}),
                         '@charset "utf-8";@font-face{font-family:x}.a{x:1}.a:hover{x:2}p{x:4}'
                         '@media screen{.a{x:7}}@keyframes b{to{x:8}}@layer z{@supports (x:y){#a{x:9}}}')
        self.assertEqual(purge_unused(css, {'a', 'b'}).count('{x:'), css.count('{x:'))

    def test_a_stylesheet_is_read_once_for_all_pages(self):
        css = '/* read once */@media screen{.a{x:1}}.b{x:2}'
        with patch('site_build_lib.css_text._css_scan', wraps=css_text._css_scan) as scan:
            self.assertEqual(purge_unused(css, {'a'}), '@media screen{.a{x:1}}')
            first = scan.call_count
            self.assertEqual(purge_unused(css, {'b'}), '.b{x:2}')
            self.assertEqual(purge_unused(css, {'a', 'b'}), '@media screen{.a{x:1}}.b{x:2}')
        self.assertGreater(first, 0)
        self.assertEqual(scan.call_count, first)

    def test_files_that_cannot_be_cut_safely_stay_whole(self):
        self.assertTrue(prunable('.a{x:y}', 'assets/css/site-design.css'))
        self.assertFalse(prunable('.a{x:y}', 'assets/css/site-chrome.css'))  # every page has the shared header and footer
        for css in ('@import "x.css";', r'.a\?b{x:y}', '.a{x:"</style"}'):
            self.assertFalse(prunable(css, 'assets/css/site-design.css'), css)

    def test_page_tokens_read_markup_and_scripts_but_not_styles_or_generated_preloads(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        (root / 'js').mkdir()
        (root / 'js/x.js').write_text("add('from-script')")
        html = ('<style>.in-style{}</style><!-- home-perf preload --><link href="preload"><!-- /home-perf preload -->'
                '<source data-home-perf="image" srcset="generated"><p class="a b--c">word</p>'
                '<script src="/js/x.js?v=1"></script><script src="/js/missing.js"></script>')
        self.assertEqual(page_tokens(html, root), {'p', 'class', 'a', 'b--c', 'word', 'script', 'src', 'js', 'x', 'v', '1',
                                                   'missing', 'add', 'from-script'})


class ActiveHeadTest(unittest.TestCase):
    def test_only_stylesheets_that_take_effect_in_the_head_are_listed(self):
        page = ('<!-- <link rel="stylesheet" href="/no1.css"> --><link rel="stylesheet" href="/no2.css"><head>\n'
                '<link rel="stylesheet" href="/yes.css"/>\n<link rel="preload" as="style" href="/no3.css">'
                '<noscript><link rel="stylesheet" href="/no4.css"></noscript><template><style>no5</style></template>'
                '<style id="k">.a > .b{x:"<"}</style  >'
                '</head><body><link rel="stylesheet" href="/no6.css"><style>no7</style></body>')
        self.assertEqual(active_stylesheets(page),
                         {'<link rel="stylesheet" href="/yes.css"/>', '<style id="k">.a > .b{x:"<"}</style  >'})

    def test_reading_stops_after_the_last_head(self):
        seen = []
        original = html_text._ActiveHead.handle_starttag
        page = '<head><!-- </head> --><style>a</style></head><body><header>x</header><p>text</p></body>'
        with patch.object(html_text._ActiveHead, 'handle_starttag', lambda self, tag, attrs: (seen.append(tag), original(self, tag, attrs))):
            self.assertEqual(active_stylesheets(page), {'<style>a</style>'})
            self.assertEqual(seen, ['head', 'style'])
            # Not valid HTML, but a second head was always read too.
            self.assertEqual(active_stylesheets(page + '<HEAD\n><style>b</style></HEAD>'), {'<style>a</style>', '<style>b</style>'})

    def test_the_language_tags_are_read_from_the_head_only(self):
        from normalize_i18n_head import HeadInventory
        link = '<link rel="canonical" href="/a">'
        page = f'<html lang="ja"><head>{link}<!-- </head> --></head><body>{link}<p>text</p></body></html>'
        with patch.object(HeadInventory, 'handle_starttag', autospec=True, side_effect=HeadInventory.handle_starttag) as read:
            head = HeadInventory(page)
        self.assertEqual([call.args[1] for call in read.call_args_list], ['html', 'head', 'link'])
        self.assertEqual((head.head_end, head.tags), (page.index('</head><body>'), [(page.index(link), page.index(link) + len(link))]))
        self.assertEqual(HeadInventory(page + '<head></head>').head_end, len(page) + len('<head>'))


class PositionTest(unittest.TestCase):
    """HTMLParser reports lines and columns; the generators need the place in the source to edit it.

    Only "\\n" starts a new line for HTMLParser. The other line breaks of Unicode, which
    str.splitlines() also counts, must not move a position.
    """
    PAGE = ('<!DOCTYPE html>\r\n<html lang="ja"><head>\u2028<link rel="canonical" href="x">\n<style>\x0ca{}</style></head>\r'
            '<body>\x85\n\n  <p>本文\u2029</p> <a href="y">公式\nサイト</a>\x1c</body></html>\n')

    def spans(self, tag):
        """(start of the tag, end of the tag, start of the closing tag, end of the element) in PAGE."""
        start = self.PAGE.index('<' + tag)
        close = self.PAGE.index(f'</{tag}>')
        return start, self.PAGE.index('>', start) + 1, close, close + len(tag) + 3

    def test_every_parser_reports_places_in_the_source(self):
        import finalize_split_pages
        import normalize_i18n_head
        import site_translation_units
        import sync_page_design
        import sync_shared_chrome
        from perf import build_home

        design = {n.tag: (n.start, n.inner, n.close, n.end) for n in sync_page_design.Document(self.PAGE).nodes}
        chrome = {tag: (start, inner, end) for tag, _, start, inner, end in sync_shared_chrome.Elements(self.PAGE).elements}
        home = {n['tag']: (n['start'], n['inner'], n['end']) for n in build_home.HomeDocument(self.PAGE).nodes}
        units = {}

        def walk(node):
            units[node.tag] = (node.start, node.inner, node.end, node.stop)
            for child in node.children:
                walk(child)
        walk(site_translation_units.Parser(self.PAGE).root)
        for tag in ('html', 'head', 'body', 'p', 'a'):
            with self.subTest(tag=tag):
                start, inner, close, end = self.spans(tag)
                self.assertEqual(design[tag], (start, inner, close, end))
                self.assertEqual(units[tag], (start, inner, close, end))
                self.assertEqual(home[tag], (start, inner, close))
                if tag != 'p':  # the header and footer tool does not collect paragraphs
                    self.assertEqual(chrome[tag], (start, inner, end))

        head = normalize_i18n_head.HeadInventory(self.PAGE)
        self.assertEqual(head.html_range, self.spans('html')[:2])
        self.assertEqual(head.head_end, self.spans('head')[2])
        link = '<link rel="canonical" href="x">'
        self.assertEqual([self.PAGE[start:end].strip() for start, end in head.tags], [link])
        self.assertEqual(active_stylesheets(self.PAGE), {'<style>\x0ca{}</style>'})
        before = '<p>公式\u2028</p>\r\n\x0b\n<p> '
        label, english = next(iter(finalize_split_pages.EN_TEXT.items()))
        self.assertEqual(finalize_split_pages.finish_text_labels(f'{before}{label} </p>'), f'{before}{english} </p>')


class SourceParserTest(unittest.TestCase):
    """SourceParser reads plain tags itself. Its handlers must still see exactly what HTMLParser gives them."""
    ODD = (
        '<p class="a" data-b="c">', '</p>', '<P\nID="A" id="b" >', '</P >', '<br>', '<br/>', '<path d="M0 0"/>', '<a href=x>', "<a href='x'>",
        '<a href="?a&amp;b">', '<a href="?a&b">', '<input disabled>', '<a b="1"c="2">', '<a/b="1">', '<a b = "1">', '<a \u00e9="1">', '<x:y z:w="1">',
        '<a b="1', '<a b="<p>">', '<\u00e9>', '< a>', '<>', '</>', '</a', '</ a>', '<', '>', '"', '&', '&amp;', '&#39;', '&#x', '&nope ', 'a\r\n', '\u2028',
        '<!doctype html>', '<!-- <p class="a"> -->', '<!-->', '<!x>', '<?x y?>', '<![CDATA[x]]>', '<plaintext>',
        *(f'{slash}{tag}>' for tag in ('script', 'style', 'title', 'textarea', 'iframe', 'noscript') for slash in ('<', '</')),
    )

    def events(self, parser, source, convert_charrefs):
        """Every handler call: its place, the tag as written and the arguments."""
        class Recorder(parser):
            pass
        for name in ('starttag', 'startendtag', 'endtag', 'data', 'entityref', 'charref', 'comment', 'decl', 'pi'):
            setattr(Recorder, f'handle_{name}', lambda self, *found, name=name: seen.append((name, self.getpos(), self.get_starttag_text(), found)))
        Recorder.unknown_decl = Recorder.handle_decl
        seen = []
        reader = Recorder(source, convert_charrefs) if issubclass(parser, html_text.SourceParser) else Recorder(convert_charrefs=convert_charrefs)
        reader.feed(source)
        seen.append(('fed', reader.getpos()))
        reader.close()
        return [*seen, ('closed', reader.getpos())]

    def test_handlers_see_what_htmlparser_gives(self):
        root = Path(__file__).resolve().parents[1]
        pages = [(root / name).read_text(encoding='utf-8') for name in ('index.html', 'en/index.html', 'blog/index.html')]
        for source in (*pages, *(f'{a}x{b}' for a in self.ODD for b in self.ODD)):
            for convert_charrefs in (False, True):
                expected = self.events(HTMLParser, source, convert_charrefs)
                if self.events(html_text.SourceParser, source, convert_charrefs) != expected:
                    self.fail(f'convert_charrefs={convert_charrefs}: {source[:200]!r}')


class AssetAddressTest(unittest.TestCase):
    """Browsers keep CSS, scripts and images for days without asking again (see _headers), so a changed
    file needs a new address. Two tools that write different addresses would load one file twice."""

    def test_every_tool_adds_the_first_10_digits_of_the_content_hash(self):
        import install_path
        import note_flight
        import page_css_inline
        import sync_page_design
        import sync_shared_chrome

        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)

        def put(path, text):
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            (root / path).write_text(text)

        files = {'/assets/css/site-design.css', '/assets/css/site-chrome.css', '/assets/css/memo-inbox-header.css',
                 '/assets/css/note-flight.css', '/assets/img/qr-obsidian-guides-en.svg',
                 '/js/site-chrome.js', '/js/memo-inbox-header.js'}
        for file in files:
            put(file[1:], 'a{color:red}\n')
        route = 'memo-inbox/index.html'
        put('scripts/note-flight-pages.txt', route + '\n')
        page = '<html lang="en"><head></head><body><main>x</main></body></html>'
        with patch.object(sync_page_design, 'ROOT', root), patch.object(sync_shared_chrome, 'ROOT', root):
            page = sync_shared_chrome.transform(sync_page_design.transform(page, route), route)
        page = page_css_inline.inline(page, route, root)  # stops when a link does not carry the current version
        self.assertTrue(page_css_inline.is_inlined(page))
        page = note_flight.apply(page, route, root) + install_path.guide_qr(root, 'en')
        # printf 'a{color:red}\n' | shasum -a 256
        self.assertEqual(set(re.findall(r'(/[\w./-]+)\?v=(\w+)', page)), {(file, 'f1efdae771') for file in files})


def where(item):
    """(item, the process that handled it). The first item takes the longest."""
    time.sleep(0 if item else .3)
    return item, os.getpid()


def first(values):
    return next(iter(values))


def span(_):
    """When one item was worked on. Not time.monotonic(): two processes may count it from different moments."""
    start = time.time()
    time.sleep(.1)
    return start, time.time()


@patch('site_build_lib.one_pool.POOL_LOCK', '')  # never wait for another session
class ParallelTest(unittest.TestCase):
    def test_a_slow_first_batch_does_not_queue_the_entire_site(self):
        seen = []

        def arguments():
            for item in range(100):
                seen.append(item)
                yield item

        results = in_order(pow, [1] * 100, arguments(), jobs=2, least=3)
        self.assertEqual(next(results), 1)
        self.assertLessEqual(len(seen), 2 * 2 * 3)
        self.assertEqual(list(results), [1] * 99)
        self.assertEqual(seen, list(range(100)))

    def test_a_stop_iteration_from_one_item_never_ends_the_list(self):
        for jobs in (1, 2):
            with self.subTest(jobs=jobs), self.assertRaises(RuntimeError):
                list(in_order(first, [[0], [], [2], [3]], jobs=jobs))

    def test_results_keep_the_order_of_the_input_in_other_processes(self):
        self.assertEqual(list(in_order(where, range(4), jobs=1)), [(item, os.getpid()) for item in range(4)])
        results = list(in_order(where, range(4), jobs=2))
        self.assertEqual([item for item, _ in results], list(range(4)))
        self.assertNotIn(os.getpid(), [process for _, process in results])

    def test_two_pools_on_one_machine_take_turns(self):
        with tempfile.TemporaryDirectory() as folder, patch('site_build_lib.one_pool.POOL_LOCK', f'{folder}/lock'), \
                contextlib.redirect_stderr(io.StringIO()) as said, concurrent.futures.ThreadPoolExecutor(2) as sessions:
            first_pool, second_pool = sorted(sessions.map(lambda _: list(in_order(span, range(4), jobs=2)), range(2)))
        self.assertLess(max(end for _, end in first_pool), min(start for start, _ in second_pool))
        self.assertEqual(said.getvalue().count('Another command is processing all pages'), 1)

    def test_a_pool_starts_without_the_lock_rather_than_not_at_all(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stderr(io.StringIO()):
            held = Path(folder, 'lock')
            with held.open('w') as other:
                fcntl.flock(other, fcntl.LOCK_EX)
                for lock, wait in ((held, .3), (Path(folder, 'missing/lock'), 60)):
                    with self.subTest(lock=lock), patch('site_build_lib.one_pool.POOL_LOCK', str(lock)), patch('site_build_lib.one_pool.LONGEST_WAIT', wait):
                        self.assertEqual([item for item, _ in in_order(where, range(4), jobs=2)], list(range(4)))
                with patch('site_build_lib.one_pool.POOL_LOCK', str(held)):  # one process never waits
                    self.assertEqual([item for item, _ in in_order(where, range(4), jobs=1)], list(range(4)))

    def test_a_few_items_do_not_start_a_process(self):
        for count, stays_here in ((5, True), (6, False)):
            with self.subTest(count=count):
                results = list(in_order(where, range(count), jobs=2, least=3))
                self.assertEqual([item for item, _ in results], list(range(count)))
                self.assertEqual(os.getpid() in {process for _, process in results}, stays_here)

    def test_the_publish_job_keeps_one_process(self):
        for ignore_environment, processors, jobs in ((1, 4, 1), (0, 4, 4), (0, 64, 8), (0, None, 1)):
            with self.subTest(ignore_environment=ignore_environment, processors=processors), \
                    patch.object(sys, 'flags', SimpleNamespace(ignore_environment=ignore_environment)), \
                    patch('os.cpu_count', return_value=processors):
                self.assertEqual(default_jobs(), jobs)
