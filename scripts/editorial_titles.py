"""Keep page-specific search titles independent of shared translation strings."""
from functools import lru_cache
import html
import json

from localization_registry import ROOT, groups
from site_translation_units import Parser, all_nodes


@lru_cache(maxsize=1)
def titles():
    data = json.loads((ROOT / 'data/i18n/editorial-titles.json').read_text())
    sources = {g['source'] for g in groups()}
    generated = {path for g in groups() for lang, path in g['pages'].items()
                 if lang not in g['existing']}
    if set(data) != {'sources', 'generated'}:
        raise ValueError('Unknown editorial title section')
    if data['sources'].keys() - sources or data['generated'].keys() - generated:
        raise ValueError('Editorial title path does not match the translation registry')
    for path, entry in data['sources'].items():
        if set(entry) != {'title', 'catalogTitle'} or not entry['catalogTitle'].strip():
            raise ValueError(f'{path}: invalid title source')
    for path, text in [(k, v['title']) for k, v in data['sources'].items()] + list(data['generated'].items()):
        if not isinstance(text, str) or not 0 < len(text) < 60 or text != text.strip() or not text.isprintable():
            raise ValueError(f'{path}: invalid editorial title')
    return data


def replace_title(document, path, text, expected=None):
    heads = [n for n in all_nodes(Parser(document).root) if n.tag == 'head']
    nodes = [n for head in heads for n in head.children if n.tag == 'title']
    if len(heads) != 1 or len(nodes) != 1 or nodes[0].end <= nodes[0].inner:
        raise ValueError(f'{path}: expected one nonempty head title')
    node = nodes[0]
    current = html.unescape(document[node.inner:node.end])
    if expected is not None and current != expected:
        raise ValueError(f'{path}: source title changed; review editorial-titles.json')
    return document[:node.inner] + html.escape(text, quote=False) + document[node.end:]


def translation_source(document, path):
    # Keep the verified catalog input for other languages. Editing this page's
    # search title must not rewrite social cards, schemas or translated prose.
    row = titles()['sources'].get(path)
    if not row:
        return document
    return replace_title(document, path, row['catalogTitle'], expected=row['title'])


def localized_title(document, path):
    text = titles()['generated'].get(path)
    return replace_title(document, path, text) if text is not None else document
