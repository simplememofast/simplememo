"""First-paint CSS for high-traffic pages, applied at final delivery.

Why: on a cold mobile visit every article waits for five shared stylesheets
(about 40 KB compressed) before it paints anything. On the lab profile used for
the speed work (412x823, CPU x4, 150 ms latency, 200,000 B/s) the stylesheets
finish about 1.1 s after navigation and the first paint follows at 1.3-1.6 s.

What: for each route listed in scripts/perf/critical-css.json, every shared
stylesheet link is replaced, at the same cascade position, by

    <style data-critical-css="NAME">  rules that style the first screen  </style>
    <link rel="stylesheet" href="SAME URL" media="print" onload="this.media='all'">
    <noscript><link rel="stylesheet" href="SAME URL"></noscript>

The inline rules are a verbatim, in-order selection of the stylesheet's own
rules: those that match an element in the top 1.5 screens at 412, 375, 820 and
1440 px (plus every at-rule that is not a grouping rule). The full stylesheet
still loads and applies at the same cascade position, so the finished page is
the stylesheet's own result. The selection is made in a browser by
scripts/perf/critical_css.cjs; this module only inserts reviewed files.

Fail-safe, not fail-stop: a route falls back to the ordinary blocking link,
without an error, when
  - the stylesheet's content changed (its ?v= hash no longer matches), or
  - the set of tag, class and id names on the page changed, or
  - the inline file is missing or does not match its recorded digest.
So a CSS or markup edit never breaks the generators; the page only loses the
early paint until `node scripts/perf/critical_css.cjs` regenerates it.
`python3 scripts/critical_css.py --report` lists routes that fell back.

canonical() turns a delivered page back into the page a person edits, so every
generator keeps seeing the authoring HTML. search_css_profiles.normalize/apply,
the final delivery step of all HTML generators, call it. The browser tool asks
for the same page and its digest with `critical_css.py --structure ROUTE ...`:
both rules live only here (fixed answers: scripts/perf/fixtures/).
"""
import hashlib
import json
import re
import sys
from pathlib import Path

import install_path
import note_flight
import page_css_inline
from site_build_lib.delivery_routes import first_paint

ROOT = Path(__file__).resolve().parents[1]
ATTR = 'data-critical-css'
RENDERED = re.compile(
    r'<style data-critical-css="[A-Za-z0-9._-]+">\n[^<]*\n</style>\n'
    r'<link rel="stylesheet" href="(/[^"<>\s]+)" media="print" onload="this\.media=\'all\'">'
    r'<noscript>(<link (?:rel="stylesheet" href="\1"|href="\1" rel="stylesheet")/?>)</noscript>'
)

# Safari has no scroll anchoring: on a cold visit to page#section it scrolls to the
# target while only the first-paint rules apply, and the target can end up off screen
# once the full stylesheets apply (seen in WebKit, 2026-12-11). Stylesheets delay the
# window load event, so at load the layout is final: scroll to the target again unless
# the reader has already scrolled or the hash has changed. No-op without a hash.
FRAGMENT = (
    '<script data-critical-css-fragment>(function(){var h=location.hash,m=0;if(!h)return;'
    'function u(){m=1}["wheel","touchstart","keydown","mousedown"].forEach(function(e){addEventListener(e,u,{once:true,passive:true})});'
    'addEventListener("load",function(){var t;try{t=document.getElementById(decodeURIComponent(h.slice(1)))}catch(e){}'
    'if(t&&!m&&location.hash===h)t.scrollIntoView({behavior:"instant"})})})()</script>\n'
)

FRAGMENT_ANY = re.compile(r'<script data-critical-css-fragment>[^<]*</script>\n')

