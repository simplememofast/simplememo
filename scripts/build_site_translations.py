#!/usr/bin/env python3
# 部品も本物を読む: 自己試験が、data/i18n の表を使う
"""Build complete static translations without changing existing editorial pages.

Catalogs are keyed by source language and protected-text digest. Missing, stale,
unbalanced or untranslated entries fail before any HTML is written. Extraction
is deterministic and does not contact a translation service.

  python3 scripts/build_site_translations.py --write                   # every page
  python3 scripts/build_site_translations.py --check                   # the gate: is anything stale?
  python3 scripts/build_site_translations.py --check --cache           # local repeat on the same checkout
  python3 scripts/build_site_translations.py --write --only faq.html   # look at one topic before the whole build

How a page is made: plan() finds the content of every file, write() writes the ones
that differ. translate_document() lists the steps for one page in one language,
deliver() the steps that every page ends with. The parts are in site_translation_*.py.
"""
import argparse
import html
import json
import re
import sys
import subprocess
from collections.abc import MutableMapping
import related_links
import site_translation_code
import site_translation_diagrams
import sync_page_design
import sync_shared_chrome
from search_css_profiles import apply as apply_search_css, normalize as normalize_search_css
from pathlib import Path
from dataclasses import dataclass
from functools import lru_cache
from urllib.parse import urljoin, urlsplit
from finalize_split_pages import finish_breadcrumbs
from inject_locale_seed import transform as seed_english
from localization_registry import ROOT, groups, page_url, indexed
from site_build_lib.assets import asset_url
from site_build_lib.parallel import add_jobs_option, in_order
from site_translation_units import collect, collect_extra, document_nodes, prepare_source, source_language, examples_for
from site_translation_validation import render
from editorial_titles import translation_source, localized_title
from json_script import json_for_script
from normalize_i18n_head import build_block, replace_i18n_lines, set_html_lang
from route_delivery_source import normalize_source as normalize_route_delivery
from site_locales import language_menu
from site_translation_dynamic import bindings, locale_assets, inline_code, initial_demo_note
from site_translation_examples import add_notice
from site_translation_faq import synchronize as synchronize_faq
from site_translation_literals import list_separators, literal_filenames
from site_translation_dates import source_dates, localize_dates, leftover_dates
from site_translation_spacing import add_spaces
from site_translation_references import (
    CONSTANTS, OG_LOCALES, SITE, map_css_urls, map_reference, map_srcset, map_style_element, noindex_head,
)
from site_translation_images import (
    apply_template_webp, strip_template_webp, uses_lossless_webp,
)
from site_translation_notice import add_machine_translation_note
from site_translation_runtime import runtime_can_defer
from zh_hant_storefronts import localize_app, localize_download
from editorial_internal_links import (
    apply as apply_editorial_links, strip as strip_editorial_links, load_manifest,
)

CATALOGS = ROOT / 'data/i18n/translations'


# All languages of a topic are consecutive in the same worker.
@lru_cache(maxsize=1)
def source_units(file, locale):
    # Page-specific editorial links are not translation units. Restore only
    # their audited wrappers before extraction so catalogs and other locales
    # retain their original prose/markup; each output receives its own plan.
    source = normalize_search_css((ROOT / file).read_text(), file)
    source = translation_source(strip_template_webp(source, file), file)
    source = strip_editorial_links(normalize_route_delivery(source, file), file)
    # The same holds for related links: fill() names them after the pages of each language.
    source = related_links.strip(source, file)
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


@lru_cache(maxsize=1)
def document_routes():
    routes = {}
    for group in groups():
        for file in group['pages'].values():
            routes[page_url(file)] = group
            routes[page_url(file).rstrip('/') or '/'] = group
            routes['/' + file] = group
    return routes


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


