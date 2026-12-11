"""Exercise the real route inventory, including intentionally broken artifacts."""
import copy
import re
import unittest
from unittest.mock import patch

import critical_css
import install_path
import note_flight
from search_css_profiles import MARKER, ROOT, _manifest, apply, normalize, variants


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
                self.assertEqual(re.findall(store, delivered), re.findall(store, restored))
                self.assertTrue(re.search(store, delivered) or 'data-install-link=' in delivered)
                for target in re.findall(r'<a data-install-link="[^"]+"[^<>]*href="(/[^"]+)"', delivered):
                    self.assertTrue((ROOT / target[1:] / 'index.html').is_file())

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
        for route in _manifest(ROOT):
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
        for route in _manifest(ROOT):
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
                manifest = copy.deepcopy(_manifest(ROOT))
                route, entries = next(iter(manifest.items()))
                delivered = (ROOT / route).read_text()
                canonical = normalize(delivered, route)
                entries[0][field] = '0' * 64
                with patch('search_css_profiles._manifest', return_value=manifest):
                    with self.assertRaisesRegex(ValueError, 'regenerate profile'):
                        apply(canonical, route)


if __name__ == '__main__':
    unittest.main()