# Long articles spend most of the first layout on chapters below the first screen
# (lab, CJK text: 0.4-0.6 s of a single layout pass at CPU x4). From the third
# chapter on, let the browser skip rendering until a chapter nears the viewport.
# A chapter is an .lp-section, a .ce-chapter of the capture-editorial layout
# (articles built without .lp-section, such as blog/iphone-memo-katsuyou: LCP
# 588 -> 488 ms; that layout pads every chapter 48 px top and bottom with
# !important, so no inner margin escapes the chapter and the skipped and rendered
# heights match; in the sm-article layout a last paragraph's 20 px margin would
# collapse through the chapter into its 35-55 px bottom margin, which containment
# keeps inside, so that last margin is set to 0 there: the gap stays the larger
# chapter margin either way) or a section of the
# Obsidian hub's .lpr layout (/obsidian/: 988 -> 828 ms). The Arabic edition of
# that article measured 340 -> 464 ms, but 200 bytes of padding in place of the
# longer rule gave the same 464 ms: the lab's throttled stream then splits the
# head differently and the heading paints a frame later. Not a cost of the rule.
# Placeholder heights would misplace anything that scrolls by position, so every
# chapter renders as before (html.cv-off) when the visit opens on #fragment,
# restores a scroll position (reload, back/forward), or follows an in-page link;
# the click handler forces layout before the browser computes the link target.
# An .lpr section that holds a <details> FAQ renders as before: a control hit-tested
# right after it is scrolled to, before the next frame, would otherwise meet the
# skipped section (the hub's own browser check does exactly that). Browsers without
# :has() drop only that line.
# Screen only; focused chapters render; browsers without support are unchanged.
_DEFER_START = (
    '<style data-critical-css-defer>@supports (content-visibility:auto) and (contain-intrinsic-block-size:auto 600px)'
    '{@media screen{html:not(.cv-off) main .lp-section~.lp-section~.lp-section:not(:focus-within),'
    'html:not(.cv-off) .capture-editorial.capture-full main .ce-chapter~.ce-chapter~.ce-chapter:not(:focus-within),'
    'html:not(.cv-off) .sm-article main .ce-chapter~.ce-chapter~.ce-chapter:not(:focus-within),'
    'html:not(.cv-off) main .lpr>section~section~section:not(:focus-within)'
    '{content-visibility:auto;contain-intrinsic-block-size:auto 600px}'
    'html:not(.cv-off) main .lpr>section~section~section:not(:focus-within):has(details){content-visibility:visible}'
)
_DEFER_END = (
    '.sm-article main .ce-chapter~.ce-chapter~.ce-chapter>.ce-chapter__body>:last-child{margin-bottom:0}}}</style>\n'
    '<script data-critical-css-defer>(function(){var d=document.documentElement,n=performance.getEntriesByType&&performance.getEntriesByType("navigation")[0];'
    'function off(){d.classList.add("cv-off");void d.offsetHeight}'
    'if(location.hash||(n&&n.type!=="navigate"))d.classList.add("cv-off");'
    'addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href*=\'#\']");'
    'if(a&&a.hash&&a.pathname===location.pathname)off()},true);addEventListener("hashchange",off)})()</script>\n'
)

DEFER = _DEFER_START + _DEFER_END
# In WebKit, tapping a link can blur the summary before the click. Reinstating
# layout containment at that point can move the link out from under the tap.
# Keep only chapters with an open, linked disclosure rendered. Closed answers
# retain the normal offscreen optimization, even on long pages.
_LINKED_DEFER = (_DEFER_START
                 + 'main :is(.lp-section,.ce-chapter):has(details[open] a[href])'
                   '{content-visibility:visible!important}'
                 + _DEFER_END)
DEFER_ANY = re.compile(r'<style data-critical-css-defer>[^<]*</style>\n<script data-critical-css-defer>[^<]*</script>\n')