@dataclass(frozen=True)
class Page:
    """One topic in one language, and what its text and scripts come from."""
    group: dict    # the topic's row in data/i18n/pages.json
    locale: str
    catalog: dict  # translated text, by source language and digest
    routes: dict   # address on this site -> topic
    scripts: dict  # script of the source page -> its translated copy; 'runtime' -> the message runtime
    rows: list     # approved text inside program code

    @property
    def source_file(self):
        return self.group['source']

    @property
    def file(self):
        return self.group['pages'][self.locale]

    @property
    def canonical(self):
        return SITE + page_url(self.file)


TASK_LABEL = re.compile(r'(^|[\s(・،])(و?)(@(?:Next|Waiting|Someday|Reference))(?![\w/-]|\.\w)')


def isolate_task_labels(source, locale, file):
    """Keep @ on the left of a Latin label in Arabic, without adding invisible characters when copied."""
    if locale != 'ar' or not TASK_LABEL.search(source):
        return source
    changes = []

    def visit(node):
        if node.tag in {'bdi', 'bdo', 'code', 'pre', 'script', 'style', 'svg', 'textarea', 'template'}:
            return
        if node.tag == '#text':
            text = source[node.start:node.end]
            for m in TASK_LABEL.finditer(text):
                changes.append((node.start + m.start(3), node.start + m.end(3), f'<bdi dir="ltr">{m[3]}</bdi>'))
        for child in node.children:
            visit(child)

    for node in document_nodes(source):
        if node.tag == 'main':
            visit(node)
    return replace_ranges(source, changes, file)


def translate_document(group, locale, catalog, routes, script_paths=None, dynamic_rows=None):
    """The topic in this language, except the final delivery (see deliver).

    The order of the steps is part of the result: each one edits the text that the steps
    before it left. Every step takes the whole page and returns the whole page.
    """
    page = Page(group, locale, catalog, routes, script_paths or {}, dynamic_rows or [])
    original, units = units_for(group)
    source = translate_text(page, original, units)
    # Before the FAQ data, which repeats the visible text.
    if page.file not in MEASURED_PAGES:
        source = add_spaces(source, locale)
    source = site_translation_code.localize(source, locale)
    source = synchronize_faq(original, source, page.canonical, locale)
    # FAQ synchronization pairs original and translated elements before any new wrappers.
    source = isolate_task_labels(source, locale, page.file)
    source = add_notice(source, page.source_file, locale)
    source = localize_addresses(page, source)
    source = inline_code(source, page.source_file, page.rows)
    source = initial_demo_note(source, page.source_file, locale, catalog, page.rows)
    source = site_translation_diagrams.localize_references(source, locale)
    needs_runtime = uses_runtime(page, source)
    source = localize_head(page, source)
    source = sync_page_design.transform(sync_shared_chrome.transform(source, page.file), page.file)
    source = list_languages(page, source)
    # After link localization, so the note keeps pointing at the original.
    source = add_machine_translation_note(source, group, locale, original)
    if needs_runtime:
        source = load_runtime(page, source)
    source = localize_copyright(page, source)
    if page.file == 'zh-Hant/download/index.html':
        source = localize_download(source)
    return localized_title(source, page.file)


def translate_text(page, source, units):
    """Put the translated text in place of the original, in the markup and in JSON-LD."""
    changes, payloads, errors = [], {}, []
    for unit in units:
        language = source_language(unit, page.group['sourceLocale'])
        key = language + ':' + unit['id']
        entry = {'source': unit['text'], 'text': list_separators(unit['text'], page.locale)} if unit.get('direct') or language == page.locale else page.catalog.get(key)
        if not entry:
            errors.append(key + ': missing'); continue
        if entry['source'] != unit['text']:
            errors.append(key + ': stale source'); continue
        # render validates before restoring markup. Do not validate the same
        # source/target pair a second time here; retain per-entry diagnostics.
        try:
            translated = render(unit, entry['text'], attribute=unit.get('kind') == 'attribute', locale=page.locale)
        except ValueError as problem:
            errors.append(key + ': ' + str(problem)); continue
        if page.group['sourceLocale'] == 'ja' and language == 'ja':
            translated = localize_dates(translated, source_dates(unit), page.locale)
        if unit.get('kind') == 'json':
            start, end = unit['script']
            if (start, end) not in payloads:
                payloads[start, end] = json.loads(source[start:end])
            item = payloads[start, end]
            for key_part in unit['path'][:-1]:
                item = item[key_part]
            item[unit['path'][-1]] = html.unescape(translated)
        else:
            changes.append((*unit['range'], translated))
    if errors:
        raise ValueError(page.source_file + ' → ' + page.locale + ': ' + '; '.join(errors[:8]) +
                         (f' ({len(errors)} unresolved entries)' if len(errors) > 8 else ''))
    return replace_ranges(source, changes + structured_data(page, source, payloads), page.source_file)


