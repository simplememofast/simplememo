"""Deliver each page's shared stylesheets inline, cut to the rules the page can use.

Why: on a phone the first visit waits for 5-9 render-blocking stylesheets
(about 180 KB, of which a page uses 15-30 %). Inlining only the rules whose
class and id names occur in the page's markup or scripts removes those
requests; in the 2026-12-11 lab runs (Moto G-class throttling, 150 ms RTT)
LCP on eight sampled pages fell from 0.81-1.33 s to 0.46-0.89 s with no
pixel difference at 412 and 1440 px.

How it fits the generators: ``normalize`` turns every inline block back into
the original ``<link>`` tag, the generators work on that canonical HTML, and
``apply`` inlines again. A page is inlined only when its file on disk is
already inlined (``--write`` converts pages), so pages written by other tools
stay valid as ordinary links until converted.

Each block records the stylesheet URL with its ``?v=`` content hash and the
class/id names it was cut for. The cut is recomputed from the current
stylesheet with those names plus every name the page uses now, so:

* a stylesheet change (new ``?v=``) or a page gaining a class makes the
  generator checks report the page as stale until ``--write`` is run;
* removing markup never fails a check (names are only added).

  python3 scripts/page_css_inline.py --write   # convert or refresh pages
  python3 scripts/page_css_inline.py --check   # stale inline CSS fails
  python3 scripts/page_css_inline.py --write --fresh  # drop names no longer used
"""
import argparse
import json
import html
import re
import subprocess
import sys
from functools import lru_cache, partial
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from site_build_lib.assets import content_version  # noqa: E402
from site_build_lib.css_text import DYNAMIC, css_blocks, css_selectors, prunable, purge_unused, required_names  # noqa: E402
from site_build_lib.delivery_routes import first_paint, search_profiles  # noqa: E402
from site_build_lib.html_text import active_stylesheets  # noqa: E402
from site_build_lib.parallel import add_jobs_option, in_order  # noqa: E402

ATTR = 'data-inline-css'
# Stylesheets shared across article pages. Home page styles are built by
# scripts/perf/build_home.py and are not handled here.
SHEETS = frozenset('''
    style.min.css safety-net.css site-design.css site-chrome.css
    capture-editorial.css capture-content.css capture-next.css capture-third.css
    capture-fourth.css capture-fifth.css capture-sixth.css capture-seventh.css
    capture-eighth.css capture-ninth.css capture-tenth.css capture-eleventh.css
    editorial-resources.css obsidian-uri-generator.css uri-scheme-reference.css
'''.split())
# Pages built or reviewed elsewhere, and files that are not public pages.
EXCLUDED = re.compile(r'(?:(?:en|zh|zh-Hant|ko|es|pt-BR|id|ar|tr)/)?index\.html'
                      r'|(?:assets|docs|scripts|tools|growth|memo-inbox|admin|screenshots|node_modules)/.*')
# The three ways pages spell a stylesheet link (byte-exact round trip).
FORMS = (
    ('<link rel="stylesheet" href="{href}">', 'a'),
    ('<link rel="stylesheet" href="{href}"/>', 'b'),
    ('<link href="{href}" rel="stylesheet"/>', 'c'),
)
HREF = r'/assets/css/([a-z0-9.-]+\.css)\?v=([0-9a-f]{10})'
# Every tool that edits pages runs these over whole pages, so both are written for `re` to skip ahead:
# LINK opens with the text all three forms share, and BLOCK reads CSS up to the next "<" in one step
# where a lazy `.*?</style>` tries to end at every character.
LINK = re.compile('<link (?:%s)' % '|'.join(
    '(?P<%s>%s)' % (code, re.escape(form.removeprefix('<link ')).replace(re.escape('{href}'), HREF.replace('(', '(?:')))
    for form, code in FORMS))
BLOCK = re.compile(r'<style ' + ATTR + r'="(?P<href>' + HREF.replace('(', '(?:') + r')" data-form="(?P<form>[abc])"'
                   r' data-names="(?P<names>[^"]*)">(?P<css>[^<]*(?:<(?!/style>)[^<]*)*)</style>')


# Pages whose exact bytes another tool owns stay as links:
# scripts/build-citation-assets.py writes these from its own templates, and
# data/full-public-assets-manifest.json pins the bytes of its secondary pages.
# The press kits (press/, en/press/) are not listed: build-citation-assets.py ends
# with the same search_css_profiles.apply step as the page tools, so it writes them
# inlined. Inlining their six blocking stylesheets took the mobile cold LCP from
# 1106 to 834 ms (ja) and 742 to 438 ms (en) in the lab, 8 interleaved runs each.
CITATION_PAGES = frozenset({
    'en/autopilot/index.html',
    'resources/obsidian-inbox/index.html', 'en/resources/obsidian-inbox/index.html',
})


@lru_cache(maxsize=None)
def _pinned(root=ROOT):
    path = Path(root) / 'data/full-public-assets-manifest.json'
    if not path.is_file():
        return frozenset()
    data = json.loads(path.read_text(encoding='utf-8'))
    return frozenset(item['sourceFile'] for item in data.get('secondaryHtml', []))


