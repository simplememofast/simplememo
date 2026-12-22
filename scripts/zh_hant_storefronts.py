"""Storefront choices shared by the editorial zh-Hant home and translated download page."""
from html import escape
from urllib.parse import parse_qs, urlsplit

from site_translation_units import Parser, all_nodes

REGIONS = (('tw', '台灣'), ('hk', '香港'), ('jp', '日本'), ('us', '美國'))
PRICE_NOTE = '實際價格與訂閱條件請以你所在地區的 App Store 顯示為準。'
PICKER_URL = 'https://simplememofast.com/zh-Hant/download/#app-store-regions'
STYLE = """<style>
  [data-store-regions] {scroll-margin-top:7rem;text-align:center;max-width:100%;color:#eee8ff;font-size:1rem;line-height:1.6}
  [data-store-regions] > div {display:grid;grid-template-columns:repeat(4,minmax(0,4.5rem));justify-content:center;gap:8px;margin-top:10px}
  @media(max-width:400px) {[data-store-regions] > div {grid-template-columns:repeat(2,minmax(0,6.5rem))}}
  body main [data-store-regions] a {display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:56px;padding:6px 12px;border-radius:12px;border:1px solid #ac93ef;background:#302249;color:#fff;font-size:1rem;font-weight:700;text-decoration:none}
  body main [data-store-regions] a:hover {background:#543987}
  [data-store-regions] a:focus-visible {outline:3px solid #f0ddff;outline-offset:3px}
</style>"""


def picker(href, cluster='other', placement='hero'):
    """Only vary the storefront. Retain the source's complete Apple query."""
    url = urlsplit(href)
    if (url.scheme != 'https' or url.netloc != 'apps.apple.com'
            or url.path not in ('/jp/app/id6758438948', '/us/app/id6758438948')
            or not parse_qs(url.query).get('ct')):
        raise ValueError('Unexpected zh-Hant download link')
    target = ' id="app-store-regions" tabindex="-1"' if placement == 'hero' else ''
    label = '選擇 App Store 地區'
    lines = [f'<div data-store-regions=""{target} role="group" aria-label="{label}">',
             f'  <strong>{label}</strong>', '  <div>']
    for region, name in REGIONS:
        destination = url._replace(path=f'/{region}/app/id6758438948').geturl()
        lines.append(f'    <a data-cta-variant="v1" data-cta-cluster="{cluster}" '
                     f'data-cta-placement="{placement}" data-cta-position="{placement}" '
                     f'href="{escape(destination)}" aria-label="{name} App Store">{name}</a>')
    return '\n'.join(lines + ['  </div>', '</div>'])


def localize_download(source):
    """Replace Japan-only defaults after the original translation and layout pass."""
    nodes = list(all_nodes(Parser(source).root))
    edits = []
    description = ('選擇台灣、香港、日本或美國的 App Store，查看 Simple Memo 的下載資訊與訂閱價格。'
                   '掃描 QR 碼下載，連接 Obsidian 儲存庫並確認第一行內容。'
                   '下載與撰寫草稿免費。從 5.9.47 版起，新使用者須訂閱進階版才能儲存或傳送。')

    def one(tag, cls):
        found = [n for n in nodes if n.tag == tag and cls in n.attrs.get('class', '').split()]
        if len(found) != 1:
            raise ValueError(f'Expected one {tag}.{cls} on zh-Hant download')
        return found[0]

    for n in nodes:
        if n.tag == 'meta':
            key = n.attrs.get('name') or n.attrs.get('property')
            if key == 'theme-color':
                edits.append((n.stop, n.stop, '\n' + STYLE))
            elif key in ('description', 'og:description', 'twitter:description'):
                edits.append((n.start, n.stop, source[n.start:n.stop].replace(n.attrs['content'], description)))
            elif key == 'apple-itunes-app':
                edits.append((n.start, n.stop, source[n.start:n.stop].replace('.com/download/', '.com/zh-Hant/download/')))
        if (n.tag == 'a' and n.attrs.get('data-cta-placement') == 'nav'
                and n.attrs.get('href', '').startswith(('https://apps.apple.com/jp/app/id6758438948?',
                                                        'https://apps.apple.com/us/app/id6758438948?'))):
            edits.append((n.start, n.inner, source[n.start:n.inner].replace(
                escape(n.attrs['href']), '#app-store-regions')))

    # Keep the interactive example on the same four-storefront path as the
    # main button. A single direct link would skip the reader's region choice.
    preview = one('a', 'vp-store')
    edits.append((preview.start, preview.stop,
                  '<a class="vp-get vp-store" href="#app-store-regions" aria-describedby="vp-terms">'
                  '選擇 App Store 地區</a>'))
    hero = one('a', 'app-store-badge')
    edits.append((hero.start, hero.stop, picker(hero.attrs['href']).replace('\n', '\n        ')))
    qr = one('div', 'get-app__qr')
    image, = [n for n in qr.children if n.tag == 'img']
    hint, = [n for n in qr.children if n.tag == 'p']
    edits.append((image.start, image.stop, source[image.start:image.stop].replace(
        image.attrs['alt'], '前往日本 App Store 的 QR Code')))
    edits.append((hint.inner, hint.end, '用 iPhone 掃描此 QR Code 會開啟日本 App Store。'))
    rating = one('p', 'get-app__rating')
    edits.append((rating.inner, rating.inner, '日本 '))
    badge_note = one('p', 'get-app__badge-note')
    edits.append((badge_note.start, badge_note.stop,
                  '<p class="get-app__hint">其他地區請在 App Store 搜尋「Simple Memo」。</p>'))

    table = one('table', 'compare-table')
    # Keep the accessible table wrapper, headers and the source's free daily limit.
    quantities = [n for n in nodes if table.inner < n.start < table.end and n.tag == 'td']
    headers = [n for n in nodes if table.inner < n.start < table.end and n.tag == 'th']
    if len(quantities) != 6 or len(headers) != 6:
        raise ValueError('Review the updated plan table on zh-Hant download')
    for cell, text in zip(quantities[::2], ('不限使用期限', '按月訂閱', '按年訂閱')):
        edits.append((cell.inner, cell.end, text))
    for cell, text in zip(headers, ('方案', '計費方式', '傳送上限', '原有免費方案', 'Premium 月繳', 'Premium 年繳')):
        edits.append((cell.inner, cell.end, text))
    # The Japanese annual savings comparison is specific to the Japan price table.
    for node in nodes:
        if node.tag == 'p' and 'data-japan-plan-prices' in node.attrs:
            start = source.rfind('\n', 0, node.start)
            if start < 0 or source[start:node.start].strip():
                start = node.start
            edits.append((start, node.stop, ''))
    wrapper = one('div', 'sd-table')
    edits.append((wrapper.start, wrapper.start, f'<p>{PRICE_NOTE}</p>\n      '))
    for start, end, value in sorted(edits, reverse=True):
        source = source[:start] + value + source[end:]
    return source


def localize_app(app):
    """Only the free download is advertised here. Paid offers are storefront-specific."""
    free, = (offer for offer in app['offers'] if offer.get('price') == '0')
    free.pop('priceCurrency', None)
    free['name'] = '下載應用程式'
    free['description'] = '下載與撰寫草稿免費。從 5.9.47 版起，新使用者須訂閱進階版才能儲存或傳送。'
    app['offers'] = [free]
    app['downloadUrl'] = PICKER_URL