@lru_cache(maxsize=1)
def schema_ranges(source):
    """All locales of a topic use the same source offsets. The JSON values are edited per locale."""
    return tuple((node.inner, node.end) for node in document_nodes(source)
                 if node.tag == 'script' and node.attrs.get('type') == 'application/ld+json')


def structured_data(page, source, payloads):
    """Edits that write each JSON-LD block for this page. payloads: the blocks that already got translated text."""
    # URL-only schemas still need the target language and page URLs, even
    # when they contain no prose for the translation catalog.
    for start, end in schema_ranges(source):
        if (start, end) not in payloads:
            payloads[start, end] = json.loads(source[start:end])
    changes = []
    for (start, end), payload in payloads.items():
        if (page.file == 'zh-Hant/download/index.html' and isinstance(payload, dict)
                and payload.get('@type') == 'SoftwareApplication'):
            localize_app(payload)
        changes.append((start, end, json_for_script(localize_schema(page, payload), ensure_ascii=False, indent=2)))
    return changes


# Until 2027-01-13 the clicks of this page are compared with those before 2026-12-12
# (growth/experiments, intent-2026-12-12-obsidian-vault-es), so it keeps the JSON-LD and the
# word spacing it had.
MEASURED_PAGES = frozenset({'es/obsidian/what-is-vault/index.html'})
OWN_NODES = frozenset({SITE + '/#organization', SITE + '/#app'})


def localize_schema(page, value, preserve_identity=False):
    """Set the language and page addresses of JSON-LD. The site, app, company and person keep one identity in all languages."""
    if isinstance(value, list):
        return [localize_schema(page, x, preserve_identity) for x in value]
    held = page.file in MEASURED_PAGES
    if isinstance(value, dict):
        kind = value.get('@type')
        identity = preserve_identity or kind in ('SoftwareApplication', 'Organization', 'Person')
        # The page is translated, a recording is not: a video keeps the language it was made in.
        result = {k: page.locale if k == 'inLanguage' and (held or kind != 'VideoObject') else localize_schema(page, v, identity)
                  for k, v in value.items()}
        # The translation units shorten our protected name to "SimpleMemo". og:site_name and
        # the hand-written pages use the full one, and it names the same @id.
        if not held and 'name' in value and (value.get('@id') in OWN_NODES or (
                kind in ('SoftwareApplication', 'Organization') and value['name'] == 'SimpleMemo')):
            result['name'] = CONSTANTS['appNameJa' if page.locale == 'ja' else 'appNameEn']
        return result
    if isinstance(value, str) and not preserve_identity and value.startswith(SITE + '/'):
        parsed = urlsplit(value)
        # There is one WebSite node, on the home page. "/ko/#website" would name a node that nobody defines.
        shared = ('app', 'organization', 'person') if held else ('app', 'organization', 'person', 'website')
        if parsed.fragment not in shared and parsed.path in page.routes:
            return SITE + map_reference(value, page.source_file, page.locale, page.routes, document=True)
    return value


