#!/usr/bin/env python3
"""Maintain the shared site chrome without rewriting page content.

Run --write after adding pages, or --check in CI. Page links, analytics
identities and footer link groups remain intact. Language navigation is
generated from the same translation registry as the SEO alternates.
Name pages to limit the run to them (each page depends only on itself and on shared files).
"""
from pathlib import Path
from html import escape
import shared_parts
from site_build_lib.assets import asset_url
from site_build_lib.html_text import SourceParser
from site_navigation_labels import label_for
import hashlib
import re
from site_locales import language_menu, LABELS, NAMES, CHROME, UI, unprefixed_file
from i18n_config import TOP_CLUSTER

ROOT = Path(__file__).resolve().parent.parent
LEGACY_NAV_HASHES = {'819e1ccab4904eec4087983fd8c627ae6697a5c4d8be7e37e51d2a832d2b5d47', '6964d51af27f64b1c9e550081764a9b45be93aaf11c65c0090452fef09dcbe1b', 'e0b42976d9f50f5556a7e736778a8045cdb4c51e1d23da48f990775143aac214', 'fbee48f90f2ab147491909454cbbf56a7af5ce4b02d05f006f53cb13ada361ed', '1378be4ab4d6fdfd34e55913673b57ff15f255d7b293652df1fb852048d26681'}
CSS = "assets/css/site-chrome.css"
MEMO_INBOX_HEADER = "assets/css/memo-inbox-header.css"
MEMO_INBOX_HEADER_JS = "js/memo-inbox-header.js"
JS = "js/site-chrome.js"

class Enough(Exception):
    """The element that was asked for is closed: the rest of the page is not needed."""

class Elements(SourceParser):
    """.elements: (tag, attributes, start, start of its content, end) in the order in which they close.

    until(element): read no further than the first element for which it is true.
    """
    def __init__(self, source, until=lambda element: False):
        super().__init__(source)
        self.stack, self.elements, self.until = [], [], until
        try: self.feed(source)
        except Enough: pass
    def handle_starttag(self, tag, attrs):
        if tag in {"html", "head", "body", "nav", "header", "footer", "a", "button", "script", "ul", "div", "details"}:
            start = self.position()
            self.stack.append((tag, dict(attrs), start, start+len(self.get_starttag_text())))
    def handle_endtag(self, tag):
        for i in range(len(self.stack)-1, -1, -1):
            if self.stack[i][0] == tag:
                self.elements.append((*self.stack.pop(i), self.position()+len(tag)+3))
                if self.until(self.elements[-1]): raise Enough
                break

def has(el, cls): return cls in el[1].get("class", "").split()
def asset(path):
    return asset_url(ROOT, path)
def without(source, tag):
    """The source without the tags that match, and without the white space before each."""
    # A pattern that itself began with the white space would be tried at every character of the page.
    kept, end = [], 0
    for match in re.finditer(tag, source):
        kept.append(source[end:match.start()].rstrip())
        end = match.end()
    return ''.join(kept) + source[end:]
def brand(home, locale, footer=False):
    name = "シンプルメモ" if locale == "ja" else "Simple Memo"
    sub = CHROME[locale][0]
    size = 48 if footer else 36
    # HTMLParser hands transform() the decoded logo href; re-encode it so an
    # existing `&quot;` cannot close the attribute when written back.
    return f'<a class="site-brand" href="{escape(home, quote=True)}"><img src="/assets/img/app-icon-56.png" width="{size}" height="{size}" alt="" loading="{"lazy" if footer else "eager"}"><span><small>{sub}</small><strong>{name}</strong></span></a>'
def intro(home, locale):
    _, heading, copy, _ = CHROME[locale]
    return f'<div class="site-footer-intro" lang="{locale}" dir="{"rtl" if locale == "ar" else "ltr"}">{brand(home,locale,True)}<div><p class="site-footer-title">{heading}</p><p class="site-footer-description">{copy}</p></div></div>'

