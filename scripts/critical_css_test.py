"""First-paint CSS delivery: round trip and fail-safe fallbacks (no browser)."""
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import critical_css as cc

FIXTURE = cc.ROOT / 'scripts/perf/fixtures/first-paint-structure.json'
CSS = 'body{margin:0}.hero{color:red}.far{color:blue}\n'
CRIT = 'body{margin:0}\n.hero{color:red}'
PAGE = ('<!DOCTYPE html><html><head><title>t</title>\n'
        '<link rel="stylesheet" href="/assets/css/a.css?v={v}">\n</head>'
        '<body><h1 class="hero">x</h1><p class="far">y</p></body></html>\n')


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


class FirstPaintCss(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / 'assets/css').mkdir(parents=True)
        (self.root / 'scripts/perf/critical-css').mkdir(parents=True)
        (self.root / 'assets/css/a.css').write_text(CSS)
        (self.root / 'scripts/perf/critical-css/c.css').write_text(CRIT)
        self.page = PAGE.replace('{v}', sha(CSS)[:10])
        self.manifest = {'p.html': {'tokens_sha256': cc.tokens_digest(self.page), 'sheets': [{
            'source': 'assets/css/a.css', 'source_sha256': sha(CSS),
            'critical': 'scripts/perf/critical-css/c.css', 'critical_sha256': sha(CRIT)}]}}
        self.write_manifest()

    def write_manifest(self):
        (self.root / 'scripts/perf/critical-css.json').write_text(json.dumps(self.manifest))
        cc.first_paint.cache_clear()

    def tearDown(self):
        cc.first_paint.cache_clear()
        self.tmp.cleanup()

    def test_round_trip_keeps_position_and_url(self):
        out = cc.apply(self.page, 'p.html', self.root)
        href = f'/assets/css/a.css?v={sha(CSS)[:10]}'
        self.assertIn(f'<style data-critical-css="a.css">\n{CRIT}\n</style>\n'
                      f'<link rel="stylesheet" href="{href}" media="print" onload="this.media=\'all\'">'
                      f'<noscript><link rel="stylesheet" href="{href}"></noscript>', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), self.page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_self_closing_link_round_trips_byte_for_byte(self):
        page = self.page.replace(f'v={sha(CSS)[:10]}">', f'v={sha(CSS)[:10]}"/>')
        out = cc.apply(page, 'p.html', self.root)
        href = f'/assets/css/a.css?v={sha(CSS)[:10]}'
        self.assertIn(f'media="print" onload="this.media=\'all\'">'
                      f'<noscript><link rel="stylesheet" href="{href}"/></noscript>', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_href_first_link_round_trips_byte_for_byte(self):
        v = sha(CSS)[:10]
        page = self.page.replace(f'<link rel="stylesheet" href="/assets/css/a.css?v={v}">',
                                 f'<link href="/assets/css/a.css?v={v}" rel="stylesheet"/>')
        out = cc.apply(page, 'p.html', self.root)
        self.assertIn(f'<noscript><link href="/assets/css/a.css?v={v}" rel="stylesheet"/></noscript>', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_both_link_forms_on_one_page_fall_back(self):
        tag = f'<link rel="stylesheet" href="/assets/css/a.css?v={sha(CSS)[:10]}">'
        page = self.page.replace(tag, tag + '\n' + tag[:-1] + '/>')
        self.assertEqual(cc.apply(page, 'p.html', self.root), page)

    def test_fragment_rescroll_is_added_once_and_removed(self):
        out = cc.apply(self.page, 'p.html', self.root)
        self.assertEqual(out.count('data-critical-css-fragment'), 1)
        self.assertIn(cc.FRAGMENT + cc.DEFER + '</head>', out)
        self.assertNotIn('data-critical-css-fragment', cc.normalize(out, 'p.html', self.root))
        fallback = cc.apply(self.page, 'other.html', self.root)
        self.assertNotIn('data-critical-css-fragment', fallback)

    def test_long_body_defer_only_where_the_page_has_one(self):
        self.assertNotIn('data-critical-css-long', cc.apply(self.page, 'p.html', self.root))
        long = self.page.replace('</body>', '<main><div class="blog-grid"><p>a</p></div></main></body>', 1)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(long)
        self.write_manifest()
        out = cc.apply(long, 'p.html', self.root)
        self.assertEqual(out.count(cc.LONG), 1)
        self.assertIn(cc.LONG + cc.FRAGMENT + cc.DEFER + '</head>', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), long)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_long_selector_needs_the_exact_class(self):
        self.assertTrue(cc._long('<main><div class="x table-scroll y"></div></main>'))
        self.assertTrue(cc._long('<main><div class="page-content__body"></div></main>'))
        self.assertFalse(cc._long('<main><div class="ce-table-scroll"></div></main>'))
        self.assertFalse(cc._long('<div class="blog-grid"></div><main></main>'))

    def test_offscreen_defer_style_is_added_once_and_removed(self):
        out = cc.apply(self.page, 'p.html', self.root)
        self.assertEqual(out.count(cc.DEFER), 1)
        self.assertIn(cc.FRAGMENT + cc.DEFER + '</head>', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), self.page)
        self.assertEqual(cc.DEFER.count('<'), 4)
        self.assertNotIn('data-critical-css-defer', cc.apply(self.page, 'other.html', self.root))

    def test_open_disclosure_keeps_its_chapter_rendered_when_summary_loses_focus(self):
        block = ('<main><section class="lp-section"><details><summary>How?</summary>'
                 '<p><a href="/guide/">Read the guide</a></p></details></section></main>')
        page = self.page.replace('</body>', block + '</body>')
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        out = cc.apply(page, 'p.html', self.root)
        self.assertIn('main :is(.lp-section,.ce-chapter):has(details[open] a[href])'
                      '{content-visibility:visible!important}', out)
        self.assertIn('content-visibility:auto;contain-intrinsic-block-size:auto 600px', out)
        self.assertEqual(out.count('<style data-critical-css-defer>'), 1)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)
        self.assertEqual(cc.defer_for(block, 'obsidian/getting-started/index.html'), cc.DEFER)
        self.assertEqual(cc.defer_for(block, 'es/obsidian/what-is-vault/index.html'), cc.DEFER)
        self.assertEqual(cc.defer_for(block.replace('<main>', '<header>').replace('</main>', '</header>'),
                                      'p.html'), cc.DEFER)
        self.assertEqual(cc.defer_for(block.replace(' href=', ' data-href='), 'p.html'), cc.DEFER)
        toc = ('<main><details><summary>Contents</summary><a href="#a">A</a></details>'
               '<section class="lp-section" id="a">A</section></main>')
        self.assertEqual(cc.defer_for(toc, 'p.html'), cc.DEFER)
        self.assertTrue(cc.has_defer(out))
        self.assertFalse(cc.has_defer(out.replace('visible!important', 'hidden!important')))
        outside = block.replace('<p>', '</details><p>').replace('</p></details>', '</p>')
        self.assertEqual(cc.defer_for(outside, 'p.html'), cc.DEFER)

    def test_hero_webp_is_preloaded_after_charset_and_removed(self):
        hero = ('<picture><source type="image/webp" srcset="/assets/img/h-0123456789ab.webp">'
                '<img alt="" fetchpriority="high" src="/assets/img/h.png"></picture>')
        page = self.page.replace('<head>', '<head><meta charset="utf-8">\n').replace('<body>', '<body>' + hero)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        self.assertNotIn('data-critical-css-hero', cc.apply(page, 'p.html', self.root))
        cc.HERO_PRELOAD = cc.HERO_PRELOAD | {'p.html'}
        self.addCleanup(setattr, cc, 'HERO_PRELOAD', cc.HERO_PRELOAD - {'p.html'})
        out = cc.apply(page, 'p.html', self.root)
        link = cc._preload('/assets/img/h-0123456789ab.webp')
        self.assertEqual(out.count(link), 1)
        self.assertIn('<meta charset="utf-8">\n' + link, out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)
        lazy = page.replace('fetchpriority="high"', 'loading="lazy"')
        self.assertNotIn('data-critical-css-hero', cc.apply(lazy, 'p.html', self.root))
        self.assertNotIn('data-critical-css-hero', cc.apply(self.page, 'p.html', self.root))
        self.assertEqual(cc.apply(page, 'other.html', self.root), page)

    def test_late_stylesheets_wait_for_the_hero_and_round_trip(self):
        hero = ('<picture><source type="image/webp" srcset="/assets/img/h-0123456789ab.webp">'
                '<img alt="" fetchpriority="high" src="/assets/img/h.png"></picture>')
        page = self.page.replace('<head>', '<head><meta charset="utf-8">\n').replace('<body>', '<body>' + hero)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        self.assertNotIn('data-critical-css-late', cc.apply(page, 'p.html', self.root))
        cc.LATE_CSS = cc.LATE_CSS | {'p.html'}
        self.addCleanup(setattr, cc, 'LATE_CSS', cc.LATE_CSS - {'p.html'})
        out = cc.apply(page, 'p.html', self.root)
        holder = cc._late_holder(f'/assets/css/a.css?v={sha(CSS)[:10]}')
        self.assertEqual(out.count(holder), 1)
        self.assertNotIn('media="print" onload', out)
        self.assertIn('<noscript><link rel="stylesheet" href="/assets/css/a.css?v=' + sha(CSS)[:10] + '"', out)
        self.assertEqual(out.count(cc.LATE), 1)
        self.assertIn('</picture>' + cc.LATE, out)
        self.assertNotIn('<', cc.LATE[len('<script data-critical-css-late>'):-len('</script>')])
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)
        lazy = page.replace('fetchpriority="high"', 'loading="lazy"')
        self.assertNotIn('data-critical-css-late', cc.apply(lazy, 'p.html', self.root))

    def test_responsive_hero_is_preloaded_by_srcset_and_round_trips(self):
        srcset = '/assets/img/h-860-0123456789ab.webp 860w, /assets/img/h-0123456789ab.webp 1720w'
        sizes = '(max-width: 767px) calc(100vw - 62px), 501px'
        hero = (f'<picture><source type="image/webp" srcset="{srcset}" sizes="{sizes}">'
                '<img alt="" fetchpriority="high" src="/assets/img/h.png"></picture>')
        viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        page = self.page.replace('<head>', '<head><meta charset="utf-8">\n' + viewport).replace('<body>', '<body>' + hero)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        cc.HERO_PRELOAD = cc.HERO_PRELOAD | {'p.html'}
        self.addCleanup(setattr, cc, 'HERO_PRELOAD', cc.HERO_PRELOAD - {'p.html'})
        out = cc.apply(page, 'p.html', self.root)
        self.assertEqual(out.count('data-critical-css-hero'), 1)
        self.assertIn(f'<link rel="preload" as="image" imagesrcset="{srcset}" imagesizes="{sizes}" type="image/webp"', out)
        self.assertNotIn('<link rel="preload" as="image" href=', out)
        self.assertIn(viewport + '<link rel="preload" as="image" imagesrcset=', out)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_late_stylesheets_also_wait_for_a_plain_img_hero(self):
        hero = '<div><img alt="" fetchpriority="high" src="/assets/img/h-0123456789ab.webp" width="640"/></div>'
        page = self.page.replace('<head>', '<head><meta charset="utf-8">\n').replace('<body>', '<body>' + hero)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        cc.LATE_CSS = cc.LATE_CSS | {'p.html'}
        self.addCleanup(setattr, cc, 'LATE_CSS', cc.LATE_CSS - {'p.html'})
        out = cc.apply(page, 'p.html', self.root)
        self.assertIn('width="640"/>' + cc.LATE + '</div>', out)
        self.assertIn('p.tagName=="IMG"', cc.LATE)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)
        responsive = page.replace('src="/assets', 'srcset="/x.webp 1x" src="/assets')
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(responsive)
        self.write_manifest()
        self.assertNotIn(cc.LATE, cc.apply(responsive, 'p.html', self.root))

    def test_late_stylesheets_wait_for_the_home_avif_hero(self):
        hero = ('<picture class="hero__photograph"><source type="image/avif" srcset="/assets/h-1.avif 600w">'
                '<img alt="" fetchpriority="high" src="/assets/img/h.webp" srcset="/assets/img/h.webp 600w"/></picture>')
        page = self.page.replace('<head>', '<head><meta charset="utf-8">\n').replace('<body>', '<body>' + hero)
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        self.assertNotIn('data-critical-css-late', cc.apply(page, 'p.html', self.root))
        cc.LATE_CSS = cc.LATE_CSS | {'p.html'}
        self.addCleanup(setattr, cc, 'LATE_CSS', cc.LATE_CSS - {'p.html'})
        out = cc.apply(page, 'p.html', self.root)
        self.assertIn('</picture>' + cc.LATE, out)
        self.assertEqual(out.count(cc._late_holder(f'/assets/css/a.css?v={sha(CSS)[:10]}')), 1)
        self.assertEqual(cc.normalize(out, 'p.html', self.root), page)
        self.assertEqual(cc.apply(out, 'p.html', self.root), out)

    def test_every_late_stylesheet_route_is_listed(self):
        self.assertTrue(cc.LATE_CSS <= set(cc.first_paint(cc.ROOT)))

    def test_every_hero_preload_route_is_listed(self):
        self.assertTrue(cc.HERO_PRELOAD <= set(cc.first_paint(cc.ROOT)))

    def test_edited_fragment_script_is_replaced_by_the_reviewed_one(self):
        out = cc.apply(self.page, 'p.html', self.root)
        edited = out.replace('scrollIntoView(', 'scrollTo(')
        self.assertEqual(cc.normalize(edited, 'p.html', self.root), self.page)
        self.assertEqual(cc.apply(edited, 'p.html', self.root), out)

    def test_structure_is_the_canonical_page_and_its_stored_digest(self):
        (self.root / 'p.html').write_text(cc.apply(self.page, 'p.html', self.root))
        self.assertEqual(cc.structure(['p.html'], self.root),
                         {'p.html': {'html': self.page, 'tokens_sha256': self.manifest['p.html']['tokens_sha256']}})

    def test_unlisted_route_is_unchanged(self):
        self.assertEqual(cc.apply(self.page, 'other.html', self.root), self.page)

    def test_changed_stylesheet_falls_back_to_blocking_link(self):
        (self.root / 'assets/css/a.css').write_text(CSS + '.new{}')
        self.assertEqual(cc.apply(self.page, 'p.html', self.root), self.page)

    def test_changed_markup_names_fall_back(self):
        page = self.page.replace('class="far"', 'class="far new-card"')
        self.assertEqual(cc.apply(page, 'p.html', self.root), page)

    def test_prose_edit_keeps_delivery(self):
        page = self.page.replace('>x<', '>changed words<')
        self.assertIn('data-critical-css', cc.apply(page, 'p.html', self.root))

    def test_tampered_inline_file_falls_back(self):
        (self.root / 'scripts/perf/critical-css/c.css').write_text(CRIT + '.x{}')
        self.assertEqual(cc.apply(self.page, 'p.html', self.root), self.page)

    def test_modified_block_is_an_error(self):
        out = cc.apply(self.page, 'p.html', self.root).replace("this.media='all'", "x")
        with self.assertRaises(ValueError):
            cc.normalize(out, 'p.html', self.root)

    def test_link_outside_head_is_not_replaced(self):
        page = self.page.replace('\n<link rel="stylesheet"', '\n<link rel="preload"', 1)
        page = page.replace('</p>', f'</p><link rel="stylesheet" href="/assets/css/a.css?v={sha(CSS)[:10]}">')
        self.manifest['p.html']['tokens_sha256'] = cc.tokens_digest(page)
        self.write_manifest()
        self.assertEqual(cc.apply(page, 'p.html', self.root), page)


