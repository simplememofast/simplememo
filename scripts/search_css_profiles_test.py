"""Exercise the real route inventory, including intentionally broken artifacts."""
import copy
import unittest
from unittest.mock import patch

import critical_css
from search_css_profiles import MARKER, ROOT, _manifest, apply, normalize, variants


class SearchCssProfilesTest(unittest.TestCase):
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