def before_close(source, tag, snippet):
    element=next(e for e in Elements(source, until=lambda e: e[0]==tag).elements if e[0]==tag)
    pos=element[4]-len(tag)-3
    return source[:pos].rstrip()+"\n"+snippet+"\n"+source[pos:]

def sync_languages(source, rel, locale):
    if locale not in LABELS: raise ValueError(f"Unknown page language: {rel}")
    snippet = language_menu(rel, locale)
    els = Elements(source, until=lambda e: "data-site-header" in e[1]).elements
    header = next((e for e in els if "data-site-header" in e[1]), None)
    if header is None:
        # Utility routes get the same language navigation without changing
        # their forms, note storage, app links, or verification parameters.
        old = next((e for e in els if e[0] == "header"), None)
        if old:
            inside = source[old[3]:old[4]-9]
            new = '<header data-site-header=""><div class="site-language-utility">'+inside+snippet+'</div></header>'
            return source[:old[2]] + new + source[old[4]:]
        body = next(e for e in els if e[0] == "body")
        home = dict(TOP_CLUSTER)[locale]
        new = '<header data-site-header=""><div class="site-language-utility">'+brand(home,locale)+snippet+'</div></header>'
        return source[:body[3]]+new+source[body[3]:]
    controls = sorted((e for e in els if header[2]<e[2]<header[4] and any(has(e,c) for c in ("site-languages","lang-dropdown","lang-switcher","languages"))),key=lambda e:e[2])
    # Replace only the outer control, not its descendants.
    controls = [e for e in controls if not any(p[2]<e[2]<p[4] for p in controls)]
    if controls:
        for index, e in reversed(list(enumerate(controls))):
            source = source[:e[2]] + (snippet if index == 0 else "") + source[e[4]:]
        return source
    actions = next((e for e in els if header[2]<e[2]<header[4] and has(e,"global-nav__actions")), None)
    if actions: pos = actions[3]
    else:
        row = next((e for e in sorted(els,key=lambda e:e[2]) if header[2]<e[2]<header[4] and (has(e,"global-nav__inner") or e[0] in ("nav","div"))),None)
        pos = row[4]-len(row[0])-3 if row else header[4]-len(header[0])-3
    return source[:pos] + snippet + source[pos:]

def editorial_language_menu(rel, locale, available=None):
    # Include the visible label in its accessible name (WCAG 2.5.3). The
    # editorial translation generator also calls this after link localization.
    snippet = language_menu(rel, locale, available)
    return snippet.replace('<summary aria-label="',
                           f'<summary aria-label="{escape(NAMES[locale][0], quote=True)} · ', 1)


def editorial_chrome(source, rel):
    """Keep the authored editorial chrome, with the same registry-backed languages.

    This profile has an always-visible navigation and native details, so it does
    not load the hamburger controller or inject a second footer brand. It is an
    explicit contract for the reviewed landing/article family, not a skip flag.
    """
    base = unprefixed_file(rel)
    if not (rel == "index.html" or base == "blog/obsidian-voice-input.html"):
        raise ValueError(f"Editorial chrome is not registered for {rel}")
    for kind in ("bootstrap", "quick", "intro"):
        source = re.sub(r'<!-- site-chrome:'+kind+r' -->.*?<!-- /site-chrome:'+kind+r' -->', '', source, flags=re.S)
    source = without(source, r'<link rel="stylesheet" href="/assets/css/site-chrome.css[^"]*">')
    source = without(source, r'<script src="/js/site-chrome.js[^"]*"[^>]*></script>')
    els = Elements(source).elements
    headers = [e for e in els if e[0] == "header" and ("data-site-header" in e[1] or has(e, "header"))]
    footers = [e for e in els if e[0] == "footer"]
    if len(headers) != 1 or len(footers) != 1:
        raise ValueError(f"{rel}: editorial chrome requires one header and footer")
    header, footer = headers[0], footers[0]
    if not any(e[0] == "nav" and header[2] < e[2] < header[4] for e in els):
        raise ValueError(f"{rel}: editorial header needs visible navigation")
    for element, marker in sorted(((header, "data-site-header"), (footer, "data-site-footer")), key=lambda item: item[0][2], reverse=True):
        if marker not in element[1]:
            opening = source[element[2]:element[3]][:-1] + f' {marker}="">'
            source = source[:element[2]] + opening + source[element[3]:]
    # The editorial header's language control belongs between navigation and
    # its CTA, not inside the tight always-visible mobile navigation row.
    els = Elements(source).elements
    header = next(e for e in els if "data-site-header" in e[1])
    existing = [e for e in els if header[2] < e[2] < header[4] and has(e, "site-languages")]
    for element in sorted(existing, key=lambda e: e[2], reverse=True):
        source = source[:element[2]] + source[element[4]:]
    els = Elements(source).elements
    header = next(e for e in els if "data-site-header" in e[1])
    locale = next(e for e in els if e[0] == "html")[1].get("lang", "ja")
    cta = next((e for e in els if e[0] == "a" and header[2] < e[2] < header[4] and has(e, "header-cta")), None)
    pos = cta[2] if cta else header[4] - len(header[0]) - 3
    # The accessible name must include the visible locale abbreviation (WCAG
    # 2.5.3), so voice-control users can activate the label they actually see.
    # Scope this correction to the editorial family; legacy output is stable.
    return source[:pos] + editorial_language_menu(rel, locale) + source[pos:]