def eligible(route, root=ROOT):
    return (route.endswith('.html') and not EXCLUDED.fullmatch(route)
            and route not in CITATION_PAGES and route not in _pinned(root)
            and route not in first_paint(root))  # reviewed first-paint CSS stays instead


def _sheet_of(href):
    return re.fullmatch(HREF, href)


def _without_text(source):
    """Markup and script text only: prose edits must not change the cut."""
    source = re.sub(r'<style\b[^>]*>.*?</style>', '', source, flags=re.S)
    keep = []
    for match in re.finditer(r'<(script|template|noscript)\b[^>]*>.*?</\1\s*>|<[^>]*>', source, re.S):
        keep.append(match.group(0))
    return '\n'.join(keep)


def markup_tokens(source, root=ROOT):
    text = _without_text(source)
    tokens = _tokens(text) | DYNAMIC
    for src in re.findall(r'<script\b[^>]*\bsrc="(/[^"?#]+)', text):
        path = root / src.lstrip('/')
        if path.is_file():
            tokens |= _script_tokens(str(path))
    return tokens


def _tokens(text):
    return set(re.findall(r'[A-Za-z0-9_-]+', html.unescape(text)))


@lru_cache(maxsize=None)
def _script_tokens(path):
    return _tokens(Path(path).read_text(encoding='utf-8'))


@lru_cache(maxsize=None)
def _sheet(path):
    css = Path(path).read_text(encoding='utf-8')
    digest = content_version(css.encode('utf-8'))
    cuttable = prunable(css, path)
    names = set()
    if cuttable:
        def walk(text):
            for prelude, body in css_blocks(text):
                head = prelude.strip()
                if body is None or head.startswith('@font-face') or head.startswith('@keyframes'):
                    continue
                if head.startswith('@'):
                    walk(body)
                    continue
                for selector in css_selectors(prelude):
                    names.update(required_names(selector))
        walk(css)
    if re.search(r'url\(\s*(?!["\']?(?:/|data:|#))', css):
        raise ValueError(f'{path}: relative url() cannot be inlined')
    return css, digest, cuttable, frozenset(names)


def _prefixes(tokens, names):
    """Class names built as 'prefix--' + value at run time keep their rules."""
    stems = tuple(t for t in tokens if len(t) >= 4 and t[-1] in '-_')
    return {n for n in names if n.startswith(stems)}


@lru_cache(maxsize=4096)
def _cut(path, digest, kept):
    css, current, cuttable, _ = _sheet(path)
    if current != digest:
        raise ValueError(f'{path}: changed while generating')
    selected = purge_unused(css, set(kept)) if cuttable else css
    if '</style' in selected.lower():
        raise ValueError(f'{path}: cannot inline </style')
    return selected


def _render(name, digest, form, kept, root):
    css = _cut(str(root / 'assets/css' / name), digest, kept)
    names = ' '.join(sorted(kept))
    return (f'<style {ATTR}="/assets/css/{name}?v={digest}" data-form="{form}"'
            f' data-names="{names}">{css}</style>')


def restore(source):
    """Inline blocks back to their original link tags (exact bytes), without the deferral."""
    def back(match):
        form = dict((code, f) for f, code in FORMS)[match['form']]
        return form.format(href=match['href'])
    if is_inlined(source):
        source = _defer_any().sub('', source, count=1)
    return BLOCK.sub(back, source)


def _defer_any():
    from critical_css import DEFER_ANY  # critical_css imports this module
    return DEFER_ANY


def _with_defer(source, route):
    """Inlined pages also skip rendering chapters below the first screen until they near the
    viewport: critical_css.DEFER, the rule first-paint and search-profile routes already use.
    With every rule in the head, the first layout otherwise lays out the whole article
    (lab, CPU x4: 200-360 ms of one layout pass on long CJK pages). Lab (412x823, CPU x4,
    150 ms, 200 kB/s, cold, interleaved): the 25 inlined pages over 1 s, 10 runs each,
    LCP median 1022 -> 854 ms and loads over 1 s 58 % -> 23 %; 40 other inlined pages,
    5 runs each, 750 -> 648 ms. Element positions, page heights and #fragment landing
    were unchanged on 46 pages at 412 and 1440 px.
    It goes right after the last inline block, so layers that append to the head
    (install_path.py) keep their place. Pages that manage content-visibility in their own
    head styles keep only their rule. Like the inline blocks themselves, a page keeps the
    form it has on disk: only `--write --defer` adds the block to pages without it, so
    pages can move over in batches."""
    from critical_css import defer_for
    if not is_inlined(source) or _has_defer(source):
        return source
    head, rest = source.split('</head>', 1)
    if 'content-visibility' in BLOCK.sub('', head):
        return source
    end = list(BLOCK.finditer(head))[-1].end()
    return head[:end] + defer_for(rest, route) + head[end:] + '</head>' + rest


def is_inlined(source):
    return f'<style {ATTR}=' in source


