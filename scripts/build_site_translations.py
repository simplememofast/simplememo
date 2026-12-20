#!/usr/bin/env python3
"""Build complete static translations without changing existing editorial pages.

Catalogs are keyed by source language and protected-text digest. Missing, stale,
unbalanced or untranslated entries fail before any HTML is written. Extraction
is deterministic and does not contact a translation service.
"""
import argparse
import hashlib
import html
import json
import re
import sys
import subprocess
from search_css_profiles import apply as apply_search_css, normalize as normalize_search_css
from pathlib import Path
from functools import lru_cache
from urllib.parse import parse_qs, urljoin, urlsplit, urlunsplit
from localization_registry import ROOT, groups, page_url, localized_fragment, indexed
from site_translation_units import collect, collect_extra, prepare_source, source_language, examples_for, Parser, all_nodes
from site_translation_validation import render
from editorial_titles import translation_source, localized_title
from json_script import json_for_script
from route_delivery_source import normalize_source as normalize_route_delivery
from site_translation_dynamic import bindings, locale_assets, inline_code, initial_demo_note
from site_translation_literals import literal_filenames
from site_translation_dates import source_dates, localize_dates, leftover_dates
from editorial_internal_links import (
    apply as apply_editorial_links, strip as strip_editorial_links, load_manifest,
)

SITE = 'https://simplememofast.com'
CATALOGS = ROOT / 'data/i18n/translations'
CONSTANTS = json.loads((ROOT / 'data/site-constants.json').read_text())
OG_LOCALES = {'ja': 'ja_JP', 'en': 'en_US', 'zh-Hans': 'zh_CN',
              'zh-Hant': 'zh_TW', 'ko': 'ko_KR', 'es': 'es_ES',
              'pt-BR': 'pt_BR', 'id': 'id_ID', 'ar': 'ar_SA', 'tr': 'tr_TR'}


@lru_cache(maxsize=256)
def source_units(file, locale):
    # Page-specific editorial links are not translation units. Restore only
    # their audited wrappers before extraction so catalogs and other locales
    # retain their original prose/markup; each output receives its own plan.
    source = normalize_search_css((ROOT / file).read_text(), file)
    source = translation_source(strip_template_webp(source, file), file)
    source = strip_editorial_links(normalize_route_delivery(source, file), file)
    examples = examples_for(file) + literal_filenames(source, file, ROOT)
    prepared = prepare_source(source, locale, file)
    return prepared, collect(prepared, examples) + collect_extra(prepared, examples)


def units_for(group):
    return source_units(group['source'], group['sourceLocale'])


def extract():
    entries = {}
    for group in groups():
        _, units = units_for(group)
        for unit in units:
            if unit.get('direct'):
                continue
            language = source_language(unit, group['sourceLocale'])
            key = language + ':' + unit['id']
            entry = entries.setdefault(key, {'id': key, 'source': language,
                                             'text': unit['text'], 'files': []})
            if group['source'] not in entry['files']:
                entry['files'].append(group['source'])
    for binding in bindings():
        for unit in collect(binding['text']):
            if unit.get('direct'):
                continue
            language = source_language(unit, binding['source'])
            key = language + ':' + unit['id']
            entry = entries.setdefault(key, {'id': key, 'source': language,
                                             'text': unit['text'], 'files': []})
            if binding['file'] not in entry['files']:
                entry['files'].append(binding['file'])
            entry['dynamic'] = True
    return list(entries.values())


def document_routes():
    routes = {}
    for group in groups():
        for file in group['pages'].values():
            routes[page_url(file)] = group
            routes[page_url(file).rstrip('/') or '/'] = group
            routes['/' + file] = group
    return routes