def replace_ranges(source, changes, file):
    """Apply (start, end, text) edits, given in positions of source."""
    # Inline attributes remain in preserved start tags. Merge their translated
    # values into the outer block replacement rather than losing either edit.
    collapsed = []
    for start, end, value in sorted(changes, key=lambda x: (x[0], -x[1])):
        if collapsed and start >= collapsed[-1][0] and end <= collapsed[-1][1]:
            outer_start, outer_end, outer = collapsed[-1]
            old = source[start:end]
            if old not in outer:
                raise ValueError('Overlapping translation cannot be restored: ' + file)
            collapsed[-1] = (outer_start, outer_end, outer.replace(old, value, 1))
        else:
            collapsed.append((start, end, value))
    return apply_edits(source, collapsed)


def apply_edits(source, edits):
    """Copy the gaps between ordered replacements once, even on pages with hundreds of links."""
    if not edits:
        return source
    parts, cursor = [], 0
    for start, end, value in edits:
        if start < cursor:
            # Preserve the old right-to-left behavior for partially overlapping ranges.
            for start, end, value in reversed(edits):
                source = source[:start] + value + source[end:]
            return source
        parts.extend((source[cursor:start], value))
        cursor = end
    parts.append(source[cursor:])
    return ''.join(parts)


JAPANESE_QR = re.compile(r'/assets/img/qr-([a-z0-9-]+)-ja\.svg(?:\?v=[a-z0-9]+)?')


def localized_qr(file, src):
    """Use the same App Store as the button, and version the actual SVG."""
    match = JAPANESE_QR.fullmatch(src)
    # The Traditional Chinese picker explicitly labels this QR as the Japan store.
    if not match or file in MEASURED_PAGES or file == 'zh-Hant/download/index.html':
        return src
    # The English ranking has no custom product page. Its translations inherit
    # the Japanese article's custom page, so they use a separate US-store QR.
    variant = 'intl' if match[1] == 'blog-free-memo-apps-ranking' else 'en'
    path = f'assets/img/qr-{match[1]}-{variant}.svg'
    return asset_url(ROOT, path) if (ROOT / path).is_file() else src


def localize_addresses(page, source):
    """Links, images and scripts of the markup, and the head metadata that names the page or its language."""
    def reference(match):
        key, quote, value = match.groups()
        if key in ('srcset', 'imagesrcset'):
            mapped = map_srcset(html.unescape(value), page.source_file, page.locale, page.routes)
        elif key == 'style':
            mapped = map_css_urls(html.unescape(value), page.source_file, page.locale, page.routes)
        else:
            mapped = map_reference(value, page.source_file, page.locale, page.routes, document=key == 'href')
        if key == 'src' and page.locale != 'ja' and '/assets/img/app-store-badge-ja.' in mapped:
            mapped = mapped.replace('/assets/img/app-store-badge-ja.', '/assets/img/app-store-badge-en.')
        elif key == 'src' and page.locale != 'ja' and '/assets/img/qr-' in mapped:
            mapped = localized_qr(page.file, mapped)
        elif key == 'src' and page.locale == 'ja' and mapped in ('/assets/img/app-store-badge-en.svg', '/assets/img/app-store-badge-en.png'):
            mapped = mapped.replace('app-store-badge-en.', 'app-store-badge-ja.')
        if key == 'src' and urlsplit(mapped).path.endswith('.js') and urlsplit(mapped).path in page.scripts:
            mapped = page.scripts[urlsplit(mapped).path]
        return key + '=' + quote + html.escape(mapped, quote=True) + quote
    meta_values = {
        'og:url': page.canonical,
        'twitter:url': page.canonical,
        'og:locale': OG_LOCALES[page.locale],
        'og:site_name': CONSTANTS['appNameJa' if page.locale == 'ja' else 'appNameEn'],
    }
    references = []
    for node in document_nodes(source):
        if node.tag.startswith('#'):
            continue
        raw = source[node.start:node.inner]
        if keeps_its_language(page, node, raw):
            continue
        updated = re.sub(r'\b(href|src|srcset|imagesrcset|action|poster|style)=("|\')(.*?)\2', reference, raw, flags=re.S)
        if node.tag == 'meta':
            property_name = (node.attrs.get('property') or node.attrs.get('name') or '').lower()
            value = meta_values.get(property_name)
            # If the source links to the language being generated, the translated
            # page should name the source as its alternate, never itself.
            if (property_name == 'og:locale:alternate' and page.file not in MEASURED_PAGES
                    and node.attrs.get('content') == OG_LOCALES[page.locale]):
                value = OG_LOCALES[page.group['sourceLocale']]
                if value == OG_LOCALES[page.locale] or any(
                    other.tag == 'meta' and other.attrs.get('property', '').lower() == property_name
                    and other.attrs.get('content') == value for other in document_nodes(source)
                ):
                    references.append((node.start, node.inner, ''))
                    continue
            if value is not None:
                updated = re.sub(r'(\bcontent\s*=\s*)(["\'])(.*?)\2',
                                 lambda m: m[1] + m[2] + html.escape(value, quote=True) + m[2],
                                 updated, flags=re.S | re.I)
        if updated != raw:
            references.append((node.start, node.inner, updated))
        if node.tag == 'style':
            # The tag and its raw CSS occupy disjoint spans. Map both against
            # the original offsets before any attribute changes their position.
            css = source[node.inner:node.end]
            mapped = map_style_element(css, page.source_file, page.locale, page.routes)
            if mapped != css:
                references.append((node.inner, node.end, mapped))
    return apply_edits(source, references)