# Pages whose length is not in chapters: the blog index (one .blog-grid of cards), flat
# articles (.page-content__body) and long tables inside chapters. Their first layout
# still covered the whole page (lab, CPU x4: 450-680 ms in one pass, the hero text
# painting after it). Below the first screen, the same deferral as DEFER (and its
# html.cv-off fallback for fragments, restored scroll and in-page links): grid cards
# from the fifth, body blocks from the sixth, and chapter tables. Lab (CPU x4, 150 ms,
# 200 kB/s, 7 cold runs, interleaved): /blog/ 1084 -> 712 ms, an article with a flat
# body 864 -> 624 ms, a comparison article 620 -> 476 ms; five pages with tables or
# chapters within +-25 ms. Deferring every chapter and the first blocks too made a
# page whose hero sits beside them slower (+268 ms), so the first screen stays out.
# In the flat body only paragraphs, headings and <pre> are deferred: a deferred list
# no longer lets its last item's margin collapse through it (+10 px per list).
# Only on pages that have one of these, so the rest keep their bytes.
LONG = (
    '<style data-critical-css-long>@supports (content-visibility:auto) and (contain-intrinsic-block-size:auto 300px)'
    '{@media screen{html:not(.cv-off) main .blog-grid>:nth-child(n+5):not(:focus-within),'
    'html:not(.cv-off) main .page-content__body>:is(p,h2,h3,h4,h5,h6,pre):nth-child(n+6):not(:focus-within),'
    'html:not(.cv-off) main .ce-chapter .table-scroll:not(:focus-within)'
    '{content-visibility:auto;contain-intrinsic-block-size:auto 300px}}}</style>\n'
)
LONG_ANY = re.compile(r'<style data-critical-css-long>[^<]*</style>\n')
LONG_HOME = re.compile(r'class="(?:[^"]*\s)?(?:blog-grid|page-content__body|table-scroll)(?:\s[^"]*)?"')


def _long(rest):
    start, end = rest.find('<main'), rest.rfind('</main>')
    return LONG if start >= 0 and LONG_HOME.search(rest[start:end]) else ''

# Preserve the current HTML of the December search comparisons and their
# paired English routes. Revisit when those comparisons have closed.
_DEFER_HOLD = frozenset({
    prefix + route for prefix in ('', 'en/') for route in (
        'obsidian/index.html', 'obsidian/getting-started/index.html',
        'obsidian/pricing/index.html', 'obsidian/what-is-vault/index.html',
        'blog/obsidian-voice-fastest-route.html',
    )
} | {'es/obsidian/what-is-vault/index.html'})
_CHAPTER = re.compile(r'class="(?:[^"]*\s)?(?:lp-section|ce-chapter)(?:\s[^"]*)?"')
_DETAILS = re.compile(r'<details(?:\s[^>]*)?>.*?</details\s*>', re.I | re.S)
_LINK = re.compile(r'<a\b[^>]*\shref\s*=', re.I)


def has_defer(source):
    return DEFER in source or _LINKED_DEFER in source


def defer_for(rest, route):
    """Keep the extra selector out of pages without linked disclosures in main."""
    start, end = rest.find('<main'), rest.rfind('</main>')
    if start < 0 or end <= start or route in _DEFER_HOLD:
        return DEFER
    # A disclosure in the table of contents before the chapters is unaffected.
    chapter = _CHAPTER.search(rest, start, end)
    if not chapter:
        return DEFER
    for item in _DETAILS.finditer(rest, chapter.end(), end):
        if _LINK.search(item[0]):
            return _LINKED_DEFER
    return DEFER


# With first-paint CSS inline, the head is 10-90 KB, so the browser finds a screenshot
# hero (the <picture> whose <img> has fetchpriority="high") only after most of the head
# has arrived. Ask for that same WebP right after <meta charset>. Pages that still load
# blocking stylesheets get nothing: there the image already starts early, and an earlier
# request would only compete with the CSS (lab: slower). Same file, same pixels.
# Only routes whose LCP is that image and where the lab showed a gain (CPU x4, 150 ms,
# 200 kB/s, 3 cold runs, -80 to -510 ms); on pages whose LCP is text, or whose head is
# short, the extra early request cost 40-90 ms, so they are left out.
HERO_PRELOAD = frozenset({
    'obsidian/compare/anytype/index.html',
    # Screenshot pages that gained first-paint CSS together with the preload
    # (cold -180 to -450 ms, warm -80 to -360 ms against blocking stylesheets).
    'en/obsidian/compare/anytype/index.html', 'ko/obsidian/compare/anytype/index.html',
    'zh-Hant/obsidian/compare/anytype/index.html',
    # The three Memos comparisons (lossless 49 KB hero; 756 -> 660, 764 -> 700 and
    # 764 -> 696 ms). All three also wait for their stylesheets (LATE_CSS), so the
    # preload no longer competes.
    'obsidian/compare/memos/index.html', 'zh/obsidian/compare/memos/index.html',
    'zh-Hant/obsidian/compare/memos/index.html',
})
HERO = re.compile(r'<picture><source type="image/webp" '
                  r'srcset="(/assets/img/[^"\s,<>]+\.webp(?: \d+w, /assets/img/[^"\s,<>]+\.webp \d+w)*)"'
                  r'(?: sizes="([^"<>]+)")?>'
                  r'<img\b[^>]*\bfetchpriority="high"')
