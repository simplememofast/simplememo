"""Point the addresses in a translated page at the right place.

Links to a page of this site go to the same page in the target language, other
relative addresses become absolute, and everything outside the site is kept.
"""
import html
import json
import re
from urllib.parse import parse_qs, urljoin, urlsplit, urlunsplit
from localization_registry import ROOT, page_url, localized_fragment

SITE = 'https://simplememofast.com'
CONSTANTS = json.loads((ROOT / 'data/site-constants.json').read_text())
OG_LOCALES = {'ja': 'ja_JP', 'en': 'en_US', 'zh-Hans': 'zh_CN',
              'zh-Hant': 'zh_TW', 'ko': 'ko_KR', 'es': 'es_ES',
              'pt-BR': 'pt_BR', 'id': 'id_ID', 'ar': 'ar_SA', 'tr': 'tr_TR'}


# How each help centre spells the site's languages in its addresses.
# Checked 2026-12-22: every Japanese help page linked from this site (27 Apple
# articles and guides, 6 Google answers, 3 Obsidian Help pages) also opens in
# all nine other languages.
APPLE_HELP = {'en': '', **{locale: '/' + code.replace('_', '-').lower()
                           for locale, code in OG_LOCALES.items() if locale != 'en'}}
GOOGLE_HELP = {'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW'}
OBSIDIAN_HELP = {'en': '', 'zh-Hans': '/zh', 'zh-Hant': '/zh-TW'}


def _codes(names):
    """{'en': 'en-us', …} from the nine translated languages' codes, '-' where there is none."""
    order = ('en', 'ko', 'zh-Hans', 'zh-Hant', 'es', 'pt-BR', 'id', 'ar', 'tr')
    return {locale: name for locale, name in zip(order, names.split()) if name != '-'}


# Other publishers: the Japanese part at the start of the path, its pattern in
# the other languages, and the code of each language the publisher offers. A
# language that is not offered opens the English page.
# Checked 2026-12-23 by opening all 334 addresses this table makes from the
# Japanese pages linked here. 323 opened in the language named; Microsoft
# stopped answering before its last 11 (two Sticky Notes articles), after 61
# others there had opened.
CLAUDE = _codes('en ko zh-CN zh-TW es pt id - -')
HELP_CENTRES = {
    'obsidian.md': ('/ja/', '/{}/', _codes('- ko zh - es pt-BR - ar -')),
    'claude.com': ('/ja/', '/{}/', _codes('- ko - - es - - - -')),
    'code.claude.com': ('/docs/ja/', '/docs/{}/', CLAUDE),
    'support.claude.com': ('/ja/', '/{}/', CLAUDE),
    'docs.github.com': ('/ja/', '/{}/', _codes('en ko zh zh es pt - - -')),
    'help.dropbox.com': ('/ja-jp/', '/{}/', _codes('- ko-kr zh-cn zh-tw es-es pt-br id-id - -')),
    'support.microsoft.com': ('/ja-jp/', '/{}/', _codes('en-us ko-kr zh-cn zh-tw es-es pt-br id-id ar-sa tr-tr')),
    'www.notion.com': ('/ja/', '/{}/', _codes('- ko zh-cn zh-tw es pt id ar -')),
    'help.getupnote.com': ('/ja/', '/{}/', _codes('- ko - - - - - - -')),
    'www.craft.do': ('/ja/', '/{}/', _codes('- ko - zh-TW es - - - -')),
    'support.craft.do': ('/ja/', '/{}/', _codes('en ko - - es - - - -')),
    'evernote.com': ('/ja-jp/', '/{}/', _codes('- ko-kr - - es-es pt-br - - -')),
    'help.openai.com': ('/ja-jp/', '/{}/', _codes('en ko-kr zh-hans-cn zh-hant es-es pt-br id-id ar tr-tr')),
    'nodejs.org': ('/ja/', '/{}/', _codes('en ko zh-cn zh-tw es pt-br id - tr')),
    'notebook.google': ('/intl/ja', '/intl/{}', _codes('en ko zh-CN zh-TW es-ES pt-BR id ar-EG tr')),
}