def keeps_its_language(page, node, raw):
    """Whether this tag (raw) is a link that must keep pointing at the language it points at now."""
    # A link that names its own language ("English report", lang="en")
    # is a deliberate cross-language link: localizing it would make the
    # label false, and on the target language's own page a self-link.
    if node.tag != 'a':
        return False
    declared = re.search(r'\b(?:hreflang|lang)\s*=\s*["\']([^"\']+)', raw)
    if declared and declared[1] != page.group['sourceLocale']:
        return True
    href = re.search(r'\bhref\s*=\s*["\']([^"\']+)', raw)
    if not href:
        return False
    original = urlsplit(urljoin(SITE + '/' + page.source_file, html.unescape(href[1])))
    target = page.routes.get(original.path) if original.netloc == 'simplememofast.com' else None
    if not target:
        return False
    same_language = page_url(target['pages'][page.group['sourceLocale']]) in (original.path, original.path + '/')
    return not same_language and page_url(target['pages'][page.locale]) == page_url(page.file)


def uses_runtime(page, source):
    """Whether the page reads translated messages while it runs, itself or through a translated script."""
    return 'globalThis.SimpleMemoI18n.' in source or any(
        'src="' + new + '"' in source or "src='" + new + "'" in source
        for old, new in page.scripts.items() if old.endswith('.js'))


# Rules that one language needs. Korean breaks a line between words, not inside one. The Japanese web font
# has no ğ, ş or İ, so Turkish words mixed two typefaces; the system font has every letter.
LANGUAGE_STYLE = {
    'ko': 'html[lang="ko"] body,html[lang="ko"] body :is(h1,h2,h3,h4,p,li,dd,dt,summary,figcaption,th,td,a,span)'
          '{word-break:keep-all!important;overflow-wrap:break-word}',
    'tr': 'html[lang="tr"] :is(body,body.site-designed,body .lpr,body [data-site-header][data-site-header],'
          'body [data-site-footer][data-site-footer]){font-family:system-ui,-apple-system,"Segoe UI",Roboto,'
          '"Helvetica Neue",Arial,sans-serif!important}',
}


