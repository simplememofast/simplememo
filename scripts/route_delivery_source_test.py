import unittest
from route_delivery_source import normalize_source, GOOGLE_KEEP, TEMPLATER, ORIGINAL


class RouteDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.noto = '/assets/fonts/NotoSansJP-Regular-subset.woff2?v=0123456789'
        self.alternate = '/assets/top-speed/templates-shot-abcdef123456.webp'
        self.font = '<!-- route-delivery:default-font ' + self.noto + ' -->'
        self.hint = '\n<link rel="preload" as="image" href="' + self.alternate + '" fetchpriority="high" data-route-delivery="screenshot">'
        self.image = '<img src="' + self.alternate + '" alt="Keep this copy">'

    def test_google_restores_only_known_font_hint(self):
        source = '<head>\n' + self.font + '\n</head><p>Keep this copy</p>'
        restored = '<head>\n<link rel="preload" href="' + self.noto + '" as="font" type="font/woff2" crossorigin>\n</head><p>Keep this copy</p>'
        self.assertEqual(normalize_source(source, GOOGLE_KEEP), restored)
        self.assertEqual(normalize_source(restored, GOOGLE_KEEP), restored)

    def test_templater_keeps_structure_without_local_delivery_hints(self):
        source = '<head>' + self.font + self.hint + '</head>' + self.image
        restored = normalize_source(source, TEMPLATER)
        self.assertIn('<img src="' + ORIGINAL + '" alt="Keep this copy">', restored)
        self.assertNotIn('data-route-delivery', restored)
        self.assertIn(self.noto, restored)
        self.assertEqual(normalize_source(source, 'en/' + TEMPLATER), source)