def map_reference(value, source, locale, routes, document=False, decode=True):
    # Attribute values are entity-encoded and their callers escape the result
    # again. Raw text (a <style> element) is not decoded by browsers, so a
    # caller that writes the result back as raw text passes decode=False.
    if decode:
        value = html.unescape(value)
    if not value or value.startswith(('#', 'data:', 'mailto:', 'tel:', 'obsidian:', 'javascript:')):
        return value
    url = urlsplit(urljoin(SITE + '/' + source, value))
    # A translated install button uses the same storefront as a native
    # page in that language. Keep campaign and CPP parameters verbatim.
    # Cited listings, other apps and explicit regional choices stay put.
    swap = {'ja': ('us', 'jp'), 'en': ('jp', 'us')}.get(locale)
    if (document and swap and url.scheme == 'https' and url.netloc == 'apps.apple.com'
            and url.path == f"/{swap[0]}/app/id{CONSTANTS['appStoreId']}" and 'ct' in parse_qs(url.query)):
        return urlunsplit(url._replace(path=f"/{swap[1]}/app/id{CONSTANTS['appStoreId']}"))
    if (source == 'legal.html' and document and url.netloc == 'support.apple.com'
            and url.path in ('/ja-jp/118428', '/ja-jp/118212', '/ja-jp/118223')):
        support_locale = OG_LOCALES[locale].replace('_', '-').lower()
        return urlunsplit(url._replace(path=url.path.replace('/ja-jp/', '/' + support_locale + '/')))
    if url.netloc != 'simplememofast.com':
        return value
    path = url.path
    fragment = url.fragment
    if document and path in routes:
        group = routes[path]
        path = page_url(group['pages'][locale])
        fragment = localized_fragment(group, fragment, locale)
    return urlunsplit(('', '', path, url.query, fragment))


def map_srcset(value, source, locale, routes):
    if 'data:' in value:
        return value
    candidates = []
    for candidate in value.split(','):
        fields = candidate.strip().split()
        if fields:
            fields[0] = map_reference(fields[0], source, locale, routes)
        candidates.append(' '.join(fields))
    return ', '.join(candidates)


def map_css_urls(value, source, locale, routes, decode=True):
    def replace(match):
        mapped = map_reference(match[2], source, locale, routes, decode=decode)
        if not decode and mapped != match[2] and '<' in mapped:
            # Raw text is written back unescaped (see map_style_element).
            raise ValueError(source + ' → ' + locale + ': <style> url() would write a raw "<" '
                             'that could close the element: ' + repr(mapped))
        return 'url(' + match[1] + mapped + match[1] + ')'
    return re.sub(r'url\(\s*(["\']?)(.*?)\1\s*\)', replace, value)


def map_style_element(css, source, locale, routes):
    """Map url() locations inside a <style> element, which is raw text.

    Browsers do not decode character references there, so values are mapped
    as written: `&lt;` stays the text `&lt;` instead of becoming `<`. URL
    resolution can still assemble an end tag from inert text (`</x/../style>`
    resolves to `/</style>`). Which end tag matters depends on the container,
    not on this parser: inside <noscript> a scripting browser ends the raw
    text at `</noscript`, and inside <svg> or <math> the <style> is not raw
    text at all, so any tag (`</x/../p>` becomes `/</p>`) leaves foreign
    content. A real URL never holds a raw `<`, so a url() value that mapping
    changed and that now contains one stops the build, whatever the
    container; unchanged values are byte-identical to the source page.
    """
    return map_css_urls(css, source, locale, routes, decode=False)


ROBOTS_META = re.compile(r'<meta\b(?=[^>]*\bname\s*=\s*["\']robots["\'])[^>]*>', re.I)


def noindex_head(source):
    """Keep a registry `noindex` locale out of search; links stay followable."""
    tag = '<meta name="robots" content="noindex, follow">'
    if ROBOTS_META.search(source):
        return ROBOTS_META.sub(tag, source, count=1)
    head = re.search(r'<head\b[^>]*>', source, re.I)
    return source[:head.end()] + '\n  ' + tag + source[head.end():]


