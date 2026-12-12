import unittest
from pathlib import Path

import reader_paths as reader
from sync_page_design import transform


ROOT = Path(__file__).resolve().parent.parent


def document(content):
    return f'<html lang="en"><head></head><body><header data-site-header></header>{content}</body></html>'


class ReaderPathsTest(unittest.TestCase):
    def test_translated_topics_and_skip_links_round_trip(self):
        source = document('<main><div class="lang-body"><h2 class="faq-category__title" id="first">'
                          'Test &amp; <span>details</span></h2></div></main>')
        routes = [(route, locale) for route, locale in reader.locales().items()
                  if route.split('/')[-1] == 'faq.html']
        self.assertEqual({locale for route, locale in routes}, set(reader.FAQ))
        for route, locale in routes:
            with self.subTest(route=route):
                output = reader.apply(source, route, ROOT)
                self.assertIn(f'href="#reader-main">{reader.SKIP[locale]}</a>', output)
                self.assertIn(f'>{reader.FAQ[locale][0]}</label>', output)
                self.assertIn('<a href="#first">Test &amp; details</a>', output)
                self.assertIn('href="/' + route.removesuffix('faq.html') + 'contact"', output)
                self.assertEqual(reader.normalize(output, route), source)

    def test_no_second_skip_link_or_inactive_navigation(self):
        source = document('<a href="#main">Skip</a><main id="main"><template><nav class="sd-hero-index">'
                          '</nav></template><script>const index = "sd-hero-index";</script></main>')
        self.assertEqual(reader.apply(source, '404.html', ROOT), source)
        self.assertEqual(reader.apply(source, 'admin/index.html', ROOT), source)

    def test_no_script_navigation_styles_are_conditional(self):
        source = document('<nav id="navLinks"></nav><main>Content</main>')
        output = reader.apply(source, '404.html', ROOT)
        self.assertIn('<noscript><link rel="stylesheet" href="/assets/css/navigation-static.css?v=', output)
        self.assertEqual(reader.normalize(output, '404.html'), source)

    def test_preserve_existing_main_and_utility_structure(self):
        for route, content in [('en/404.html', '<main id="main-content">Not found</main>'),
                               ('verify.html', '<main><h1 id="verify-title">Verify</h1></main>'),
                               ('compose.html', '<main><h1>Compose</h1></main>')]:
            source = document(content)
            output = reader.apply(source, route, ROOT)
            self.assertIn('tabindex="-1"', output)
            self.assertEqual(reader.normalize(output, route), source)

    def test_home_only_links_present_live_sections(self):
        source = document('<main><section class="hero"></section><section class="panel pricing" id="cost"></section>'
                          '<template><section class="how-to-use"></section></template></main>')
        output = reader.apply(source, 'en/index.html', ROOT)
        self.assertIn('href="#cost">Pricing</a>', output)
        self.assertNotIn('href="#reader-how"', output)
        self.assertNotIn('href="#reader-faq"', output)
        self.assertEqual(reader.normalize(output, 'en/index.html'), source)

    def test_without_price_section_link_to_localized_plans(self):
        source = document('<main><section class="hero"></section><section class="faq"></section></main>')
        for locale in ('ar', 'pt-BR', 'id', 'tr'):
            route = locale + '/index.html'
            output = reader.apply(source, route, ROOT)
            self.assertIn(f'href="/{locale}/faq#pricing-ja"', output)
            self.assertIn('id="pricing-ja"', (ROOT / locale / 'faq.html').read_text())
            self.assertEqual(reader.normalize(output, route), source)

    def test_reject_partial_or_duplicate_blocks_and_duplicate_ids(self):
        for broken in ('<!-- reader:head -->', '<!-- /reader:faq -->', 'data-reader-target="broken"',
                       reader.block('home', '<nav></nav>') * 2):
            with self.assertRaises(ValueError):
                reader.normalize(broken, '404.html')
        with self.assertRaisesRegex(ValueError, 'duplicate target'):
            reader.apply(document('<main><h1 id="reader-main">Title</h1></main>'), '404.html', ROOT)

    def test_table_names_use_current_section_and_respect_authored_names(self):
        source = document('<main><section><h2 id="plans">Plans</h2><table><tr><th>Free</th></tr></table>'
                          '<table><tr><th>Paid</th></tr></table><table aria-label="Title"></table>'
                          '<table><caption>Cost</caption></table></section><section><table></table></section>'
                          '<details><summary>Help</summary><table></table></details></main>')
        output = transform(source, 'example.html')
        self.assertIn('aria-labelledby="plans"', output)
        self.assertIn('aria-labelledby="plans table-column-02"', output)
        self.assertIn('<th id="table-column-02">Paid', output)
        self.assertIn('aria-labelledby="table-title-06"', output)
        self.assertIn('<table aria-label="Title">', output)
        self.assertIn('<table><caption>Cost', output)
        self.assertEqual(output.count('<table aria-labelledby='), 3)
        self.assertEqual(transform(output, 'example.html'), output)
