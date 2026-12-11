"""Opt-in motion and install handoff, applied after first-paint CSS selection."""
from functools import lru_cache
from hashlib import sha256
from html import escape
import re


@lru_cache(maxsize=4)
def pages(root):
    manifest = root / 'scripts/note-flight-pages.txt'
    return frozenset(manifest.read_text().splitlines()) if manifest.is_file() else frozenset()


@lru_cache(maxsize=8)
def asset(root, file):
    return '/' + file + '?v=' + sha256((root / file).read_bytes()).hexdigest()[:10]


RESOURCES = re.compile(
    r'<link data-note-flight="1" rel="stylesheet" href="(/assets/css/note-flight\.css\?v=[a-f0-9]{10})" '
    r'media="print" onload="this\.media=\'all\'"><noscript><link rel="stylesheet" href="\1"></noscript>\n'
    r'(?:<script defer src="/js/note-flight\.js\?v=[a-f0-9]{10}"></script>\n)?'
)
HANDOFF = re.compile(r'<a class="note-flight-link" href="/[\w/-]*download/">[^<]+<span aria-hidden="true">↗</span></a>')


def normalize(source, route):
    if 'data-note-flight' not in source and 'note-flight-link' not in source:
        return source
    source = RESOURCES.sub('', source, count=1)
    source = HANDOFF.sub('', source, count=1)
    if 'data-note-flight' in source or 'class="note-flight-link"' in source or '/js/note-flight.js?' in source:
        raise ValueError(f'{route}: duplicate or modified note flight markup')
    return source


def apply(source, route, root):
    if route not in pages(root):
        return source
    from site_locales import CHROME, unprefixed_file
    base = unprefixed_file(route)
    quiet = base in {'contact.html', 'legal.html', 'privacy.html', 'terms.html', 'memo-inbox/index.html'}
    href = asset(root, 'assets/css/note-flight.css')
    tags = (f'<link data-note-flight="1" rel="stylesheet" href="{href}" media="print" onload="this.media=\'all\'">'
            f'<noscript><link rel="stylesheet" href="{href}"></noscript>\n')
    if quiet:
        return source.replace('</head>', tags + '</head>', 1)
    script = asset(root, 'js/note-flight.js')
    tags += f'<script defer src="{script}"></script>\n'
    source = source.replace('</head>', tags + '</head>', 1)
    intro = re.search(r'<div class="site-footer-intro" lang="([^"]+)"', source)
    if not intro or 'data-install-link="next"' in source or re.search(r'<a\b[^>]*\bdata-cta-placement="(?:hero|mid|bottom)"', source):
        return source
    lang = intro[1]
    prefix = {'ja': '', 'zh-Hans': 'zh/'}.get(lang, lang + '/')
    destination = prefix + 'download/'
    if not (root / destination / 'index.html').is_file():
        raise ValueError(f'{route}: missing localized download page')
    link = (f'<a class="note-flight-link" href="/{destination}">{escape(CHROME[lang][3])}'
            '<span aria-hidden="true">↗</span></a>')
    end = source.index('</div></div><!-- /site-chrome:intro -->', intro.end())
    return source[:end] + link + source[end:]
