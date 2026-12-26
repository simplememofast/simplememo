"""Exercise the real route inventory, including intentionally broken artifacts."""
import copy
import re
import unittest
from unittest.mock import patch

import critical_css
import install_path
import note_flight
from search_css_profiles import MARKER, ROOT, apply, normalize, search_profiles, variants


class SearchCssProfilesTest(unittest.TestCase):
    def test_install_paths_keep_editorial_links_and_round_trip(self):
        inventory = install_path.routes(ROOT)
        self.assertTrue(inventory)
        for route in sorted(inventory):
            with self.subTest(route=route):
                delivered = (ROOT / route).read_text()
                unanimated = note_flight.normalize(delivered, route)
                restored = install_path.normalize(unanimated, route)
                self.assertEqual(delivered.count('<style data-install-path='), 1)
                self.assertNotIn('data-install-', restored)
                self.assertEqual(install_path.apply(restored, route, ROOT), unanimated)
                self.assertEqual(note_flight.apply(unanimated, route, ROOT), delivered)
                if 'data-install-link="next"' in delivered:
                    self.assertNotIn('class="note-flight-link"', delivered)
                store = r'<a\b[^<>]*href="https://apps\.apple\.com/[^"<>]*6758438948[^<>]*>'
                original = delivered
                if 'data-install-link="store"' in delivered:
                    self.assertIn(route.removeprefix('en/'), install_path.STORE_NAV)
                    locale = 'en' if route.startswith('en/') else 'ja'
                    direct = install_path.obsidian_store_nav(ROOT, locale)
                    self.assertEqual(delivered.count(direct), 1)
                    original = delivered.replace(direct, '', 1)
                self.assertEqual(re.findall(store, original), re.findall(store, restored))
                self.assertTrue(re.search(store, delivered) or 'data-install-link=' in delivered)
                for target in re.findall(r'<a data-install-link="[^"]+"[^<>]*href="(/[^"]+)"', delivered):
                    page, sep, fragment = target[1:].partition('#')
                    destination = ROOT / page / 'index.html'
                    self.assertTrue(destination.is_file())
                    if sep:
                        self.assertEqual(fragment, 'vault-preview')
                        self.assertEqual(destination.read_text().count(f'id="{fragment}"'), 1)

    def test_store_nav_keeps_guide_preview_pricing_and_apple_attribution(self):
        expected = {'obsidian/uri-scheme/index.html'}
        self.assertEqual(install_path.STORE_NAV, expected)
        for route in expected:
            for prefix, region in [('', 'jp'), ('en/', 'us')]:
                delivered = (ROOT / (prefix + route)).read_text()
                head, main = delivered.split('<main', 1)
                self.assertEqual(head.count('data-install-link="store"'), 1)
                self.assertEqual(delivered.count('/js/app-store-tracking.js'), 1)
                self.assertEqual(delivered.count('data-ga4="deferred"'), 1)
                self.assertNotIn('data-sitewide-app-routes="true"', delivered)
                self.assertNotIn('<a data-install-link="guide"', head)
                self.assertIn(f'https://apps.apple.com/{region}/app/id6758438948?ppid='
                              '1408d7a4-3249-4c87-a079-e13032312579&amp;pt=128498560&amp;ct=web_obsidian_v1&amp;mt=8', head)
                self.assertIn(f'data-install-link="example" href="/{prefix}download/#vault-preview"', main)
                self.assertIn(f'data-install-link="next" href="/{prefix}download/"', main)
            for locale in ('zh', 'zh-Hant', 'ar', 'ko', 'pt-BR', 'es', 'id', 'tr'):
                rendered = (ROOT / locale / route).read_text()
                nav = rendered.split('<main', 1)[0]
                self.assertEqual(nav.count(f'<a data-install-link="guide" class="global-nav__cta" href="/{locale}/download/"'), 1)
                self.assertNotIn('data-install-link="store"', nav)
                self.assertTrue((ROOT / locale / 'download/index.html').is_file())
        with patch('install_path.json.loads', return_value={'cpps': [
                {'id': 'obsidian-vault', 'asc_visible': False, 'asc_state': 'APPROVED'}]}):
            with self.assertRaisesRegex(ValueError, 'Missing approved'):
                install_path.obsidian_store_nav(ROOT, 'ja')

    def test_public_obsidian_guides_have_a_mobile_route_and_one_desktop_code(self):
        inventory = install_path.routes(ROOT)
        for prefix in ('', 'en/'):
            for file in (ROOT / prefix / 'obsidian').rglob('index.html'):
                route = file.relative_to(ROOT).as_posix()
                with self.subTest(route=route):
                    delivered = file.read_text()
                    if route == prefix + 'obsidian/uri-scheme/results/index.html':
                        self.assertIn('noindex', delivered)
                        self.assertNotIn(route, inventory)
                        continue
                    self.assertIn(route, inventory)
                    self.assertIn('<style data-install-path=', delivered)
                    head, main = delivered.split('<main', 1)
                    self.assertRegex(head, r'<a [^>]*class="(?:global-nav__cta|header-cta)"')
                    self.assertEqual(main.split('</main>', 1)[0].count('/assets/img/qr-'), 1)

    def test_article_qr_preserves_one_matching_code_and_rejects_wrong_destinations(self):
        route = 'blog/google-keep-shutdown.html'
        code = install_path.guide_qr(ROOT, 'ja', 'memo-examples')
        src = re.search(r'<img src="([^"]+)"', code)[1]
        authored = f'<div class="cta-qr"><img src="{src}"></div>'

        def added(content):
            return install_path.article_qr(ROOT, 'ja', 'memo-examples', content, route)

        self.assertEqual(added('<p>Text</p>'), code)
        self.assertEqual(added(authored), '')
        for extra in (authored * 2, authored.replace('-ja.svg', '-en.svg'),
                      authored.replace('memo-examples', 'obsidian-guides'),
                      authored.replace('?v=', '?v=old'), code):
            with self.assertRaisesRegex(ValueError, 'unexpected article QR'):
                added(extra)

    def test_inline_examples_match_the_guide_and_language(self):
        expected = {prefix + file for file in install_path.EXAMPLES for prefix in ('', 'en/')}
        expected.update(
            prefix + file for file, item in install_path.ARTICLE_EXAMPLES.items()
            for i, prefix in enumerate(('', 'en/')) if item[i]
        )
        actual = set()
        for route in install_path.routes(ROOT):
            delivered = (ROOT / route).read_text()
            if 'data-install-link="example"' not in delivered:
                continue
            actual.add(route)
            with self.subTest(route=route):
                prefix = 'en/' if route.startswith('en/') else ''
                link = f'<a data-install-link="example" href="/{prefix}download/#vault-preview">'
                self.assertEqual(delivered.count(link), 1)
                main = delivered.split('<main', 1)[1].split('</main>', 1)[0]
                self.assertLess(main.index('</h1>'), main.index(link))
                article = install_path.ARTICLE_EXAMPLES.get(route.removeprefix('en/'))
                if article:
                    self.assertNotIn('qr-obsidian-guides-', main)
                    base = route.removeprefix('en/')
                    campaign = install_path.ARTICLE_QR.get(base)
                    if campaign:
                        qr = install_path.guide_qr(ROOT, 'en' if prefix else 'ja', campaign)
                        self.assertEqual(main.count('/assets/img/qr-'), 1)
                        original = normalize(delivered, route)
                        if route == 'blog/google-keep-shutdown.html':
                            # This article supplies the same campaign at the main store button.
                            src = re.search(r'<img src="([^"]+)"', qr)[1]
                            authored = f'<div class="cta-qr"><img src="{src}"'
                            self.assertEqual(main.count(authored), 1)
                            self.assertIn(authored, original)
                            self.assertNotIn(qr, main)
                        else:
                            self.assertEqual(main.count(qr), 1)
                        self.assertNotIn(qr, original)
                    else:
                        self.assertNotIn('qr-memo-examples-', main)
                        self.assertNotIn('qr-obsidian-examples-', main)
                    setup = base in install_path.SETUP_ARTICLES
                    self.assertEqual(delivered.count('data-install-link="next"'), int(setup))
                    anchor = article[1 if prefix else 0]
                    start = main.index(f' id="{anchor}"')
                    self.assertLess(start, main.index(link))
                    if route in install_path.PLAIN_CHAPTERS:
                        heading = install_path.PLAIN_CHAPTERS[route]
                        after = f' id="{heading}"'
                        self.assertLess(main.index(link), main.index(after, start))
                        with self.assertRaises(ValueError):
                            install_path.chapter_end(main.replace(after, ''), anchor, route)
                    else:
                        self.assertLess(main.index(link), main.index('</section>', start))
                    self.assertEqual('6758438948' in main, not setup)
                    with self.assertRaises(ValueError):
                        install_path.chapter_end(main.replace(f' id="{anchor}"', ''), anchor, route)
                    with self.assertRaises(ValueError):
                        install_path.chapter_end(main + main, anchor, route)
                else:
                    locale = 'en' if prefix else 'ja'
                    self.assertEqual(main.count('qr-obsidian-guides-'), 1)
                    self.assertIn(install_path.guide_qr(ROOT, locale), main)
                    self.assertNotIn('qr-obsidian-guides-', normalize(delivered, route))
                    self.assertEqual(delivered.count('data-install-link="next"'), 1)
                    self.assertLess(main.index(link), main.index('<h2'))
                self.assertNotIn('data-install-link="example"', normalize(delivered, route))
        self.assertEqual(actual, expected)
        route = 'obsidian/compare/memos/index.html'
        original = normalize((ROOT / route).read_text(), route)
        with self.assertRaisesRegex(ValueError, 'introduction'):
            install_path.apply(original.replace('lp-hero__sub', 'missing-intro'), route, ROOT)
        block = install_path.EXAMPLE.search((ROOT / route).read_text())[0]
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            install_path.normalize(block + block, route)

    def test_install_prompts_are_scoped_and_non_interactive_without_a_click(self):
        arabic = (ROOT / 'ar/voice-input/index.html').read_text()
        self.assertIn("font-family: 'Arabic Optional'", arabic)
        self.assertIn('font-display: optional', arabic)
        self.assertNotIn('Arabic Optional', normalize(arabic, 'ar/voice-input/index.html'))
        self.assertNotIn('Arabic Optional', (ROOT / 'voice-input/index.html').read_text())
        for route in ['contact.html', 'privacy.html', 'legal.html', 'terms.html']:
            self.assertNotIn('<aside data-install-path=', (ROOT / route).read_text())
        for route in ['memo-inbox/index.html', 'ja/memo-inbox/index.html', 'zh-Hant/memo-inbox/index.html']:
            delivered = (ROOT / route).read_text()
            self.assertNotIn('data-install-link="guide"', delivered)
            self.assertNotIn('app-store-tracking.js', delivered)
            self.assertIn('data-install-link="next"', delivered)
        self.assertEqual(install_path.apply('original', 'unlisted.html', ROOT), 'original')
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            install_path.normalize('<style data-install-path="nav"></style>\n' * 2, 'duplicate.html')

    def test_routes_round_trip_byte_exact(self):
        for route in search_profiles(ROOT):
            with self.subTest(route=route):
                delivered = (ROOT / route).read_text()
                canonical = normalize(delivered, route)
                self.assertNotIn(MARKER, canonical)
                self.assertEqual(apply(canonical, route), delivered)
                self.assertEqual(apply(delivered, route), delivered)
                self.assertNotEqual(canonical, delivered)
                self.assertEqual(delivered.count(critical_css.DEFER), 1)
                self.assertNotIn('data-critical-css-defer', canonical)
                # A source route may have multiple locale outputs, but it cannot
                # accidentally apply its delivery CSS to an unrelated route.
                self.assertEqual(apply(canonical, 'unlisted/index.html'), canonical)
                with self.assertRaisesRegex(ValueError, 'unexpected'):
                    apply(delivered, 'unlisted/index.html')

    def test_moved_modified_duplicate_or_missing_asset_tag_is_not_accepted(self):
        for route in search_profiles(ROOT):
            with self.subTest(route=route):
                delivered = (ROOT / route).read_text()
                _, original, rendered = next(variants(route))
                with self.assertRaisesRegex(ValueError, 'unexpected or modified|inactive'):
                    apply(delivered.replace(rendered, rendered.replace(MARKER, MARKER + "'")), route)
                with self.assertRaisesRegex(ValueError, 'duplicate'):
                    normalize(delivered.replace(rendered, rendered + original), route)
                for hidden in (f'<!-- {rendered} -->', f'<noscript>{rendered}</noscript>',
                               f'<template>{rendered}</template>', f'<script>{rendered}</script>'):
                    with self.assertRaisesRegex(ValueError, 'inactive'):
                        apply(delivered.replace(rendered, hidden), route)
                with self.assertRaisesRegex(ValueError, 'missing'):
                    apply(delivered.replace(rendered, ''), route)

    def test_upstream_or_derived_drift_fails_closed(self):
        for field in ('source_sha256', 'asset_sha256', 'selection_sha256'):
            with self.subTest(field=field):
                manifest = copy.deepcopy(search_profiles(ROOT))
                route, entries = next(iter(manifest.items()))
                delivered = (ROOT / route).read_text()
                canonical = normalize(delivered, route)
                entries[0][field] = '0' * 64
                with patch('search_css_profiles.search_profiles', return_value=manifest):
                    with self.assertRaisesRegex(ValueError, 'regenerate profile'):
                        apply(canonical, route)


if __name__ == '__main__':
    unittest.main()