def _recorded(source):
    out = {}
    for match in BLOCK.finditer(source):
        name = _sheet_of(match['href']).group(1)
        out[name] = set(match['names'].split())
    return out


def inline(source, route, root=ROOT, previous=None, fresh=False, defer=None):
    """Replace active head links to shared sheets with their cut inline copies."""
    source = restore(source)
    if '/assets/css/home-' in source:  # built by scripts/perf/build_home.py
        return source
    recorded = {} if fresh or previous is None else _recorded(previous)
    tokens = markup_tokens(source, root)
    active = active_stylesheets(source)
    for match in list(LINK.finditer(source)):
        tag = match.group(0)
        sheet = re.search(HREF, tag)
        name, version = sheet.group(1), sheet.group(2)
        if name not in SHEETS or tag not in active or source.count(tag) != 1:
            continue
        path = root / 'assets/css' / name
        css, digest, cuttable, names = _sheet(str(path))
        if version != digest:
            raise ValueError(f'{route}: {name}?v={version} is not the current version {digest};'
                             ' run node scripts/check-css-version.mjs --write first')
        kept = frozenset(((tokens & names) | _prefixes(tokens, names) | (recorded.get(name, set()) & names))
                         if cuttable else ())
        form = next(code for code in 'abc' if match.group(code))
        source = source.replace(tag, _render(name, digest, form, kept, root), 1)
    if defer is None:  # keep the form on disk; a new page gets the deferral
        defer = previous is None or _has_defer(previous)
    return _with_defer(source, route) if defer and _deferrable(source) else source


def _deferrable(source):
    """Whether critical_css.DEFER finds anything to defer: three or more .lp-section in <main>,
    three .ce-chapter on a .capture-editorial.capture-full or .sm-article page, or an .lpr
    layout. Elsewhere the block only costs bytes and an inline script in the head; on
    /autopilot/ (no chapters) production LCP went from 0.7 s to about 2 s with it, the
    hero painting only when the parser finished. Checked against Chrome on all inlined
    pages: this agrees with whether any element in <main> gets content-visibility:auto."""
    body = source.split('<body', 1)[-1]
    tag = re.match(r'[^>]*', body).group(0)
    start, end = body.find('<main'), body.rfind('</main>')
    main = body[start:end] if start >= 0 else ''
    classes = [value.split() for value in re.findall(r'class="([^"]*)"', main)]
    if sum('lp-section' in c for c in classes) >= 3:
        return True
    page = (re.search(r'class="([^"]*)"', tag) or [None, ''])[1].split()
    article = {'capture-editorial', 'capture-full'} <= set(page) or any('sm-article' in c for c in classes)
    if article and sum('ce-chapter' in c for c in classes) >= 3:
        return True
    return 'class="lpr' in main


def _has_defer(source):
    from critical_css import has_defer
    return has_defer(source)


def inlined_on_disk(route, root=ROOT):
    """The page's file when it already carries its CSS inline, else None: a page keeps the
    form it has on disk, and only --write converts pages."""
    path = root / route
    page = path.read_text(encoding='utf-8') if eligible(route, root) and path.is_file() else ''
    return page if is_inlined(page) else None


def pages(root=ROOT):
    files = subprocess.check_output(['git', 'ls-files', '*.html'], cwd=root, text=True).splitlines()
    return [f for f in files if eligible(f)]


def renewed(route, convert, fresh, defer=False):
    """(the page as it should be, or None when it already is; whether it uses links and `convert` is off)."""
    old = (ROOT / route).read_text(encoding='utf-8')
    if not convert and not is_inlined(old):
        return None, LINK.search(old) is not None
    new = inline(old, route, previous=old, fresh=fresh, defer=True if defer else None)
    return None if new == old else new, False


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--write', action='store_true')
    mode.add_argument('--check', action='store_true')
    parser.add_argument('--fresh', action='store_true', help='recompute names from the page only')
    parser.add_argument('--defer', action='store_true', help='with --write: also add the chapter deferral to pages without it')
    parser.add_argument('routes', nargs='*')
    add_jobs_option(parser)
    args = parser.parse_args(argv)
    reviewed = search_profiles(ROOT)
    routes = [route for route in args.routes or pages() if route not in reviewed and eligible(route)]
    changed, canonical = [], 0
    if args.defer and not args.write:
        parser.error('--defer needs --write')
    renew = partial(renewed, convert=args.write, fresh=args.fresh, defer=args.defer)
    for route, (new, linked) in zip(routes, in_order(renew, routes, jobs=args.jobs, least=50)):
        canonical += linked
        if new is not None:
            changed.append(route)
            if args.write:
                (ROOT / route).write_text(new, encoding='utf-8')
    verb = 'updated' if args.write else 'stale'
    print(f'Inline page CSS: {len(changed)} {verb} pages' + (f'; {canonical} pages still use links' if args.check else ''))
    if changed and args.check:
        print('\n'.join(changed[:50]))
        print('Run: python3 scripts/page_css_inline.py --write')
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
