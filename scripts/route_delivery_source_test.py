import unittest
from route_delivery_source import normalize_source, GOOGLE_KEEP, TEMPLATER, ORIGINAL


class RouteDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.noto = '/assets/fonts/NotoSansJP-Regular-subset.woff2?v=0123456789'
        self.alternate = '/assets/top-speed/templates-shot-abcdef123456.webp'
        self.font = '<!-- route-delivery:default-font ' + self.noto + ' -->'
        self.hint = '\n<link rel="preload" as="image" href="' + self.alternate + '" fetchpriority="high" data-route-delivery="screenshot">'
        self.image = '<img src="' + self.alternate + '" alt="Keep this copy">'

    def test_google_source_is_unchanged(self):
        source = '<head>\n<link rel="stylesheet" href="/x.css">\n</head><p>Keep this copy</p>'
        self.assertEqual(normalize_source(source, GOOGLE_KEEP), source)

    def test_no_font_preload_is_restored(self):
        source = '<head>' + self.font + '</head><p>Keep this copy</p>'
        for file in (GOOGLE_KEEP, TEMPLATER):
            self.assertNotIn('rel="preload" href="' + self.noto, normalize_source(source, file))

    def test_templater_keeps_structure_without_local_delivery_hints(self):
        source = '<head>' + self.font + self.hint + '</head>' + self.image
        restored = normalize_source(source, TEMPLATER)
        self.assertIn('<img src="' + ORIGINAL + '" alt="Keep this copy">', restored)
        self.assertNotIn('data-route-delivery', restored)
        self.assertEqual(normalize_source(source, 'en/' + TEMPLATER), source)