def add_language_style(source, locale, file=None):
    rules = LANGUAGE_STYLE.get(locale, '')
    # WebKit 26 can close these pages when text-wrap:pretty lays out the
    # multi-line hero. Normal wrapping preserves the authored line break.
    if (locale, file) in {
        ('id', 'id/blog/iphone-memo-fukugen.html'),
        ('es', 'es/blog/memo-app-service-shutdown-risk.html'),
        ('pt-BR', 'pt-BR/blog/memo-app-service-shutdown-risk.html'),
        ('ko', 'ko/vs/capacities/index.html'),
    }:
        rules += f'html[lang="{locale}"] main h1.lp-hero__title{{text-wrap:wrap}}'
    if not rules or 'data-language-style' in source:
        return source
    return re.sub(r'(?=</head>)', lambda match: f'<style data-language-style="{locale}">{rules}</style>\n',
                  source, count=1, flags=re.I)


def localize_head(page, source):
    """The page's language and direction, its canonical address and other languages, and whether search may list it."""
    def html_direction(match):
        tag = re.sub(r'\sdir\s*=\s*(["\']).*?\1', '', match[0], flags=re.I)
        return tag[:-1] + ' dir="' + ('rtl' if page.locale == 'ar' else 'ltr') + '">'
    source = re.sub(r'<html\b[^>]*>', html_direction, source, count=1)
    # The existing head generator owns canonical and alternate tags. Calling
    # its pure transform keeps subsequent generator runs idempotent.
    listed = indexed(page.group, page.group['pages'])
    if page.locale in listed:
        alternates = [(language, SITE + page_url(file)) for language, file in listed.items()]
        block = build_block(page.locale, page.canonical, alternates,
                            SITE + page_url(listed.get('ja') or next(iter(listed.values()), page.source_file)))
    else:
        block = build_block(page.locale, page.canonical, [], None)
    source = replace_i18n_lines(set_html_lang(source, page.locale), block)
    if page.locale in page.group.get('noindex', ()):  # Otherwise keep the source's robots directives.
        source = noindex_head(source)
    if page.locale == 'en':
        source, _ = seed_english(source)
    return add_language_style(source, page.locale, page.file)


def list_languages(page, source):
    """Fill the language menu from the registry, so that it also lists pages that are not on disk yet."""
    nodes = document_nodes(source)
    menu = next(node for node in nodes
                if 'site-languages' in (node.attrs.get('class') or '').split())
    editorial = any(node.tag == 'body' and 'sm-editorial' in
                    (node.attrs.get('class') or '').split() for node in nodes)
    render_menu = sync_shared_chrome.editorial_language_menu if editorial else language_menu
    return source[:menu.start] + render_menu(page.file, page.locale,
              {language: page_url(path) for language, path in page.group['pages'].items()}) + source[menu.stop:]


def load_runtime(page, source):
    """Load the message runtime as the first script of the head."""
    head = next(node for node in document_nodes(source) if node.tag == 'head')
    defer = ' defer' if runtime_can_defer(source, page.scripts.values()) else ''
    return source[:head.inner] + '\n<script' + defer + ' src="' + page.scripts['runtime'] + '"></script>' + source[head.inner:]


def localize_copyright(page, source):
    line = CONSTANTS.get('copyrightLines', {}).get(page.locale,
        CONSTANTS['copyrightLine'] if page.locale == 'ja' else CONSTANTS['copyrightLineEn'])
    return re.sub(r'((?:©|&copy;)\s?2026[^<\n]{0,200})(?=</p>|\n|</div>)',
                  lambda match: html.escape(line, quote=False), source)


def deliver(source, file):
    """The last steps of every page: lighter screenshots, its editorial links and the form its CSS is sent in."""
    # Wrap screenshots first: first-paint CSS is keyed to the page's final tag names.
    pictured = apply_template_webp(normalize_search_css(source, file), file)
    rendered = apply_search_css(apply_editorial_links(pictured, file), file)
    return apply_template_webp(rendered, file)


@lru_cache(maxsize=None)
def shared_text(text):
    """Keep one copy per worker of an identical catalog key or source string."""
    return text