# LINE's help centre answers in English, Korean and Traditional Chinese. All 32
# articles linked here have the first and the last; these six open the Korean
# front page instead of an article (checked 2026-12-23).
LINE_HELP = {'ko': 'ko', 'zh-Hant': 'zh-Hant'}
LINE_HELP_WITHOUT_KOREAN = ('200000425', '200002098', '200002101', '200003130', '200003148', '20027124')


def help_in_language(url, locale):
    """Send a translated page's Japanese help link to the same help page in its own language."""
    if url.scheme != 'https' or locale == 'ja':
        return url
    if url.netloc == 'support.apple.com' and url.path.startswith('/ja-jp/'):
        return url._replace(path=APPLE_HELP[locale] + url.path[len('/ja-jp'):])
    if url.netloc == 'obsidian.md' and url.path.startswith('/ja/help/'):
        return url._replace(path=OBSIDIAN_HELP.get(locale, '/' + locale) + url.path[len('/ja'):])
    if url.netloc in ('support.google.com', 'policies.google.com', 'tools.google.com'):
        return url._replace(query=re.sub(r'(^|&)hl=ja(?=&|$)',
                                         lambda m: m[1] + 'hl=' + GOOGLE_HELP.get(locale, locale), url.query))
    if url.netloc == 'help.line.me':
        missing = locale == 'ko' and parse_qs(url.query).get('contentId', [''])[0] in LINE_HELP_WITHOUT_KOREAN
        code = 'en' if missing else LINE_HELP.get(locale, 'en')
        return url._replace(query=re.sub(r'(^|&)lang=ja(?=&|$)', lambda m: m[1] + 'lang=' + code, url.query))
    japanese, pattern, codes = HELP_CENTRES.get(url.netloc, (None, None, None))
    if japanese and url.path.startswith(japanese):
        code = codes.get(locale, codes.get('en', ''))
        path = pattern.format(code) if code else pattern.replace('{}/', '')
        return url._replace(path=path + url.path[len(japanese):])
    return url


def map_reference(value, source, locale, routes, document=False, decode=True):
    # Attribute values are entity-encoded and their callers escape the result
    # again. Raw text (a <style> element) is not decoded by browsers, so a
    # caller that writes the result back as raw text passes decode=False.
    if decode:
        value = html.unescape(value)
    if not value or value.startswith(('#', 'data:', 'mailto:', 'tel:', 'obsidian:', 'javascript:')):
        return value
    url = urlsplit(urljoin(SITE + '/' + source, value))
    # A translated install button uses the same storefront as the native
    # homepage in that language: Japan for Japanese, the US for every other
    # language. The App Store listing itself is written in Japanese and English
    # only, so on a computer the Japanese storefront showed those readers a
    # Japanese page. Keep campaign and CPP parameters verbatim.
    # Cited listings, other apps and explicit regional choices stay put.
    source_store, target_store = ('us', 'jp') if locale == 'ja' else ('jp', 'us')
    if (document and url.scheme == 'https' and url.netloc == 'apps.apple.com'
            and url.path == f"/{source_store}/app/id{CONSTANTS['appStoreId']}" and 'ct' in parse_qs(url.query)):
        return urlunsplit(url._replace(path=f"/{target_store}/app/id{CONSTANTS['appStoreId']}"))
    if (source == 'legal.html' and document and url.netloc == 'support.apple.com'
            and url.path in ('/ja-jp/118428', '/ja-jp/118212', '/ja-jp/118223')):
        support_locale = OG_LOCALES[locale].replace('_', '-').lower()
        return urlunsplit(url._replace(path=url.path.replace('/ja-jp/', '/' + support_locale + '/')))
    if document and help_in_language(url, locale) != url:
        return urlunsplit(help_in_language(url, locale))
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