# A hero that is a plain <img> (no <picture>, no srcset) on a listed route.
PLAIN_HERO = re.compile(r'<img\b(?![^>]*\bsrcset=)(?=[^>]*\bfetchpriority="high")[^>]*'
                        r'\bsrc="(/assets/[^"\s,<>]+\.webp)"[^>]*>')
CHARSET = re.compile(r'<meta charset="[^"<>]*"/?>\n?')
VIEWPORT = re.compile(r'<meta name="viewport" content="[^"<>]*"/?>\n?')
PRELOAD_ANY = re.compile(r'<link rel="preload" as="image" (?:href="[^"<>]*"|imagesrcset="[^"<>]*" imagesizes="[^"<>]*") '
                         r'type="image/webp" fetchpriority="high" data-critical-css-hero="">\n')


# On those screenshot pages the full stylesheets (60-70 KB compressed, already
# non-blocking) download in the same seconds as the hero WebP and share the line
# with it, so the image that is the LCP arrives late. On the routes below the
# stylesheets are asked for once that image has loaded (or failed, or after
# 2.5 s), each at its own cascade position: a text/plain placeholder stands where
# the async <link> stood and the script puts the same <link> right before it.
# The first screen is styled by the inline first-paint rules as before, and the
# finished page is the same. Without JavaScript the <noscript> copy applies.
# Lab (CPU x4, 150 ms, 200 kB/s, 5 cold runs): LCP -30 to -260 ms on the first 11
# routes and -240 to -300 ms on the three Memos comparisons. Ten more screenshot
# pages measured within +-30 ms and are left out. A hero may also be a plain <img>
# (no srcset): blog/obsidian-iphone-memo 900 -> 624 ms, first paint unchanged; with
# the hero preload added later it reached 548 ms (first paint +8 ms).
# Seven translated screenshot pages (ko and zh-Hant templates, en, ko and
# zh-Hant anytype, ko and zh daily notes) joined once their message runtime became
# deferred: the earlier parse otherwise let the stylesheets crowd out the hero
# (+30 to +330 ms). With both, LCP -16 to -68 ms and first paint about -260 ms.
LATE_CSS = frozenset({
    'obsidian/compare/anytype/index.html',
    'obsidian/compare/memos/index.html', 'zh/obsidian/compare/memos/index.html',
    'zh-Hant/obsidian/compare/memos/index.html',
    'en/obsidian/compare/anytype/index.html', 'ko/obsidian/compare/anytype/index.html',
    'zh-Hant/obsidian/compare/anytype/index.html',
    # Home: its AVIF hero (18 KB) shares the line with six async stylesheets
    # (production lab: requested at 530 ms, done at 1070 ms). Over local HTTP/2
    # with brotli, 9 cold runs: 788 -> 596 ms; keeping home-editorial.css as a
    # delivered link gained only 16 ms. The home checks (build_home.py,
    # verify_home.py, verify_production.cjs, section_control.mjs) count the
    # placeholder as the delivered stylesheet.
    'index.html',
})
# A late route whose hero is neither HERO nor PLAIN_HERO: the late loader goes
# right after this <picture>, whose <img> it waits for.
LATE_PICTURE = re.compile(r'<picture class="hero__photograph">')
LATE = (
    '<script data-critical-css-late>(function(){var d=document,g=0;function go(){if(g)return;g=1;'
    'd.querySelectorAll("script[data-critical-css-late-href]").forEach(function(s){var l=d.createElement("link");'
    'l.rel="stylesheet";l.media="print";l.onload=function(){l.media="all"};l.href=s.getAttribute("data-critical-css-late-href");'
    's.parentNode.insertBefore(l,s)})}var p=d.currentScript&&d.currentScript.previousElementSibling,i=p&&(p.tagName=="IMG"?p:p.querySelector("img"));'
    'if(i&&!i.complete){i.addEventListener("load",go);i.addEventListener("error",go);setTimeout(go,2500)}else go()})()</script>'
)
LATE_ANY = re.compile(r'<script data-critical-css-late>[^<]*</script>')
LATE_HOLDER = re.compile(r'<script type="text/plain" data-critical-css-late-href="(/[^"<>\s]+)"></script>')