def read_catalog(path):
    catalog = json.loads(path.read_text())
    # Compare the actual source, not just its key. Two catalogs with the same
    # key but different text still have to fail the stale-source check.
    for entry in catalog.values():
        if isinstance(entry, dict) and isinstance(entry.get('source'), str):
            entry['source'] = shared_text(entry['source'])
    return {shared_text(key): entry for key, entry in catalog.items()}


@lru_cache(maxsize=None)
def materials(locale):
    """What every page in one language needs: (catalog, {file: content} of the translated scripts,
    their addresses, approved text inside program code, why the scripts cannot be made)."""
    path = CATALOGS / (locale + '.json')
    catalog = read_catalog(path) if path.exists() else {}
    try:
        return (catalog, *locale_assets(locale, catalog), None)
    except ValueError as error:
        return catalog, {}, {}, [], str(error)


def first_languages(topics):
    """Only the first topic in each language returns its scripts to the parent."""
    seen = set()
    for group in topics:
        new = group['pages'].keys() - group['existing'].keys() - seen
        seen.update(new)
        yield new


def translate_topic(group, first):
    """Each generated page, its diagnostics and (once per language) its scripts."""
    pages, routes = [], document_routes()
    for locale, file in group['pages'].items():
        if locale in group['existing']:
            continue
        catalog, scripts, script_paths, rows, missing = materials(locale)
        assets = (scripts, missing) if locale in first else None
        try:
            content = translate_document(group, locale, catalog, routes, script_paths, rows)
        except ValueError as error:
            pages.append((file, None, [], str(error), assets))
        else:
            pages.append((file, content, leftover_dates(content, locale), None, assets))
    return pages


def clear_inputs():
    materials.cache_clear()
    shared_text.cache_clear()
    source_units.cache_clear()
    schema_ranges.cache_clear()
    document_routes.cache_clear()


class GeneratedFiles(MutableMapping):
    """Text by path, kept as UTF-8 between steps of a build.

    One supplementary character can make every character of a long Python
    string occupy four bytes. Only the pages being edited need that form.
    """
    def __init__(self):
        self._data = {}

    def __setitem__(self, path, text):
        self._data[path] = text.encode('utf-8')

    def __getitem__(self, path):
        return self._data[path].decode('utf-8')

    def __delitem__(self, path):
        del self._data[path]

    def __contains__(self, path):
        return path in self._data

    def __iter__(self):
        return iter(self._data)

    def __len__(self):
        return len(self._data)


def translate_all(topics, jobs=1):
    """({file: content} of every page and script made for these topics, [why nothing may be written])."""
    output, errors, leftovers = GeneratedFiles(), [], []
    clear_inputs()
    try:
        for pages in in_order(translate_topic, topics, first_languages(topics), jobs=jobs):
            for file, content, dates, problem, assets in pages:
                if assets is not None:
                    scripts, missing = assets
                    output.update(scripts)
                    if missing:
                        errors.append(missing)
                if content is None:
                    errors.append(problem)
                else:
                    output[file] = content
                    leftovers += [(file, literal) for literal in dates]
    finally:
        # Release catalogs before resolving links and finishing every page.
        clear_inputs()
    if errors:
        return {}, errors[:20] + [f'{len(errors)} incomplete translations; no HTML written.']
    # A date the engine rendered word for word ("2026 año 3 mes") must be
    # corrected in data/i18n/overrides before the page is published again.
    if leftovers:
        return {}, [f'{file}: word-for-word date {literal!r}' for file, literal in leftovers[:20]] + [
            f'{len(leftovers)} untranslated dates; no HTML written.']
    # Resolve English breadcrumbs and the names of related links against this complete build,
    # including pages not yet written to disk. The older English finalizer uses the same rule.
    for file, source in output.items():
        if file.startswith('en/') and file.endswith('.html'):
            source = finish_breadcrumbs(source, ROOT, documents=output)
        if file.endswith('.html'):
            output[file] = related_links.fill(source, file, output)
    return output, []