class FixedAnswers(unittest.TestCase):
    """Fixed pages with answers written by hand in FIXTURE. Never compute an answer from the code."""

    def cases(self, kind, at_least):
        cases = json.loads(FIXTURE.read_text(encoding='utf-8'))[kind]
        self.assertGreaterEqual(len(cases), at_least, f'{kind}: cases are added, not dropped')
        return cases

    def test_structure_names_and_digest(self):
        for case in self.cases('structure', 23):
            with self.subTest(case['name']):
                self.assertEqual(sorted(cc.structure_tokens(case['html'])), case['tokens'])
                self.assertEqual(cc.tokens_digest(case['html']), case['tokens_sha256'])

    def test_delivered_page_comes_back_as_the_canonical_page(self):
        for case in self.cases('restore', 6):
            route = case['route']
            delivered, canonical = ('\n'.join(case[key]) for key in ('delivered', 'canonical'))
            with self.subTest(case['name']):
                self.assertEqual(cc.canonical(delivered, route), canonical)
                self.assertEqual(cc.canonical(canonical, route), canonical)
                self.assertEqual(cc.tokens_digest(canonical), case['tokens_sha256'])


class BrowserTool(unittest.TestCase):
    """The parts of scripts/perf/critical_css.cjs that need no browser."""

    def node(self, code):
        run = subprocess.run(['node', '-e', "const tool = require('./scripts/perf/critical_css.cjs');" + code],
                             cwd=cc.ROOT, capture_output=True, encoding='utf-8')
        self.assertEqual(run.returncode, 0, run.stderr)
        return json.loads(run.stdout)

    def test_all_leaves_out_only_the_routes_it_refuses(self):
        everything, named, *refused = self.node('''
            const manifest = {'a.html': {}, 'index.html': {}, 'p.html': {}}, profiles = {'p.html': [{}]};
            const choose = (...args) => { try { return tool.selectRoutes(args, manifest, profiles); } catch (e) { return e.message; } };
            console.log(JSON.stringify([choose('--all'), choose('a.html', 'new.html'), choose('a.html', 'index.html'), choose('p.html')]));''')
        self.assertEqual(everything, {'routes': ['a.html'], 'kept': ['index.html', 'p.html']})
        self.assertEqual(named, {'routes': ['a.html', 'new.html'], 'kept': []})
        self.assertEqual(refused, ['index.html: has its own CSS delivery', 'p.html: has its own CSS delivery'])

    def test_page_and_digest_come_from_critical_css_py(self):
        routes = sorted(cc.first_paint(cc.ROOT))[:2]
        got = self.node(f'console.log(JSON.stringify(tool.canonicalPages({json.dumps(routes)})))')
        self.assertEqual(got, cc.structure(routes))


if __name__ == '__main__':
    unittest.main()