def _late_holder(href):
    return f'<script type="text/plain" data-critical-css-late-href="{href}"></script>'


def _preload(srcset, sizes=None):
    # A responsive hero is preloaded by srcset and sizes, without href, so the
    # preload asks for the same file the <picture> will pick.
    where = f'imagesrcset="{srcset}" imagesizes="{sizes}"' if sizes else f'href="{srcset}"'
    return (f'<link rel="preload" as="image" {where} type="image/webp" '
            f'fetchpriority="high" data-critical-css-hero="">\n')


def _sha(data):
    return hashlib.sha256(data if isinstance(data, bytes) else data.encode('utf-8')).hexdigest()


def structure_tokens(html):
    """Tag, class and id names on the page (not prose), outside style/script/comments."""
    text = re.sub(r'<!--.*?-->', '', html, flags=re.S)
    text = re.sub(r'<(style|script)\b[^>]*>.*?</\1>', '', text, flags=re.S | re.I)
    tokens = {'tag:' + t.lower() for t in re.findall(r'<([A-Za-z][A-Za-z0-9-]*)', text)}
    for value in re.findall(r'\sclass="([^"]*)"', text):
        tokens.update('class:' + c for c in value.split())
    tokens.update('id:' + v for v in re.findall(r'\sid="([^"]*)"', text))
    return tokens


def tokens_digest(html):
    return _sha('\n'.join(sorted(structure_tokens(html))))


def canonical(source, route, root=ROOT):
    """The page a person edits: every delivery layer removed, the last one added first.

    Blocks of a search-CSS profile stay: search_css_profiles.normalize restores those.
    """
    source = page_css_inline.restore(source)
    source = note_flight.normalize(source, route)
    source = install_path.normalize(source, route)
    return normalize(source, route, root)


def normalize(source, route=None, root=ROOT):
    """Remove this module's layer: canonical blocking links again. Works for any route, listed or not."""
    if ATTR not in source:
        return source
    source = FRAGMENT_ANY.sub('', source, count=1)
    source = DEFER_ANY.sub('', source, count=1)
    source = LONG_ANY.sub('', source, count=1)
    source = PRELOAD_ANY.sub('', source, count=1)
    source = LATE_ANY.sub('', source, count=1)
    source = LATE_HOLDER.sub(lambda m: f'<link rel="stylesheet" href="{m[1]}" media="print" onload="this.media=\'all\'">', source)
    source = RENDERED.sub(lambda m: m[2], source)
    if ATTR in source:
        raise ValueError(f'{route}: modified first-paint CSS block; restore it or regenerate')
    return source


def _entries(route, source, root):
    entry = first_paint(root).get(route)
    if not entry or entry.get('tokens_sha256') != tokens_digest(source):
        return
    head = source.split('</head>', 1)[0]
    for sheet in entry['sheets']:
        css_path = root / sheet['source']
        if not css_path.is_file() or _sha(css_path.read_bytes()) != sheet['source_sha256']:
            continue
        crit_path = root / sheet['critical']
        if not crit_path.is_file():
            continue
        crit = crit_path.read_text(encoding='utf-8')
        if _sha(crit) != sheet['critical_sha256'] or '<' in crit or not crit.strip():
            continue
        # Some pages write the link self-closing ("/>") or with href first; the noscript copy
        # keeps the page's own tag, so normalize() restores the page byte for byte.
        href = f'/{sheet["source"]}?v={sheet["source_sha256"][:10]}'
        forms = [f'<link rel="stylesheet" href="{href}"', f'<link href="{href}" rel="stylesheet"']
        found = [f + end for f in forms for end in ('>', '/>')
                 if head.count(f + end) == 1 and source.count(f + end) == 1]
        if len(found) != 1 or sum(source.count(f) for f in forms) != 1:
            continue
        yield sheet, href, found[0], crit