def maintained_pages(translated, files):
    """{file: content} of the hand-written pages that this build finishes too (never their prose)."""
    output = {}
    for group in groups():
        for locale, file in group['existing'].items():
            original = (ROOT/file).read_text()
            localized = site_translation_diagrams.localize_references(original, locale)
            if original != localized:
                output[file] = localized
    # Apply after every locale/chrome/breadcrumb transform. Editorial pages
    # participate too, so --check detects missing wraps and --write restores
    # them without allowing the generator to rewrite any existing prose.
    for file in load_manifest():
        if file not in translated and file not in output:
            output[file] = (ROOT / file).read_text()
    for file in files:
        if file not in translated and file not in output and file.endswith('.html') and uses_lossless_webp((ROOT / file).read_text()):
            output[file] = (ROOT / file).read_text()
    return output


def deliver_page(file, source):
    return deliver(source, file)


def deliver_all(output, jobs=1):
    """Finish every page of the build, in place."""
    pages = [file for file in output if file.endswith('.html')]
    # Look up a page only as it enters the queue so its original can be freed
    # as soon as the finished page replaces it.
    finished = in_order(deliver_page, pages, map(output.__getitem__, pages), jobs=jobs, least=8)
    output.update(zip(pages, finished))
    return output


def plan(files, jobs=1):
    """({file: content} of everything this build makes, [why nothing may be written]).

    Reads the tree (files: its HTML files) and writes nothing.
    """
    problems = coverage_errors(ROOT, groups(), files)
    if problems:
        return {}, problems
    output, problems = translate_all(groups(), jobs)
    if problems:
        return {}, problems
    output.update(maintained_pages(output, files))
    return deliver_all(output, jobs), []


def preview(page, jobs=1):
    """Like plan, for the translations of one topic only. The other topics may be stale."""
    output, problems = translate_all([group for group in groups() if page in group['pages'].values()], jobs)
    return deliver_all(output, jobs), problems


def write(output, files):
    for file in files:
        path = ROOT / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(output[file])


def options():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--extract', type=Path)
    mode.add_argument('--write', action='store_true')
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--selftest', action='store_true')
    add_jobs_option(parser)
    parser.add_argument('--cache', action='store_true',
                        help='with --check: reuse a successful full local check of the identical checkout')
    parser.add_argument('--only', metavar='PAGE.html',
                        help="with --write: a preview that makes only the translations of this page's topic")
    args = parser.parse_args()
    if args.cache and not args.check:
        parser.error('--cache requires --check')
    if args.only and not args.write:
        parser.error('--only is a preview for --write; a check always covers every topic')
    if args.only and not any(args.only in group['pages'].values() for group in groups()):
        parser.error(args.only + ' is not in data/i18n/pages.json')
    return args


def main():
    args = options()
    if args.cache:
        from site_translation_cache import recheck
        status = recheck(ROOT, args.jobs)
        if status is not None:
            return status
    if args.selftest:
        from site_translation_selftest import selftest
        return selftest()
    if args.extract:
        args.extract.write_text(json.dumps(extract(), ensure_ascii=False, indent=2) + '\n')
        return 0
    if args.only:
        output, problems = preview(args.only, args.jobs)
    else:
        files = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '*.html'], cwd=ROOT, text=True).splitlines()
        output, problems = plan(files, args.jobs)
    if problems:
        print('\n'.join(problems), file=sys.stderr)
        return 1
    stale = [file for file, content in output.items()
             if not (ROOT / file).exists() or (ROOT / file).read_text() != content]
    if args.write:
        write(output, stale)
    if args.only:
        print(f'partial: wrote {len(stale)} of the {len(output)} files of one topic. '
              'This is a preview; --check on the whole site decides.')
        return 0
    # scripts/lib/translation-check.mjs reads this line and the two "no HTML written" lines above.
    print(f'{len(output)} translations; {len(stale)} ' + ('written' if args.write else 'stale'))
    return 1 if stale and args.check else 0


if __name__ == '__main__':
    raise SystemExit(main())
