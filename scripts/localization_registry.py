"""Canonical topic-to-language routes, shared by HTML, navigation and sitemaps."""
import json
import re
from html.parser import HTMLParser
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCALES = ('ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'es', 'pt-BR', 'id', 'ar', 'tr')


def page_url(file):
    return '/' + (file[:-10] if file.endswith('index.html') else file[:-5])


@lru_cache(maxsize=None)
def groups():
    path = ROOT / 'data/i18n/pages.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    if data.get('version') != 1 or set(data.get('locales', [])) != set(LOCALES):
        raise ValueError('Translation registry must declare all ten supported locales')
    seen = set()
    for group in data['pages']:
        if group.get('existing', {}).get(group.get('sourceLocale')) != group.get('source'):
            raise ValueError('Translation source must be an existing editorial page')
        if set(group['pages']) != set(data['locales']):
            raise ValueError('A translation group is missing a locale')
        for file in group['pages'].values():
            if file in seen or '..' in Path(file).parts or Path(file).is_absolute() or not file.endswith('.html') or '\\' in file:
                raise ValueError('Duplicate or unsafe translation route: ' + file)
            seen.add(file)
        if any(group['pages'].get(locale) != file for locale, file in group['existing'].items()):
            raise ValueError('An existing translation must keep its published route')
        hidden = group.get('noindex', [])
        if (not isinstance(hidden, list) or not set(hidden) <= set(data['locales'])
                or set(hidden) & set(group['existing'])):
            raise ValueError('noindex may list only generated locales: ' + group['source'])
        for anchors in group.get('anchors', {}).values():
            if set(anchors) != set(LOCALES) or any(not isinstance(value, str) or not value or '#' in value for value in anchors.values()):
                raise ValueError('Named anchor correspondence must cover all ten locales')
    return data['pages']


def published_groups():
    for group in groups():
        pages = {locale: file for locale, file in group['pages'].items()
                 if (ROOT / file).is_file()}
        if pages:
            yield group, pages


class RobotsMeta(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_head = False
        self.head_done = False
        self.noindex = False

    def handle_starttag(self, tag, attrs):
        if tag == 'head':
            self.in_head = True
        if self.in_head and tag == 'meta':
            attrs = dict(attrs)
            if (attrs.get('name') or '').lower() in ('robots', 'googlebot'):
                directives = re.split(r'[,\s]+', (attrs.get('content') or '').lower())
                if 'noindex' in directives or 'none' in directives:
                    self.noindex = True

    def handle_endtag(self, tag):
        if tag == 'head':
            self.in_head = False
            self.head_done = True


@lru_cache(maxsize=None)
def page_noindex(file):
    parser = RobotsMeta()
    with file.open(encoding='utf-8') as source:
        while not parser.head_done and not parser.noindex:
            chunk = source.read(8192)
            if not chunk:
                break
            parser.feed(chunk)
    return parser.noindex


def indexed(group, pages):
    """Pages that take part in search: hreflang, x-default and sitemaps.

    A locale listed in the group's `noindex` stays readable from the language
    menu but is excluded from search, so it must not be advertised as an
    alternate either. Editorial (`existing`) routes are never listed.
    """
    hidden = set(group.get('noindex', ()))
    # Generated pages inherit the editorial source's robots meta. Independently
    # authored translations can have their own policy.
    existing = group.get('existing', {})
    if existing:
        for locale in pages:
            if page_noindex(ROOT / existing.get(locale, group['source'])):
                hidden.add(locale)
    return {locale: file for locale, file in pages.items() if locale not in hidden}


@lru_cache(maxsize=1)
def published_alternates():
    result = {}
    for group, pages in published_groups():
        alternatives = {locale: page_url(path) for locale, path in pages.items()}
        for file in pages.values():
            result[file] = alternatives
    return result


def alternates_for(file):
    return published_alternates().get(file)


@lru_cache(maxsize=1)
def indexed_alternates():
    """published_alternates() minus each group's `noindex` locales (see indexed).

    Use this for hreflang. The language menu keeps published_alternates(), so a
    noindex locale stays readable without being advertised as an alternate.
    """
    result = {}
    for group, pages in published_groups():
        listed = indexed(group, pages)
        alternatives = {locale: page_url(path) for locale, path in listed.items()}
        for file in listed.values():
            result[file] = alternatives
    return result


def indexed_alternates_for(file):
    return indexed_alternates().get(file)


def localized_fragment(group, fragment, locale):
    for anchors in group.get('anchors', {}).values():
        if fragment in anchors.values():
            return anchors[locale]
    return fragment
