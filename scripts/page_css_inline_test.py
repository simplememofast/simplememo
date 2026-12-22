"""Inline page CSS: exact round trip, stale detection and the names it keeps."""
import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path

import page_css_inline as inline_css
from search_css_profiles import apply, normalize
from site_build_lib.css_text import css_blocks, css_selectors, page_tokens, prunable, purge_unused, required_names
from site_build_lib.html_text import active_stylesheets

ROOT = inline_css.ROOT


def site(css, page):
    root = Path(tempfile.mkdtemp())
    (root / 'assets/css').mkdir(parents=True)
    (root / 'assets/css/site-design.css').write_text(css)
    (root / 'scripts/perf').mkdir(parents=True)
    (root / 'scripts/perf/search-css-profiles.json').write_text('{}')
    (root / 'guide.html').write_text(page)
    return root


def version(css):
    return hashlib.sha256(css.encode()).hexdigest()[:10]


CSS = 'img{max-width:100%}.used{color:red}.unused{color:blue}.status--error{color:red}'


def page(css=CSS, body='<p class="used">x</p>', form='<link rel="stylesheet" href="{href}">'):
    href = f'/assets/css/site-design.css?v={version(css)}'
    return f'<html><head>{form.format(href=href)}</head><body>{body}</body></html>'


class PageCssInlineTest(unittest.TestCase):
    def setUp(self):
        inline_css._sheet.cache_clear()
        inline_css._cut.cache_clear()

    def test_cut_keeps_used_and_nameless_rules(self):
        root = site(CSS, page())
        out = inline_css.inline(page(), 'guide.html', root)
        self.assertIn('img{max-width:100%}', out)
        self.assertIn('.used{color:red}', out)
        self.assertNotIn('.unused', out)
        self.assertNotIn('<link', out)
        shutil.rmtree(root)

    def test_every_link_form_round_trips_byte_exact(self):
        for form, _ in inline_css.FORMS:
            with self.subTest(form=form):
                source = page(form=form)
                root = site(CSS, source)
                out = inline_css.inline(source, 'guide.html', root)
                self.assertEqual(inline_css.restore(out), source)
                shutil.rmtree(root)

    def test_generators_keep_the_form_the_page_has_on_disk(self):
        root = site(CSS, page())
        self.assertEqual(apply(page(), 'guide.html', root), page())  # links stay links
        delivered = inline_css.inline(page(), 'guide.html', root)
        (root / 'guide.html').write_text(delivered)
        self.assertEqual(normalize(delivered, 'guide.html', root), page())
        self.assertEqual(apply(normalize(delivered, 'guide.html', root), 'guide.html', root), delivered)
        shutil.rmtree(root)

    def test_new_class_or_changed_stylesheet_makes_the_page_stale(self):
        root = site(CSS, page())
        delivered = inline_css.inline(page(), 'guide.html', root)
        (root / 'guide.html').write_text(delivered)
        edited = delivered.replace('<p class="used">', '<p class="used unused">')
        self.assertNotEqual(apply(edited, 'guide.html', root), edited)
        self.assertIn('.unused{color:blue}', apply(edited, 'guide.html', root))
        changed = CSS.replace('color:red', 'color:green', 1)
        (root / 'assets/css/site-design.css').write_text(changed)
        inline_css._sheet.cache_clear()
        bumped = delivered.replace(version(CSS), version(changed))
        regenerated = apply(normalize(bumped, 'guide.html', root), 'guide.html', root)
        self.assertNotEqual(regenerated, bumped)
        self.assertIn('.used{color:green}', regenerated)
        with self.assertRaisesRegex(ValueError, 'not the current version'):
            apply(delivered, 'guide.html', root)  # stale ?v= is never inlined
        shutil.rmtree(root)

    def test_removed_markup_never_fails_a_check(self):
        root = site(CSS, page())
        delivered = inline_css.inline(page(), 'guide.html', root)
        (root / 'guide.html').write_text(delivered)
        trimmed = delivered.replace('<p class="used">x</p>', '')
        self.assertEqual(apply(trimmed, 'guide.html', root), trimmed)
        shutil.rmtree(root)

    def test_prose_does_not_change_the_cut(self):
        root = site(CSS, page())
        delivered = inline_css.inline(page(), 'guide.html', root)
        (root / 'guide.html').write_text(delivered)
        prose = delivered.replace('>x</p>', '>unused words</p>')
        self.assertEqual(apply(prose, 'guide.html', root), prose)
        shutil.rmtree(root)

    def test_names_built_at_run_time_keep_their_rules(self):
        script = "el.className = 'status--' + kind;"
        source = page(body=f'<p class="used">x</p><script>{script}</script>')
        root = site(CSS, source)
        self.assertIn('.status--error{color:red}', inline_css.inline(source, 'guide.html', root))
        shutil.rmtree(root)

    def test_inactive_links_are_left_alone(self):
        source = page().replace('<head>', '<head><noscript><link rel="stylesheet" href="/assets/css/x.css"></noscript>')
        root = site(CSS, source)
        out = inline_css.inline(source, 'guide.html', root)
        self.assertIn('<noscript><link rel="stylesheet" href="/assets/css/x.css"></noscript>', out)
        shutil.rmtree(root)

    def test_home_pages_and_non_pages_are_not_eligible(self):
        for route in ('index.html', 'en/index.html', 'zh-Hant/index.html', 'admin/index.html', 'docs/a.html'):
            self.assertFalse(inline_css.eligible(route), route)
        for route in ('memo-taking-tips/index.html', 'best-memo-app/index.html'):
            self.assertTrue(inline_css.eligible(route), route)
        # Reviewed first-paint CSS routes (scripts/critical_css.py) keep that instead.
        for route in sorted(inline_css.first_paint(ROOT))[:20]:
            self.assertFalse(inline_css.eligible(route), route)

    def test_pages_whose_bytes_another_tool_owns_stay_links(self):
        # build-citation-assets.py --check and the full-public-assets byte pin
        # compare these pages byte for byte with their own output.
        for route in sorted(inline_css.CITATION_PAGES | inline_css._pinned(ROOT)):
            self.assertFalse(inline_css.eligible(route), route)
            self.assertFalse(inline_css.is_inlined((ROOT / route).read_text()), route)
        self.assertIn('obsidian/uri-scheme/results/index.html', inline_css._pinned(ROOT))

    def test_repository_pages_are_current(self):
        stale = []
        for route in inline_css.pages(ROOT)[::25]:
            delivered = (ROOT / route).read_text()
            if inline_css.is_inlined(delivered):
                if apply(normalize(delivered, route), route) != delivered:
                    stale.append(route)
        self.assertEqual(stale, [])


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


if __name__ == '__main__':
    unittest.main()
