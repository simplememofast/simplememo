"""Reviewed stylesheet delivery variants for five specific search pages.

Canonical generators see the original link tags and run their normal checks.
Only final delivery chooses the reviewed variant at the same cascade position.
If source CSS changes, review and regenerate its derivatives rather than
silently serving an outdated set of rules.
"""
import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path
from html.parser import HTMLParser

from perf.build_home import page_tokens, purge_unused
import critical_css
import page_css_inline
import install_path
import note_flight
import reader_paths

ROOT = Path(__file__).resolve().parents[1]
MARKER = 'data-search-css='
DYNAMIC = frozenset('''
    open active hidden visible loaded loading menu-open skip-link copied
    copy-error is-active site-chrome-js site-ready in-view is-visible
    is-current is-open focused disabled
'''.split())


class _ActiveHead(HTMLParser):
    """Collect real active stylesheet spans, not matches in text or comments."""

    def __init__(self, source):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.offsets = [0]
        self.offsets.extend(match.end() for match in re.finditer(r'\n', source))
        self.in_head = False
        self.inert = []
        self.style = None
        self.resources = set()
        self.feed(source)
        self.close()

    def position(self):
        line, col = self.getpos()
        return self.offsets[line - 1] + col

    def handle_starttag(self, tag, attrs):
        if tag == 'head':
            self.in_head = True
        if not self.in_head:
            return
        if tag in ('noscript', 'template'):
            self.inert.append(tag)
        if self.inert:
            return
        if tag == 'link' and dict(attrs).get('rel') == 'stylesheet':
            self.resources.add(self.get_starttag_text())
        if tag == 'style':
            self.style = self.position()

    def handle_endtag(self, tag):
        if not self.in_head:
            return
        if self.inert and tag == self.inert[-1]:
            self.inert.pop()
            return
        if self.inert:
            return
        if tag == 'style' and self.style is not None:
            end = self.source.index('>', self.position()) + 1
            self.resources.add(self.source[self.style:end])
            self.style = None
        if tag == 'head':
            self.in_head = False


@lru_cache(maxsize=4)
def _manifest(root):
    return json.loads((root / 'scripts/perf/search-css-profiles.json').read_text())


def _verified(root, file, expected, route):
    path = root / file
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'{route}: reviewed CSS changed: {file}; review and regenerate profile')
    return data.decode('utf-8')


def variants(route, root=ROOT):
    for entry in _manifest(root).get(route, ()):
        source, derived = entry['source'], entry['asset']
        css = _verified(root, derived, entry['asset_sha256'], route)
        _verified(root, source, entry['source_sha256'], route)
        if not derived.endswith('-' + entry['asset_sha256'][:12] + '.css'):
            raise ValueError(f'{route}: incorrect cache key for {derived}')
        original = entry['canonical_tag']
        if not re.fullmatch(
            rf'<link rel="stylesheet" href="/{re.escape(source)}\?v={entry["source_sha256"][:10]}"\s*/?>',
            original,
        ):
            raise ValueError(f'{route}: invalid source CSS tag: {source}')
        marker = f'{MARKER}"{Path(source).name}"'
        if entry['inline']:
            if '</style' in css.lower():
                raise ValueError(f'{route}: invalid inline CSS: {derived}')
            rendered = f'<style {marker}>{css}</style>'
        else:
            rendered = f'<link rel="stylesheet" href="/{derived}" {marker}>'
        yield entry, original, rendered


def normalize(source, route, root=ROOT):
    """Restore authoring tags without hiding modified or duplicate variants."""
    source = reader_paths.normalize(source, route)
    source = page_css_inline.restore(source)
    source = note_flight.normalize(source, route)
    source = install_path.normalize(source, route)
    source = critical_css.normalize(source, route, root)
    if route in _manifest(root):
        source = critical_css.DEFER_ANY.sub('', source, count=1)
    if route not in _manifest(root):
        if MARKER in source:
            raise ValueError(f'{route}: unexpected CSS variant on unreviewed route')
        return source
    active = _ActiveHead(source).resources if MARKER in source else set()
    for _, original, rendered in variants(route, root):
        count = source.count(rendered)
        if not count:
            continue  # canonical input (e.g. a new generated translation)
        if count != 1 or original in source:
            raise ValueError(f'{route}: duplicate stylesheet: {original}')
        if rendered not in active:
            raise ValueError(f'{route}: inactive CSS variant: {original}')
        source = source.replace(rendered, original, 1)
    if MARKER in source:
        raise ValueError(f'{route}: unexpected or modified CSS variant')
    return source


def select_rules(css, path, tokens):
    """Mirror the conservative selector selection used during speed/visual review."""
    if re.search(r'@import|</style|\\[?#a-zA-Z]', css) or Path(path).name == 'site-chrome.css':
        return css
    return purge_unused(css, tokens)


def apply(source, route, root=ROOT):
    return reader_paths.apply(_delivery(source, route, root), route, root)


def _delivery(source, route, root):
    """Substitute only exact, uniquely present, reviewed stylesheet links."""
    source = normalize(source, route, root)
    source = install_path.apply(_styles(source, route, root), route, root)
    source = note_flight.apply(source, route, root)
    # Last, so the cut sees every class the steps above add (page_css_inline.py).
    if route not in _manifest(root) and page_css_inline.wanted(route, root):
        source = page_css_inline.inline(source, route, root, previous=(root / route).read_text(encoding='utf-8'))
    return source


def _styles(source, route, root):
    if route not in _manifest(root):
        # First-paint CSS (critical_css.py) never shares a route with a profile here.
        return critical_css.apply(source, route, root)
    active = _ActiveHead(source).resources
    tokens = page_tokens(source, root) | DYNAMIC
    for entry, original, rendered in variants(route, root):
        css = _verified(root, entry['source'], entry['source_sha256'], route)
        selected = select_rules(css, entry['source'], tokens)
        if hashlib.sha256(selected.encode('utf-8')).hexdigest() != entry['selection_sha256']:
            raise ValueError(f'{route}: CSS rule selection changed for {entry["source"]}; review and regenerate profile')
        if original not in active or source.count(original) != 1:
            raise ValueError(f'{route}: missing or duplicated canonical stylesheet: {original}')
        source = source.replace(original, rendered, 1)
    # Same below-the-fold chapter deferral as first-paint CSS routes (critical_css.DEFER):
    # these pages are long tables and chapters too, and their stylesheets are already
    # complete in the head, so only the deferral is added.
    head, rest = source.split('</head>', 1)
    return head + critical_css.DEFER + '</head>' + rest