def transform(source, rel):
    if rel.startswith(("fixtures/", "admin/", "docs/")): return source
    body = next((e for e in Elements(source).elements if e[0] == "body"), None) if "sm-editorial" in source else None
    if body and has(body, "sm-editorial"):
        return editorial_chrome(source, rel)
    base_rel = unprefixed_file(rel)
    source = without(source, r'<link rel="stylesheet" href="/assets/css/memo-inbox-header.css(?:\?v=[a-f0-9]{10})?">')
    source = without(source, r'<script src="/js/memo-inbox-header.js(?:\?v=[a-f0-9]{10})?" defer></script>')
    utility = base_rel in ("404.html", "compose.html", "verify.html", "memo-inbox/index.html", "memo-inbox/guide.html")
    # Rebuild managed pieces so later design updates have one source of truth.
    source = re.sub(r'<!-- site-chrome:bootstrap -->.*?<!-- /site-chrome:bootstrap -->', '', source, flags=re.S)
    source = re.sub(r'<!-- site-chrome:quick -->.*?<!-- /site-chrome:quick -->', '', source, flags=re.S)
    source = re.sub(r'<!-- site-chrome:intro -->.*?<!-- /site-chrome:intro -->', '', source, flags=re.S)
    source = without(source, r'<link rel="stylesheet" href="/assets/css/site-chrome.css[^"]*">')
    source = without(source, r'<script src="/js/site-chrome.js[^"]*"[^>]*></script>')
    els = Elements(source).elements
    nav = next((e for e in els if has(e,"global-nav")), None)
    header = nav or next((e for e in els if e[0]=="header" and (has(e,"resource-nav") or base_rel.startswith("obsidian/") or (utility and not base_rel.startswith('memo-inbox/')))), None)
    footer = None if utility else next((e for e in els if e[0]=="footer"),None)
    if not header and not footer and not utility: return source
    locale = next(e for e in els if e[0]=="html")[1].get("lang", "ja")
    ja = locale == "ja"
    home = dict(TOP_CLUSTER)[locale]
    # Update reviewed link labels before deriving quick links from the menu.
    label_changes=[]
    for element in els:
        if element[0] != "a" or not any(region and region[2] < element[2] < region[4] for region in (header, footer)):
            continue
        if any(has(element, cls) for cls in ("global-nav__logo", "resource-brand", "site-brand", "brand")):
            continue
        label=escape(label_for(element[1].get("href", ""), locale) or "")
        if label and "data-cta-placement" not in element[1] and "data-site-locale" not in element[1] and source[element[3]:element[4]-4]!=label:
            label_changes.append((element[3], element[4]-4, label))
    if label_changes:
        for start,end,value in sorted(label_changes,reverse=True): source=source[:start]+value+source[end:]
        els=Elements(source).elements
        nav=next((e for e in els if has(e,"global-nav")),None)
        header=nav or next((e for e in els if e[0]=="header" and (has(e,"resource-nav") or base_rel.startswith("obsidian/") or (utility and not base_rel.startswith('memo-inbox/')))),None)
        footer=None if utility else next((e for e in els if e[0]=="footer"),None)
    changes=[]
    if header:
        changes.append((header[2],header[3],re.sub(r' data-site-header=""','',source[header[2]:header[3]])[:-1]+' data-site-header="">'))
        logo = next((e for e in els if e[0]=="a" and header[2]<e[2]<header[4] and (has(e,"global-nav__logo") or has(e,"resource-brand") or has(e,"brand") or has(e,"site-brand"))),None)
        if not logo and not nav:
            logo=next((e for e in sorted(els,key=lambda e:e[2]) if e[0]=="a" and header[2]<e[2]<header[4]),None)
        if logo:
            home=logo[1].get("href",home)
            # Keep the legacy selector for existing layout hooks.
            cls='global-nav__logo site-brand' if nav else 'site-brand'
            changes.append((logo[2],logo[4],brand(home,locale).replace('class="site-brand"',f'class="{cls}"')))
        if locale not in ("ja", "en"):
            for e in els:
                if header[2]<e[2]<header[4] and has(e,"global-nav__cta"):
                    changes.append((e[3],e[4]-len(e[0])-3,CHROME[locale][3]))
    if nav:
        menu = next((e for e in els if e[1].get("id")=="navLinks"),None)
        toggle = next((e for e in els if has(e,"global-nav__hamburger")),None)
        if menu and toggle:
            label=UI[locale][0]
            links=[e for e in els if e[0]=="a" and menu[2]<e[2]<menu[4] and "data-cta-placement" not in e[1]][:3]
            quick=''.join(source[e[2]:e[4]] for e in sorted(links,key=lambda e:e[2]))
            changes.append((menu[2],menu[2],f'<!-- site-chrome:quick --><div class="site-quick-links">{quick}</div><!-- /site-chrome:quick -->'))
            changes.append((toggle[2],toggle[4],f'<button type="button" class="global-nav__hamburger" aria-controls="navLinks" aria-expanded="false" aria-label="{label}"><span>{label}</span><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 8h16"/><path d="M4 16h16"/></svg></button>'))
            # These legacy scripts contain only the old navigation handler.
            for e in els:
                if e[0]=="script" and "src" not in e[1]:
                    code=source[e[3]:e[4]-9]
                    if hashlib.sha256(code.encode()).hexdigest() in LEGACY_NAV_HASHES:
                        start=source.rfind("\n",0,e[2])+1
                        if source[start:e[2]].strip(): start=e[2]
                        changes.append((start,e[4],""))
                    elif "navLinks" in code or "global-nav__hamburger" in code:
                        raise ValueError(f"Unrecognized navigation script in {rel}; review it before replacing the handler")
    if footer:
        changes.append((footer[2],footer[3],re.sub(r' data-site-footer=""','',source[footer[2]:footer[3]])[:-1]+' data-site-footer="">'))
        for e in els:
            if (has(e,"capture-footer-brand") or has(e,"lpr-footer-brand")) and footer[2]<e[2]<footer[4]: changes.append((e[2],e[4],""))
        changes.append((footer[3],footer[3],'<!-- site-chrome:intro -->'+intro(home,locale)+'<!-- /site-chrome:intro -->'))
    for start,end,value in sorted(changes,reverse=True): source=source[:start]+value+source[end:]
    source = sync_languages(source, rel, locale)
    assets=f'<link rel="stylesheet" href="{asset(CSS)}">'
    if base_rel == "memo-inbox/index.html":
        assets += f'\n<link rel="stylesheet" href="{asset(MEMO_INBOX_HEADER)}">'
    if header or utility:
        bootstrap="<!-- site-chrome:bootstrap --><script>document.documentElement.classList.add('site-chrome-js');</script><!-- /site-chrome:bootstrap -->"
        fallback="document.documentElement.classList.remove('site-chrome-js')"
        assets=bootstrap+"\n"+assets+f'\n<script src="{asset(JS)}" defer onerror="{fallback}"></script>'
    if base_rel == "memo-inbox/index.html":
        assets += f'\n<script src="{asset(MEMO_INBOX_HEADER_JS)}" defer></script>'
    source=before_close(source,"head",assets)
    return source

