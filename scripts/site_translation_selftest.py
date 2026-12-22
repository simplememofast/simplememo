"""The self-test of build_site_translations.py (--selftest)."""
from localization_registry import ROOT
from site_translation_images import (
    LOSSLESS_WEBP, RESPONSIVE_WEBP, TEMPLATE_PICTURE, TEMPLATE_PNG, apply_template_webp, strip_template_webp,
)
from site_translation_runtime import HANDLER_ONLY_RUNTIME_USERS, runtime_can_defer, runtime_user_digest


def selftest():
    import unittest
    suite = unittest.defaultTestLoader.loadTestsFromNames([
        'site_translation_validation_test', 'site_translation_pipeline_test',
        'editorial_internal_links_test', 'editorial_titles_test', 'route_delivery_source_test'])
    class TemplatePictureTests(unittest.TestCase):
        def test_wrap_only_actual_png_image_on_registered_template_page(self):
            route = 'en/obsidian/templates/index.html'
            fallback = f'<img width="1180" src="{TEMPLATE_PNG}" alt="Original">'
            untouched = f'<img data-src="{TEMPLATE_PNG}" src="/another.png">'
            source = fallback + untouched
            wrapped = apply_template_webp(source, route)
            self.assertEqual(wrapped, TEMPLATE_PICTURE + fallback + '</picture>' + untouched)
            self.assertEqual(strip_template_webp(wrapped, route), source)
            self.assertEqual(apply_template_webp(wrapped, route), wrapped)
            self.assertEqual(apply_template_webp(untouched, 'blog/example.html'), untouched)

        def test_every_registered_webp_exists_and_is_named_by_its_digest(self):
            import hashlib
            for png, webp in LOSSLESS_WEBP.items():
                self.assertTrue((ROOT / png.lstrip('/')).is_file(), png)
                data = (ROOT / webp.lstrip('/')).read_bytes()
                self.assertTrue(webp.endswith('-' + hashlib.sha256(data).hexdigest()[:12] + '.webp'), webp)

        def test_two_registered_images_on_one_page_are_each_wrapped_once(self):
            (png_a, webp_a), (png_b, webp_b) = list(LOSSLESS_WEBP.items())[:2]
            source = f'<p><img src="{png_a}" alt=""></p><img loading="lazy" src="{png_b}"/>'
            wrapped = apply_template_webp(source, 'obsidian/example/index.html')
            self.assertEqual(wrapped.count('<picture>'), 2)
            self.assertEqual(strip_template_webp(wrapped, 'x.html'), source)
            self.assertEqual(apply_template_webp(wrapped, 'x.html'), wrapped)

        def test_responsive_screenshot_lists_both_sizes_and_unwraps_either_form(self):
            import hashlib
            for webp, (srcset, sizes) in RESPONSIVE_WEBP.items():
                png = next(p for p, w in LOSSLESS_WEBP.items() if w == webp)
                files = [part.split(' ')[0] for part in srcset.split(', ')]
                self.assertIn(webp, files)
                for file in files:
                    data = (ROOT / file.lstrip('/')).read_bytes()
                    self.assertTrue(file.endswith('-' + hashlib.sha256(data).hexdigest()[:12] + '.webp'), file)
                source = f'<img fetchpriority="high" src="{png}">'
                wrapped = apply_template_webp(source, 'obsidian/example/index.html')
                self.assertIn(f'srcset="{srcset}" sizes="{sizes}"', wrapped)
                self.assertEqual(strip_template_webp(wrapped, 'x.html'), source)
                self.assertEqual(apply_template_webp(wrapped, 'x.html'), wrapped)
                plain = f'<picture><source type="image/webp" srcset="{webp}">' + source + '</picture>'
                self.assertEqual(apply_template_webp(plain, 'x.html'), wrapped)
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(TemplatePictureTests))
    class RuntimeDeferTests(unittest.TestCase):
        def test_handler_only_users_allow_defer_in_any_locale(self):
            body = ("document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',async function(){"
                    "var e=document.querySelector('[data-code=\"'+b.getAttribute('data-copy')+'\"]');try{await navigator.clipboard.writeText(e.textContent);"
                    "b.textContent=globalThis.SimpleMemoI18n.text(\"X\");setTimeout(function(){b.textContent=globalThis.SimpleMemoI18n.text(\"Y\")},1600)}"
                    "catch(err){b.textContent=globalThis.SimpleMemoI18n.text(\"Z\")}})});")
            self.assertIn(runtime_user_digest(body), HANDLER_ONLY_RUNTIME_USERS)
            self.assertEqual(runtime_user_digest(body), runtime_user_digest(body.replace('"X"', '"other words"')))
            self.assertTrue(runtime_can_defer('<html><head></head><body><script>' + body + '</script></body></html>'))

        def test_unknown_inline_user_or_classic_external_keeps_runtime_synchronous(self):
            top = '<script>var T = globalThis.SimpleMemoI18n.text("a");</script>'
            self.assertFalse(runtime_can_defer('<html><body>' + top + '</body></html>'))
            js = '/js/x.123.js'
            for tag, ok in ((f'<script defer src="{js}"></script>', True),
                            (f'<script type="module" src="{js}"></script>', True),
                            (f'<script src="{js}"></script>', False),
                            (f'<script async src="{js}"></script>', False),
                            ('<script src="/js/unrelated.js"></script>', True)):
                self.assertEqual(runtime_can_defer('<html><body>' + tag + '</body></html>', [js]), ok, tag)
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(RuntimeDeferTests))
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1
