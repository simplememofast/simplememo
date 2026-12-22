"""Fixed answers for the parts in scripts/site_build_lib/. Run by: python3 scripts/site_build.py --selftest"""
import shutil
import tempfile
import unittest
from pathlib import Path

from site_build_lib.css_text import css_blocks, css_selectors, page_tokens, prunable, purge_unused, required_names
from site_build_lib.html_text import active_stylesheets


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