def apply(source, route, root=ROOT):
    """Insert reviewed first-paint CSS where it is still current; otherwise leave canonical."""
    source = normalize(source, route, root)
    for sheet, href, tag, crit in list(_entries(route, source, root)):
        name = Path(sheet['source']).name
        rendered = (f'<style {ATTR}="{name}">\n{crit.strip()}\n</style>\n'
                    f'<link rel="stylesheet" href="{href}" media="print" onload="this.media=\'all\'">'
                    f'<noscript>{tag}</noscript>')
        source = source.replace(tag, rendered, 1)
    if ATTR in source:
        head, rest = source.split('</head>', 1)
        hero = HERO.search(rest)
        plain = PLAIN_HERO.search(rest)
        if plain and (not hero or plain.start() < hero.start()):
            hero = None
        else:
            plain = None
        # imagesizes is evaluated where the preload is parsed, so a responsive hero is
        # preloaded after the viewport tag; before it a phone still has the 980 px
        # default layout width and would fetch the wide file as well as the narrow one.
        anchor = VIEWPORT.search(head) if hero and hero[2] else CHARSET.search(head)
        if hero and anchor and route in HERO_PRELOAD:
            head = head[:anchor.end()] + _preload(hero[1], hero[2]) + head[anchor.end():]
        charset = CHARSET.search(head)
        if plain and charset and route in HERO_PRELOAD:
            head = head[:charset.end()] + _preload(plain[1]) + head[charset.end():]
        # The late loader goes right after the hero's <picture> (or its <img>).
        picture_end = rest.find('</picture>', hero.end()) if hero else -1
        cut = plain.end() if plain else picture_end + len('</picture>') if picture_end >= 0 else -1
        other = LATE_PICTURE.search(rest) if cut < 0 and route in LATE_CSS else None
        if other and rest.find('</picture>', other.end()) >= 0:
            cut = rest.find('</picture>', other.end()) + len('</picture>')
        if cut >= 0 and route in LATE_CSS:
            head = re.sub(r'<link rel="stylesheet" href="(/[^"<>\s]+)" media="print" onload="this\.media=\'all\'">',
                          lambda m: _late_holder(m[1]), head)
            rest = rest[:cut] + LATE + rest[cut:]
        source = head + _long(rest) + FRAGMENT + defer_for(rest, route) + '</head>' + rest
    return source


def structure(routes, root=ROOT):
    """{route: canonical page and the digest critical-css.json stores}, for scripts/perf/critical_css.cjs."""
    pages = {}
    for route in routes:
        html = canonical((root / route).read_text(encoding='utf-8'), route, root)
        pages[route] = {'html': html, 'tokens_sha256': tokens_digest(html)}
    return pages


def report(root=ROOT):
    """Routes whose first-paint CSS is listed but not (fully) active on disk."""
    stale = []
    for route, entry in sorted(first_paint(root).items()):
        path = root / route
        if not path.is_file():
            stale.append((route, 'missing page'))
            continue
        html = path.read_text(encoding='utf-8')
        active = html.count(f'{ATTR}=')
        if active != len(entry['sheets']):
            changed = entry.get('tokens_sha256') != tokens_digest(canonical(html, route, root))
            why = 'page structure changed' if changed else 'stylesheet changed'
            stale.append((route, f'{active}/{len(entry["sheets"])} active ({why})'))
    return stale


def main(args):
    if args[:1] == ['--structure'] and args[1:]:
        json.dump(structure(args[1:]), sys.stdout)
        return
    if args != ['--report']:
        raise SystemExit('usage: critical_css.py --report | --structure ROUTE.html ...')
    rows = report()
    for route, why in rows:
        print(f'{route}: {why}')
    print(f'First-paint CSS: {len(first_paint(ROOT))} routes, {len(rows)} not fully active')


if __name__ == '__main__':
    main(sys.argv[1:])