def coverage_errors(root, page_groups, files):
    expected = {file for group in page_groups for file in group['pages'].values()}
    excluded = {'admin', 'docs', 'fixtures', 'scripts', 'tools', 'growth', 'assets', 'screenshots', 'node_modules'}
    public = {file for file in files if not any(part.startswith('.') or part in excluded for part in Path(file).parts)}
    errors = ['Public page is absent from the translation registry: ' + file for file in sorted(public - expected)]
    for group in page_groups:
        for file in group['existing'].values():
            if not (root / file).is_file():
                errors.append('Existing editorial page is missing: ' + file)
    return errors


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


# The message runtime only defines globalThis.SimpleMemoI18n, but as the first
# classic script in <head> it held back the first paint of every translated
# page until its 8-9 KB arrived (mobile lab: FCP about 600 ms -> about 310 ms
# with defer on ko/obsidian/use-cases, ko/obsidian/travel-planning and
# zh-Hant/obsidian/templates). Deferring is only safe when nothing reads the
# runtime before DOMContentLoaded. These digests are the reviewed inline
# scripts that use it only inside event handlers (copy buttons, a click
# delegate); string literals are blanked so every locale shares one digest.
# Any other inline user, such as top-level text tables on tiktok, roadmap,
# ai-tags and the benchmark article, or an edited script, keeps the runtime
# synchronous.
HANDLER_ONLY_RUNTIME_USERS = frozenset({
    'c2ded02582703349',  # obsidian/use-cases copy buttons
    '4b72ba3fe90f88aa',  # obsidian/markdown-guide click delegate
    'baef289fc2019fd4',  # obsidian/templates copy-template
    'c46698b68758bb69',  # obsidian/compare/anytype copy buttons
    '811f7cd1d1ae03f9',  # obsidian/import copy buttons
    'c9cf3163069a4815',  # obsidian/daily-note-plugins copy buttons
    '8c77048f50ddc884',  # templates copy buttons
})
_SCRIPT_LITERAL = re.compile(r'"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'|`[^`]*`')


def runtime_user_digest(body):
    return hashlib.sha256(_SCRIPT_LITERAL.sub('""', body.strip()).encode()).hexdigest()[:16]


def runtime_can_defer(source, localized_scripts=()):
    localized = set(localized_scripts)
    for node in all_nodes(Parser(source).root):
        if node.tag != 'script':
            continue
        src = node.attrs.get('src')
        if src is not None:
            # A localized external script that runs before DOMContentLoaded
            # without waiting for deferred scripts could miss the runtime.
            if src in localized and 'async' not in node.attrs and (
                    'defer' in node.attrs or (node.attrs.get('type') or '') == 'module'):
                continue
            if src in localized:
                return False
            continue
        body = source[node.inner:node.end]
        if 'SimpleMemoI18n' in body and runtime_user_digest(body) not in HANDLER_ONLY_RUNTIME_USERS:
            return False
    return True


def translate_document(group, locale, catalog, routes, script_paths=None, dynamic_rows=None):
    source, units = units_for(group)
    original = source
    changes, payloads, errors = [], {}, []
    for unit in units:
        language = source_language(unit, group['sourceLocale'])
        key = language + ':' + unit['id']
        entry = {'source': unit['text'], 'text': unit['text']} if unit.get('direct') or language == locale else catalog.get(key)
        if not entry:
            errors.append(key + ': missing'); continue
        if entry['source'] != unit['text']:
            errors.append(key + ': stale source'); continue
        # render validates before restoring markup. Do not validate the same
        # source/target pair a second time here; retain per-entry diagnostics.
        try:
            translated = render(unit, entry['text'], attribute=unit.get('kind') == 'attribute', locale=locale)
        except ValueError as problem:
            errors.append(key + ': ' + str(problem)); continue
        if group['sourceLocale'] == 'ja' and language == 'ja':
            translated = localize_dates(translated, source_dates(unit), locale)
        if unit.get('kind') == 'json':
            start, end = unit['script']
            if (start, end) not in payloads:
                payloads[start, end] = json.loads(source[start:end])
            payload = payloads[start, end]
            item = payload
            for key_part in unit['path'][:-1]:
                item = item[key_part]
            item[unit['path'][-1]] = html.unescape(translated)
        else:
            changes.append((*unit['range'], translated))
    if errors:
        raise ValueError(group['source'] + ' → ' + locale + ': ' + '; '.join(errors[:8]) +
                         (f' ({len(errors)} unresolved entries)' if len(errors) > 8 else ''))
    # URL-only schemas still need the target language and page URLs, even
    # when they contain no prose for the translation catalog.
    for node in all_nodes(Parser(source).root):
        if node.tag == 'script' and node.attrs.get('type') == 'application/ld+json':
            if (node.inner, node.end) not in payloads:
                payloads[node.inner, node.end] = json.loads(source[node.inner:node.end])
    source_canonical = SITE + page_url(group['source'])
    target_canonical = SITE + page_url(group['pages'][locale])
    def localized_schema(value, preserve_identity=False):
        if isinstance(value, list):
            return [localized_schema(x, preserve_identity) for x in value]
        if isinstance(value, dict):
            identity = preserve_identity or value.get('@type') in ('SoftwareApplication', 'Organization', 'Person')
            return {k: locale if k == 'inLanguage' else localized_schema(v, identity) for k, v in value.items()}
        if isinstance(value, str):
            if not preserve_identity and value.startswith(SITE + '/'):
                parsed = urlsplit(value)
                if parsed.fragment in ('app', 'organization', 'person'):
                    return value
                if parsed.path in routes:
                    return SITE + map_reference(value, group['source'], locale, routes, document=True)
        return value
    for (start, end), payload in payloads.items():
        if (group['pages'][locale] == 'zh-Hant/download/index.html' and isinstance(payload, dict)
                and payload.get('@type') == 'SoftwareApplication'):
            from zh_hant_storefronts import localize_app
            localize_app(payload)
        changes.append((start, end, json_for_script(localized_schema(payload), ensure_ascii=False, indent=2)))
    # Inline attributes remain in preserved start tags. Merge their translated
    # values into the outer block replacement rather than losing either edit.
    collapsed = []
    for start, end, value in sorted(changes, key=lambda x: (x[0], -x[1])):
        if collapsed and start >= collapsed[-1][0] and end <= collapsed[-1][1]:
            outer_start, outer_end, outer = collapsed[-1]
            old = source[start:end]
            if old not in outer:
                raise ValueError('Overlapping translation cannot be restored: ' + group['source'])
            collapsed[-1] = (outer_start, outer_end, outer.replace(old, value, 1))
        else:
            collapsed.append((start, end, value))
    for start, end, value in reversed(collapsed):
        source = source[:start] + value + source[end:]
    from site_translation_faq import synchronize as synchronize_faq
    source = synchronize_faq(original, source, target_canonical, locale)
    from site_translation_examples import add_notice
    source = add_notice(source, group['source'], locale)
    def reference(match):
        key, quote, value = match.groups()
        if key in ('srcset', 'imagesrcset'):
            mapped = map_srcset(html.unescape(value), group['source'], locale, routes)
        elif key == 'style':
            mapped = map_css_urls(html.unescape(value), group['source'], locale, routes)
        else:
            mapped = map_reference(value, group['source'], locale, routes, document=key == 'href')
        if key == 'src' and locale != 'ja' and '/assets/img/app-store-badge-ja.' in mapped:
            mapped = mapped.replace('/assets/img/app-store-badge-ja.', '/assets/img/app-store-badge-en.')
        elif key == 'src' and locale == 'ja' and mapped in ('/assets/img/app-store-badge-en.svg', '/assets/img/app-store-badge-en.png'):
            mapped = mapped.replace('app-store-badge-en.', 'app-store-badge-ja.')
        if key == 'src' and script_paths and urlsplit(mapped).path.endswith('.js') and urlsplit(mapped).path in script_paths:
            mapped = script_paths[urlsplit(mapped).path]
        return key + '=' + quote + html.escape(mapped, quote=True) + quote
    own_url = page_url(group['pages'][locale])
    def keep_link(node, raw):
        # A link that names its own language ("English report", lang="en")
        # is a deliberate cross-language link: localizing it would make the
        # label false, and on the target language's own page a self-link.
        if node.tag != 'a':
            return False
        declared = re.search(r'\b(?:hreflang|lang)\s*=\s*["\']([^"\']+)', raw)
        if declared and declared[1] != group['sourceLocale']:
            return True
        href = re.search(r'\bhref\s*=\s*["\']([^"\']+)', raw)
        if not href:
            return False
        original = urlsplit(urljoin(SITE + '/' + group['source'], html.unescape(href[1])))
        target = routes.get(original.path) if original.netloc == 'simplememofast.com' else None
        if not target:
            return False
        same_language = page_url(target['pages'][group['sourceLocale']]) in (original.path, original.path + '/')
        return not same_language and page_url(target['pages'][locale]) == own_url
    meta_values = {
        'og:url': target_canonical,
        'twitter:url': target_canonical,
        'og:locale': OG_LOCALES[locale],
        'og:site_name': CONSTANTS['appNameJa' if locale == 'ja' else 'appNameEn'],
    }
    references = []
    for node in all_nodes(Parser(source).root):
        if node.tag.startswith('#'):
            continue
        raw = source[node.start:node.inner]
        if keep_link(node, raw):
            continue
        updated = re.sub(r'\b(href|src|srcset|imagesrcset|action|poster|style)=("|\')(.*?)\2', reference, raw, flags=re.S)
        if node.tag == 'meta':
            property_name = (node.attrs.get('property') or node.attrs.get('name') or '').lower()
            value = meta_values.get(property_name)
            if value is not None:
                updated = re.sub(r'(\bcontent\s*=\s*)(["\'])(.*?)\2',
                                 lambda m: m[1] + m[2] + html.escape(value, quote=True) + m[2],
                                 updated, flags=re.S | re.I)
        if updated != raw:
            references.append((node.start, node.inner, updated))
    for start, end, value in reversed(references):
        source = source[:start] + value + source[end:]
    css_changes = []
    for node in all_nodes(Parser(source).root):
        if node.tag == 'style':
            css = source[node.inner:node.end]
            mapped = map_style_element(css, group['source'], locale, routes)
            if mapped != css:
                css_changes.append((node.inner, node.end, mapped))
    for start, end, value in reversed(css_changes):
        source = source[:start] + value + source[end:]
    source = inline_code(source, group['source'], dynamic_rows or [])
    source = initial_demo_note(source, group['source'], locale, catalog, dynamic_rows or [])
    from site_translation_diagrams import localize_references
    source = localize_references(source, locale)
    uses_runtime = 'globalThis.SimpleMemoI18n.' in source or any(
        'src="' + new + '"' in source or "src='" + new + "'" in source
        for old, new in (script_paths or {}).items() if old.endswith('.js'))
    def html_direction(match):
        tag = re.sub(r'\sdir\s*=\s*(["\']).*?\1', '', match[0], flags=re.I)
        return tag[:-1] + ' dir="' + ('rtl' if locale == 'ar' else 'ltr') + '">'
    source = re.sub(r'<html\b[^>]*>', html_direction, source, count=1)
    # The existing head generator owns canonical and alternate tags. Calling
    # its pure transform keeps subsequent generator runs idempotent.
    from normalize_i18n_head import set_html_lang, build_block, replace_i18n_lines
    listed = indexed(group, group['pages'])
    if locale in listed:
        alternates = [(language, SITE + page_url(file)) for language, file in listed.items()]
        block = build_block(locale, target_canonical, alternates,
                            SITE + page_url(listed.get('ja') or next(iter(listed.values()), group['source'])))
    else:
        block = build_block(locale, target_canonical, [], None)
    source = replace_i18n_lines(set_html_lang(source, locale), block)
    if locale in group.get('noindex', ()):  # Otherwise keep the source's robots directives.
        source = noindex_head(source)
    if locale == 'en':
        from inject_locale_seed import transform as seed_english
        source, _ = seed_english(source)
    from sync_shared_chrome import transform as chrome, editorial_language_menu
    from site_locales import language_menu
    from sync_page_design import transform as design
    file = group['pages'][locale]
    source = design(chrome(source, file), file)
    nodes = list(all_nodes(Parser(source).root))
    menu = next(node for node in nodes
                if 'site-languages' in (node.attrs.get('class') or '').split())
    editorial = any(node.tag == 'body' and 'sm-editorial' in
                    (node.attrs.get('class') or '').split() for node in nodes)
    render_menu = editorial_language_menu if editorial else language_menu
    source = source[:menu.start] + render_menu(file, locale,
              {language: page_url(path) for language, path in group['pages'].items()}) + source[menu.stop:]
    # After link localization, so the note keeps pointing at the original.
    from site_translation_notice import add_machine_translation_note
    source = add_machine_translation_note(source, group, locale)
    if uses_runtime:
        runtime = script_paths['runtime']
        head = next(node for node in all_nodes(Parser(source).root) if node.tag == 'head')
        defer = ' defer' if runtime_can_defer(source, (script_paths or {}).values()) else ''
        source = source[:head.inner] + '\n<script' + defer + ' src="' + runtime + '"></script>' + source[head.inner:]
    copyright_line = CONSTANTS.get('copyrightLines', {}).get(locale,
        CONSTANTS['copyrightLine'] if locale == 'ja' else CONSTANTS['copyrightLineEn'])
    source = re.sub(r'((?:©|&copy;)\s?2026[^<\n]{0,200})(?=</p>|\n|</div>)',
                    lambda match: html.escape(copyright_line, quote=False), source)
    if file == 'zh-Hant/download/index.html':
        from zh_hant_storefronts import localize_download
        source = localize_download(source)
    return localized_title(source, file)



def compact_reviewed_inline_css(source, file):
    """Keep the verified CSS-only optimization for this generated page."""
    if file != 'zh/obsidian/shortcuts-not-working/index.html':
        return source
    expected_source = 'a036d6ca30fd04f9bdbf7ce2f98495d37253a0cbeefcc480707de2b4d94bdffd'
    expected_compact = '396fc641e4c508a2443501c9a77ba49f5c00861076d98a7c93f28eed4bdb68a3'
    blocks = [
        node for node in all_nodes(Parser(source).root)
        if node.tag == 'style'
        and hashlib.sha256(source[node.inner:node.end].encode()).hexdigest() == expected_source
    ]
    if len(blocks) != 1:
        raise ValueError(f'{file}: source CSS changed; review the compact stylesheet')
    compact = (ROOT / 'scripts/perf/shortcuts-zh-inline-396fc641e4c5.css').read_text()
    if hashlib.sha256(compact.encode()).hexdigest() != expected_compact or '</style' in compact.lower():
        raise ValueError(f'{file}: compact stylesheet does not match the reviewed content')
    node = blocks[0]
    return source[:node.inner] + compact + source[node.end:]


TEMPLATE_PNG = '/assets/img/obsidian-templates/01-daily-note-reopened.png'
TEMPLATE_WEBP = '/assets/img/obsidian-templates/01-daily-note-reopened-a9957c3feefc.webp'
TEMPLATE_PICTURE = f'<picture><source type="image/webp" srcset="{TEMPLATE_WEBP}">'
# Screenshots served as a lossless WebP (decoded pixels identical to the PNG,
# which stays as the fallback <img>). Each name carries the WebP's own digest.
LOSSLESS_WEBP = {
    TEMPLATE_PNG: TEMPLATE_WEBP,
    '/assets/img/app-icon-256.png': '/assets/img/app-icon-256-32e584a7ec2b.webp',
    '/assets/img/obsidian-backup/restored-original-content.png': '/assets/img/obsidian-backup/restored-original-content-b967a8df33f6.webp',
    '/assets/img/obsidian-canvas/connected-labeled.png': '/assets/img/obsidian-canvas/connected-labeled-b106e72ab00b.webp',
    '/assets/img/obsidian-compare-anytype/obsidian-index.png': '/assets/img/obsidian-compare-anytype/obsidian-index-ca311efae58f.webp',
    '/assets/img/obsidian-daily-note-plugins/daily.png': '/assets/img/obsidian-daily-note-plugins/daily-0ba81318e111.webp',
    '/assets/img/obsidian-graph-view/global-after.png': '/assets/img/obsidian-graph-view/global-after-c6b414c86457.webp',
    '/assets/img/obsidian-import/notion-reopen.png': '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp',
    '/assets/img/obsidian-markdown-catalogue/old-basic-format-code.png': '/assets/img/obsidian-markdown-catalogue/old-basic-format-code-9e35587f40bd.webp',
    '/assets/img/obsidian-properties/properties-number.png': '/assets/img/obsidian-properties/properties-number-68663ba7d3d0.webp',
    '/assets/img/obsidian-publish/quartz-home-desktop.png': '/assets/img/obsidian-publish/quartz-home-desktop-fa85337caae9.webp',
    '/assets/img/obsidian-quickadd/inbox-result.png': '/assets/img/obsidian-quickadd/inbox-result-de24dc5c2476.webp',
    '/assets/img/obsidian-templater/insert-template.png': '/assets/img/obsidian-templater/insert-template-b6e67a348053.webp',
    '/assets/img/obsidian-zettelkasten/graph-linked.png': '/assets/img/obsidian-zettelkasten/graph-linked-ea5627cc6932.webp',
    # Lossy quality 92 from the PNG (48.8 -> 20.6 KB; PSNR 52 dB at the phone's
    # displayed size): this screenshot is the page's LCP on phones.
    '/assets/img/obsidian/memos-home.png': '/assets/img/obsidian/memos-home-q-ca7f9c8ae999.webp',
    '/assets/img/obsidian/slow-startup/trial-01-actual-gui.png': '/assets/img/obsidian/slow-startup/trial-01-actual-gui-d87aed5f48a2.webp',
}


# Wide screenshots that phones show at about a third of their width also get a
# half-size WebP (a 2x2 box reduction of the PNG, encoded lossy at quality 92:
# 67 -> 30 KB; at the phone's displayed size it differs from the lossless copy by
# PSNR 51 dB, max 12/255, no visible change). With srcset and sizes the
# browser takes the half-size copy only where it still covers the displayed width at
# the screen's density, so the image looks the same and a phone downloads half the
# bytes. sizes is the hero's measured width: 100vw - 62px up to 767px, at most 501px.
RESPONSIVE_WEBP = {
    '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp': (
        '/assets/img/obsidian-import/notion-reopen-860q-160bc996660e.webp 860w, '
        '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp 1720w',
        '(max-width: 767px) calc(100vw - 62px), 501px',
    ),
}


def _picture(webp):
    if webp in RESPONSIVE_WEBP:
        srcset, sizes = RESPONSIVE_WEBP[webp]
        return f'<picture><source type="image/webp" srcset="{srcset}" sizes="{sizes}">'
    return f'<picture><source type="image/webp" srcset="{webp}">'


def _any_picture(webp):
    return '(?:' + re.escape(_picture(webp)) + '|' + re.escape(f'<picture><source type="image/webp" srcset="{webp}">') + ')'


def _img(png):
    return re.compile(r'<img\b[^>]*\ssrc="' + re.escape(png) + r'"[^>]*>')


def uses_lossless_webp(source):
    return any(f'src="{png}"' in source for png in LOSSLESS_WEBP)


def strip_template_webp(source, file):
    if not uses_lossless_webp(source):
        return source
    for png, webp in LOSSLESS_WEBP.items():
        source = re.sub(_any_picture(webp) + '(' + _img(png).pattern + r')</picture>', r'\1', source)
    return source


def apply_template_webp(source, file):
    if not uses_lossless_webp(source):
        return source
    source = strip_template_webp(source, file)
    for png, webp in LOSSLESS_WEBP.items():
        source = _img(png).sub(lambda match: _picture(webp) + match.group() + '</picture>', source)
    return source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--extract', type=Path)
    mode.add_argument('--write', action='store_true')
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--selftest', action='store_true')
    args = parser.parse_args()
    if args.selftest:
        return selftest()
    if args.extract:
        args.extract.write_text(json.dumps(extract(), ensure_ascii=False, indent=2) + '\n')
        return 0
    files = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '*.html'], cwd=ROOT, text=True).splitlines()
    errors = coverage_errors(ROOT, groups(), files)
    if errors:
        print('\n'.join(errors), file=sys.stderr)
        return 1
    catalogs, output, errors, dynamic_assets = {}, {}, [], {}
    routes = document_routes()
    for group in groups():
        for locale, file in group['pages'].items():
            if locale in group['existing']:
                continue
            if locale not in catalogs:
                path = CATALOGS / (locale + '.json')
                catalogs[locale] = json.loads(path.read_text()) if path.exists() else {}
                try:
                    assets, paths, rows = locale_assets(locale, catalogs[locale])
                    output.update(assets)
                    dynamic_assets[locale] = (paths, rows)
                except ValueError as error:
                    errors.append(str(error))
                    dynamic_assets[locale] = ({}, [])
            try:
                output[file] = translate_document(group, locale, catalogs[locale], routes, *dynamic_assets[locale])
            except ValueError as error:
                errors.append(str(error))
    if errors:
        print('\n'.join(errors[:20]), file=sys.stderr)
        print(f'{len(errors)} incomplete translations; no HTML written.', file=sys.stderr)
        return 1
    # A date the engine rendered word for word ("2026 año 3 mes") must be
    # corrected in data/i18n/overrides before the page is published again.
    leftovers = [(file, literal) for group in groups() for locale, file in group['pages'].items()
                 if locale not in group['existing'] and file in output
                 for literal in leftover_dates(output[file], locale)]
    if leftovers:
        print('\n'.join(f'{file}: word-for-word date {literal!r}' for file, literal in leftovers[:20]), file=sys.stderr)
        print(f'{len(leftovers)} untranslated dates; no HTML written.', file=sys.stderr)
        return 1
    # Resolve English breadcrumbs against this complete build, including pages
    # not yet written to disk. The older English finalizer uses the same rule.
    from finalize_split_pages import finish_breadcrumbs
    for file, source in list(output.items()):
        if file.startswith('en/') and file.endswith('.html'):
            output[file] = finish_breadcrumbs(source, ROOT, documents=output)
    from site_translation_diagrams import localize_references
    for group in groups():
        for locale, file in group['existing'].items():
            original = (ROOT/file).read_text()
            localized = localize_references(original, locale)
            if original != localized:
                output[file] = localized
    # Apply after every locale/chrome/breadcrumb transform. Editorial pages
    # participate too, so --check detects missing wraps and --write restores
    # them without allowing the generator to rewrite any existing prose.
    for file in load_manifest():
        if file not in output:
            output[file] = (ROOT / file).read_text()
    for file in files:
        if file not in output and file.endswith('.html') and uses_lossless_webp((ROOT / file).read_text()):
            output[file] = (ROOT / file).read_text()
    for file, source in list(output.items()):
        if file.endswith('.html'):
            # Wrap screenshots first: first-paint CSS is keyed to the page's final tag names.
            pictured = apply_template_webp(normalize_search_css(source, file), file)
            rendered = apply_search_css(apply_editorial_links(pictured, file), file)
            output[file] = apply_template_webp(compact_reviewed_inline_css(rendered, file), file)
    stale = []
    for file, source in output.items():
        path = ROOT / file
        if not path.exists() or path.read_text() != source:
            stale.append(file)
            if args.write:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(source)
    print(f'{len(output)} translations; {len(stale)} ' + ('written' if args.write else 'stale'))
    return 1 if stale and args.check else 0

if __name__ == '__main__':
    raise SystemExit(main())

