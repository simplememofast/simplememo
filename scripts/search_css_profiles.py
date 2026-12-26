"""Reviewed stylesheet delivery variants for two specific search pages.

Canonical generators see the original link tags and run their normal checks.
Only final delivery chooses the reviewed variant at the same cascade position.
If source CSS changes, review and regenerate its derivatives rather than
silently serving an outdated set of rules.
"""
import hashlib
import re
from pathlib import Path

import critical_css
import page_css_inline
import install_path
import note_flight
from site_build_lib.css_text import DYNAMIC, page_tokens, prunable, purge_unused
from site_build_lib.delivery_routes import search_profiles
from site_build_lib.html_text import active_stylesheets

ROOT = Path(__file__).resolve().parents[1]
MARKER = 'data-search-css='


def _verified(root, file, expected, route):
    path = root / file
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f'{route}: reviewed CSS changed: {file}; review and regenerate profile')
    return data.decode('utf-8')


def variants(route, root=ROOT):
    for entry in search_profiles(root).get(route, ()):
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
    source = critical_css.canonical(source, route, root)
    if route in search_profiles(root):
        source = critical_css.DEFER_ANY.sub('', source, count=1)
    if route not in search_profiles(root):
        if MARKER in source:
            raise ValueError(f'{route}: unexpected CSS variant on unreviewed route')
        return source
    active = active_stylesheets(source) if MARKER in source else set()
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
    return purge_unused(css, tokens) if prunable(css, path) else css


def apply(source, route, root=ROOT):
    """Substitute only exact, uniquely present, reviewed stylesheet links."""
    source = normalize(source, route, root)
    source = install_path.apply(_styles(source, route, root), route, root)
    source = note_flight.apply(source, route, root)
    # Last, so the cut sees every class the steps above add (page_css_inline.py).
    if route not in search_profiles(root) and (on_disk := page_css_inline.inlined_on_disk(route, root)):
        source = page_css_inline.inline(source, route, root, previous=on_disk)
    return source


def _styles(source, route, root):
    if route not in search_profiles(root):
        # First-paint CSS (critical_css.py) never shares a route with a profile here.
        return critical_css.apply(source, route, root)
    active = active_stylesheets(source)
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
    return head + critical_css.defer_for(rest, route) + '</head>' + rest