def selftest():
    import unittest
    class ChromeTests(unittest.TestCase):
        def fixture(self):
            return '''<html lang="ja"><head><title>Test</title><script type="application/ld+json">{"x":1}</script></head><body><nav class="global-nav"><a class="global-nav__logo" href="/">Old</a><ul id="navLinks"><li><a href="/guides/">Guide</a></li><li class="nav-cta-mobile"><a href="https://apps.apple.com/?ct=original&amp;ppid=original" data-cta-placement="nav">Get</a></li></ul><button class="global-nav__hamburger" onclick="old()">Menu</button></nav><main><h1>Content</h1><details><summary>Question</summary>Answer</details></main><footer class="footer"><nav><a href="/privacy">Privacy</a></nav></footer><script>
  // Close mobile nav when clicking a link
  document.querySelectorAll('#navLinks a').forEach(function(a){
    a.addEventListener('click', function(){ document.getElementById('navLinks').classList.remove('open'); });
  });
  </script></body></html>'''
        def test_idempotence(self):
            once=transform(self.fixture(),"index.html")
            self.assertEqual(once,transform(once,"index.html"))
        def test_reading_no_further_than_needed_finds_the_same_elements(self):
            page=transform(self.fixture(),"index.html"); all_elements=Elements(page).elements
            for wanted in (lambda e: e[0]=="head", lambda e: "data-site-header" in e[1]):
                last=next(i for i,e in enumerate(all_elements) if wanted(e))
                self.assertLess(last,len(all_elements)-1)
                self.assertEqual(Elements(page,until=wanted).elements,all_elements[:last+1])
            self.assertEqual(Elements(page,until=lambda e: e[0]=="table").elements,all_elements)
        def test_a_current_page_is_read_to_its_end_once(self):
            from unittest.mock import patch
            page=transform(self.fixture(),"index.html")
            with patch(__name__+'.Elements',side_effect=Elements) as read:
                self.assertEqual(transform(page,"index.html"),page)
            self.assertEqual(sum('until' not in call.kwargs for call in read.call_args_list),1)
        def test_a_managed_tag_leaves_with_the_white_space_before_it(self):
            tag=r'<link href="/a.css[^"]*">'
            for before in ('<p> \n\t<link href="/a.css?v=1">\n<b>',' \u3000\x1f<link href="/a.css"><link href="/a.css?"> \n',' <link href="/b.css"> ','<link href="/a.css"','<link href="/a.css">  x  <link href="/a.css">',''):
                self.assertEqual(without(before,tag),re.sub(r'\s*'+tag,'',before))
            self.assertEqual(without('<p> \n<link href="/a.css">\n<b>',tag),'<p>\n<b>')
        def test_logo_href_is_escaped(self):
            # The parser decodes attribute values, so the existing logo href
            # must be re-encoded in both the header logo and the footer intro.
            before=self.fixture().replace('<a class="global-nav__logo" href="/">','<a class="global-nav__logo" href="/&quot; onmouseover=&quot;x">')
            after=transform(before,"index.html")
            self.assertNotIn(' onmouseover="x"',after)
            self.assertEqual(after.count('href="/&quot; onmouseover=&quot;x"'),2)
            self.assertEqual(after,transform(after,"index.html"))
        def test_comment_is_not_a_head_close(self):
            before=self.fixture().replace('<title>', '<!-- insert before </head> -->\n<title>')
            after=transform(before,"index.html")
            self.assertIn('<!-- insert before </head> -->',after)
            self.assertEqual(after.count('<link rel="stylesheet"'),1)
            self.assertTrue(after.index('/assets/css/site-chrome.css') > after.index('</script>'))
        def test_content_and_tracking(self):
            before=self.fixture(); after=transform(before,"index.html")
            for pattern in [r'<main>.*?</main>',r'<script type="application/ld\+json">.*?</script>',r'<a href="https://apps.apple.com/.*?</a>']:
                self.assertEqual(re.findall(pattern,before),re.findall(pattern,after))
            self.assertIn('<a href="/privacy">プライバシー</a>',after)
        def test_legacy_script_replaced(self):
            after=transform(self.fixture(),"index.html")
            self.assertNotIn('onclick="old()"',after)
            self.assertNotIn("document.querySelectorAll",after)
            self.assertEqual(after.count('/js/site-chrome.js?'),1)
        def test_nested_nav_and_footer(self):
            after=transform(self.fixture(),"index.html")
            self.assertEqual(after.count('data-site-footer=""'),1)
            self.assertEqual(after.count('site-chrome:intro -->'),2)
        def test_locale_and_excluded_app(self):
            before=self.fixture()
            self.assertEqual(before,transform(before,"fixtures/index.html"))
            en=transform(before.replace('lang="ja"','lang="en"'),"en/index.html")
            self.assertIn('A small note. A next step.',en)
            self.assertNotIn('思いついたこと',en)
        def test_language_pairs_and_homes(self):
            from unittest.mock import patch
            with patch('site_locales.alternates_for', return_value={'ja':'/guides/','en':'/en/guides/'}):
                after=transform(self.fixture(),"guides/index.html")
            self.assertIn('href="/en/guides/" hreflang="en"',after)
            self.assertIn('他の言語のトップページ',after)
            self.assertIn('href="/ar/" hreflang="ar"',after)
            self.assertNotIn('data-lang="ar"',after)
        def test_untranslated_page_does_not_invent_pair(self):
            from unittest.mock import patch
            with patch('site_locales.alternates_for', return_value={'ja':'/blog/business-memo-kakikata'}):
                after=transform(self.fixture(),"blog/business-memo-kakikata.html")
            self.assertNotIn('/en/blog/business-memo-kakikata',after)
            self.assertIn('href="/en/" hreflang="en"',after)
        def test_language_control_replaced_once(self):
            before=self.fixture().replace('<ul id=', '<div class="lang-switcher"><button data-lang-btn="ja">JA</button><button data-lang-btn="en">EN</button></div><ul id=')
            after=transform(before,"index.html")
            self.assertEqual(after.count('<details class="site-languages">'),1)
            self.assertNotIn('data-lang-btn',after)
            self.assertEqual(after,transform(after,"index.html"))
        def editorial_fixture(self):
            return '<html lang="ja"><head><script type="application/ld+json">{"x":1}</script></head><body class="sm-editorial"><header class="header"><a class="brand" href="/">Authored brand</a><nav aria-label="Main"><a href="#how">How</a></nav></header><main><h1>Original heading</h1></main><footer><nav><a href="/privacy">Privacy</a></nav></footer><script src="/js/app-store-tracking.js"></script></body></html>'
        def test_editorial_chrome_keeps_authored_layout_and_tracking(self):
            before=self.editorial_fixture(); after=transform(before,"index.html")
            self.assertEqual(after,transform(after,"index.html"))
            self.assertIn('Authored brand',after)
            self.assertIn('<h1>Original heading</h1>',after)
            self.assertIn('/js/app-store-tracking.js',after)
            self.assertEqual(after.count('<details class="site-languages">'),1)
            self.assertNotIn('site-chrome.js',after)
            self.assertNotIn('site-chrome.css',after)
            self.assertNotIn('site-footer-intro',after)
        def test_editorial_article_headers_are_not_global_headers(self):
            before=self.editorial_fixture().replace('<h1>Original heading</h1>', '<header><h1>Original heading</h1></header><article><header>Card title</header></article>')
            after=transform(before,'blog/obsidian-voice-input.html')
            self.assertEqual(after.count('data-site-header=""'),1)
            self.assertIn('<article><header>Card title</header></article>',after)
        def test_editorial_language_is_outside_primary_navigation(self):
            before=self.editorial_fixture().replace('</header>', '<a class="header-cta" href="https://apps.apple.com/app">Download</a></header>')
            after=transform(before,'index.html')
            self.assertLess(after.index('</nav>'),after.index('<details class="site-languages">'))
            self.assertLess(after.index('<details class="site-languages">'),after.index('<a class="header-cta"'))
        def test_editorial_language_accessible_name_contains_visible_label(self):
            for locale in ("ja", "en", "zh-Hans", "ar"):
                with self.subTest(locale=locale):
                    before=self.editorial_fixture().replace('lang="ja"',f'lang="{locale}"')
                    rel=dict(TOP_CLUSTER)[locale].lstrip("/")+"blog/obsidian-voice-input.html"
                    after=transform(before,rel)
                    code,name=NAMES[locale]
                    self.assertIn(f'<summary aria-label="{code} · {name} · ',after)
                    self.assertEqual(after,transform(after,rel))
        def test_legacy_language_label_is_unchanged(self):
            after=transform(self.fixture().replace('lang="ja"','lang="en"'),"en/index.html")
            self.assertIn('<summary aria-label="English · ',after)
            self.assertNotIn('<summary aria-label="EN · English · ',after)
        def test_editorial_chrome_is_scoped(self):
            with self.assertRaisesRegex(ValueError,'not registered'):
                transform(self.editorial_fixture(),'other/index.html')
        def test_editorial_chrome_rejects_missing_navigation(self):
            before=self.editorial_fixture().replace('<nav aria-label="Main"><a href="#how">How</a></nav>','')
            with self.assertRaisesRegex(ValueError,'visible navigation'):
                transform(before,'index.html')
        def test_editorial_chrome_repairs_missing_language_control(self):
            after=transform(self.editorial_fixture(),'blog/obsidian-voice-input.html')
            self.assertIn('hreflang="en"',after)
            self.assertIn('data-site-header=""',after)
            self.assertIn('data-site-footer=""',after)
        def test_utility_preserves_app(self):
            before='<html lang="en"><head></head><body><header><a href="/memo-inbox/">Memo Inbox</a></header><main><input id="note"><button id="save">Save</button></main></body></html>'
            after=transform(before,"memo-inbox/index.html")
            self.assertIn('<main><input id="note"><button id="save">Save</button></main>',after)
            self.assertIn('Memo Inbox</a>',after)
            self.assertEqual(after.count(asset(MEMO_INBOX_HEADER)),1)
            self.assertNotIn(asset(MEMO_INBOX_HEADER),transform(before,"memo-inbox/guide.html"))
            self.assertEqual(after.count(asset(MEMO_INBOX_HEADER_JS)),1)
            self.assertNotIn(asset(MEMO_INBOX_HEADER_JS),transform(before,"memo-inbox/guide.html"))
            self.assertEqual(after,transform(after,"memo-inbox/index.html"))
        def test_current_language_does_not_reload_utility(self):
            from site_locales import language_menu
            menu=language_menu("verify.html","ja")
            self.assertIn('<span class="site-language-current" data-site-locale="ja" aria-current="page">',menu)
            self.assertNotIn('href="/verify"',menu)
        def test_unrelated_script_kept(self):
            before=self.fixture().replace('</script></body>', 'window.paymentFormReady = true;</script></body>')
            with self.assertRaisesRegex(ValueError, 'Unrecognized navigation script'):
                transform(before,"index.html")
    return 0 if unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(ChromeTests)).wasSuccessful() else 1

def main():
    args = shared_parts.options(__doc__)
    if args.selftest: return selftest()
    changed = list(shared_parts.outdated(transform, args))
    if args.write:
        for rel, new in changed: (ROOT/rel).write_text(new)
    return shared_parts.report("Shared chrome", [rel for rel, _ in changed], args)

if __name__=="__main__": raise SystemExit(main())
