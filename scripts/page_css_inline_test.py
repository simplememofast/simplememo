# 部品も本物を読む: 公開ページのCSSが埋め込み済みかを調べる
"""Inline page CSS: exact round trip, stale detection and the names it keeps."""
import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path

import page_css_inline as inline_css
from search_css_profiles import apply, normalize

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


CHAPTERS = '<main>' + '<section class="lp-section"><p class="used">x</p></section>' * 3 + '</main>'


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

    def test_inlined_page_defers_offscreen_chapters_once(self):
        from critical_css import DEFER
        root = site(CSS, page())
        self.assertNotIn(DEFER, inline_css.inline(page(), 'guide.html', root))  # nothing to defer
        self.assertNotIn(DEFER, inline_css.inline(page(body=CHAPTERS.replace('</section>' * 1, '</section>', 1)
                                                         .replace('<section class="lp-section"><p class="used">x</p></section>', '', 1)),
                                                  'guide.html', root))  # two chapters: still nothing
        out = inline_css.inline(page(body=CHAPTERS), 'guide.html', root)
        self.assertEqual(out.count(DEFER), 1)
        self.assertIn('</style>' + DEFER + '</head>', out)  # right after the last inline block
        self.assertEqual(inline_css.inline(out, 'guide.html', root, previous=out), out)
        self.assertEqual(inline_css.restore(out), page(body=CHAPTERS))
        plain = '<html><head></head><body><p>x</p></body></html>'
        self.assertEqual(inline_css.inline(plain, 'guide.html', root), plain)  # nothing inlined
        self.assertEqual(inline_css.restore(plain + DEFER), plain + DEFER)  # not ours to remove
        without = out.replace(DEFER, '')  # a page converted before the deferral keeps its form
        self.assertEqual(inline_css.inline(without, 'guide.html', root, previous=without), without)
        self.assertEqual(inline_css.inline(without, 'guide.html', root, previous=without, defer=True), out)
        own = page(body=CHAPTERS).replace('</head>', '<style>main section{content-visibility:auto}</style></head>')
        self.assertNotIn(DEFER, inline_css.inline(own, 'guide.html', root))  # the page's own rule wins
        shutil.rmtree(root)

    def test_inline_open_details_keep_their_links_stable_across_rebuilds(self):
        from critical_css import DEFER
        faq = ('<details><summary>Question</summary>'
               '<a href="/notes/">Answer</a></details>')
        body = CHAPTERS.replace('</section></main>', faq + '</section></main>')
        source = page(body=body)
        root = site(CSS, source)
        self.addCleanup(shutil.rmtree, root)
        previous = inline_css.inline(page(body=CHAPTERS), 'guide.html', root)
        self.assertIn(DEFER, previous)
        out = inline_css.inline(source, 'guide.html', root, previous=previous)
        self.assertIn(':has(details[open] a[href])', out)
        self.assertEqual(inline_css.inline(out, 'guide.html', root, previous=out), out)
        self.assertEqual(inline_css.restore(out), source)
        self.assertEqual(inline_css.inline(page(body=CHAPTERS), 'guide.html', root, previous=out), previous)
        held = inline_css.inline(source, 'en/obsidian/what-is-vault/index.html', root, previous=previous)
        self.assertIn(DEFER, held)
        self.assertNotIn(':has(details[open] a[href])', held)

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

    def test_names_in_a_linked_script_keep_their_rules(self):
        source = page(body='<p class="used">x</p><script src="/js/status.js?v=1" defer></script>')
        root = site(CSS, source)
        self.addCleanup(shutil.rmtree, root)
        self.assertNotIn('.status--error', inline_css.inline(source, 'guide.html', root))  # no such file
        (root / 'js').mkdir()
        (root / 'js/status.js').write_text("el.className = 'status--' + kind;")
        self.assertIn('.status--error{color:red}', inline_css.inline(source, 'guide.html', root))

    def test_a_less_than_sign_in_css_does_not_end_the_block(self):
        css = '.used::before{content:"< </b> </styl"}' + CSS
        source = page(css)
        root = site(css, source)
        self.addCleanup(shutil.rmtree, root)
        out = inline_css.inline(source, 'guide.html', root)
        self.assertIn('content:"< </b> </styl"', out)
        two = out.replace('</head>', out[out.index('<style '):out.index('</style>') + 8] + '</head>')
        self.assertEqual([m['css'].count('</styl"') for m in inline_css.BLOCK.finditer(two)], [1, 1])
        self.assertEqual(inline_css.restore(out), source)
        self.assertEqual(inline_css.inline(out, 'guide.html', root, previous=out), out)
        self.assertIsNone(inline_css.BLOCK.search(out.replace('</style>', '')))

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

    def test_press_kits_are_inlined_although_the_citation_tool_writes_them(self):
        # build-citation-assets.py --check compares them with its own output,
        # which ends with the same inline step (search_css_profiles.apply).
        for route in ('press/index.html', 'en/press/index.html'):
            self.assertTrue(inline_css.eligible(route), route)
            self.assertTrue(inline_css.is_inlined((ROOT / route).read_text()), route)

    def test_repository_pages_are_current(self):
        stale = []
        for route in inline_css.pages(ROOT)[::25]:
            delivered = (ROOT / route).read_text()
            if inline_css.is_inlined(delivered):
                if apply(normalize(delivered, route), route) != delivered:
                    stale.append(route)
        self.assertEqual(stale, [])


if __name__ == '__main__':
    unittest.main()
