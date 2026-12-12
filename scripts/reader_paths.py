"""Generate localized shortcuts after translation and first-paint selection."""
from functools import lru_cache
from hashlib import sha256
from html import escape, unescape
import re

from localization_registry import groups
from site_locales import UI, unprefixed_file
from site_navigation_labels import label_for
from site_translation_units import Parser


SKIP = {
    'ja': '本文へスキップ', 'en': 'Skip to content', 'ko': '본문으로 건너뛰기',
    'zh-Hans': '跳到正文', 'zh-Hant': '跳至主要內容', 'es': 'Saltar al contenido',
    'pt-BR': 'Pular para o conteúdo', 'ar': 'تخطّ إلى المحتوى',
    'tr': 'Ana içeriğe geç', 'id': 'Lewati ke konten utama',
}
HOME = {
    'en': ('How it works', 'Pricing', 'FAQ'), 'es': ('Cómo funciona', 'Precios', 'Preguntas'),
    'zh-Hans': ('使用方法', '价格', '常见问题'), 'zh-Hant': ('使用方式', '價格', '常見問題'),
    'ko': ('사용 방법', '요금', '자주 묻는 질문'), 'pt-BR': ('Como usar', 'Preços', 'Dúvidas'),
    'id': ('Cara pakai', 'Harga', 'FAQ'), 'ar': ('طريقة الاستخدام', 'الأسعار', 'أسئلة شائعة'),
    'tr': ('Nasıl çalışır?', 'Fiyatlar', 'SSS'),
}
FAQ = {
    'ja': ('質問と回答を検索', '例：解約、Obsidian', 'カテゴリから探す', '検索をクリア', '見つかりません。別の言葉で検索するか、お問い合わせください。'),
    'en': ('Search questions and answers', 'Try “cancel” or “Obsidian”', 'Browse by topic', 'Clear search', 'No matches. Try another word or contact us.'),
    'es': ('Buscar en preguntas y respuestas', 'Ej.: cancelar, Obsidian', 'Explorar por tema', 'Borrar búsqueda', 'Sin resultados. Prueba otra palabra o contáctanos.'),
    'pt-BR': ('Buscar nas perguntas e respostas', 'Ex.: cancelar, Obsidian', 'Explorar por tema', 'Limpar busca', 'Nenhum resultado. Tente outra palavra ou fale conosco.'),
    'zh-Hans': ('搜索问题和答案', '例如：取消、Obsidian', '按主题浏览', '清除搜索', '没有找到匹配项。请尝试其他关键词或联系我们。'),
    'zh-Hant': ('搜尋問題與解答', '例如：取消、Obsidian', '依主題瀏覽', '清除搜尋', '找不到符合的結果。請換個關鍵字或聯絡我們。'),
    'ko': ('질문과 답변 검색', '예: 취소, Obsidian', '주제별로 보기', '검색 지우기', '검색 결과가 없습니다. 다른 단어로 검색하거나 문의해 주세요.'),
    'id': ('Cari pertanyaan dan jawaban', 'Contoh: batalkan, Obsidian', 'Jelajahi topik', 'Hapus pencarian', 'Tidak ada hasil. Coba kata lain atau hubungi kami.'),
    'ar': ('البحث في الأسئلة والأجوبة', 'مثال: إلغاء، Obsidian', 'تصفّح حسب الموضوع', 'مسح البحث', 'لا توجد نتائج. جرّب كلمة أخرى أو تواصل معنا.'),
    'tr': ('Soru ve yanıtlarda ara', 'Ör. iptal, Obsidian', 'Konuya göre göz at', 'Aramayı temizle', 'Sonuç bulunamadı. Başka bir kelime deneyin veya bize ulaşın.'),
}

BLOCK = re.compile(r'<!-- reader:(head|skip|home|faq) -->((?:(?!<!-- reader:).)*?)<!-- /reader:\1 -->', re.S)
TARGET = re.compile(r' data-reader-target=""(?: id="reader-(?:main|how|pricing|faq)")? tabindex="-1"')


@lru_cache(maxsize=1)
def locales():
    return {file: locale for group in groups() for locale, file in group['pages'].items()}


def normalize(source, route):
    if '<!-- reader:' not in source and '<!-- /reader:' not in source and 'data-reader-target' not in source:
        return source
    seen = set()

    def remove(match):
        if match[1] in seen:
            raise ValueError(f'{route}: duplicate reader block: {match[1]}')
        seen.add(match[1])
        return ''

    source = TARGET.sub('', BLOCK.sub(remove, source))
    if '<!-- reader:' in source or '<!-- /reader:' in source or 'data-reader-target' in source:
        raise ValueError(f'{route}: invalid reader markup')
    return source


def block(kind, markup):
    return f'<!-- reader:{kind} -->{markup}<!-- /reader:{kind} -->'


@lru_cache(maxsize=8)
def asset(root, name):
    return '/' + name + '?v=' + sha256((root / name).read_bytes()).hexdigest()[:10]


@lru_cache(maxsize=8)
def style(root, name):
    css = (root / 'scripts/perf' / name).read_text()
    if '<' in css:
        raise ValueError(f'Unsafe stylesheet: {name}')
    return ''.join(line.strip() for line in css.splitlines())


def finder(source, nodes, locale, route):
    search, hint, topics, clear, empty = map(escape, FAQ[locale])
    headings = [node for node in nodes if node.tag == 'h2' and 'faq-category__title' in node.attrs.get('class', '').split()]
    links = []
    for heading in headings:
        title = unescape(re.sub('<[^>]*>', '', source[heading.inner:heading.end])).strip()
        links.append(f'<a href="#{escape(heading.attrs["id"])}">{escape(title)}</a>')
    if not links:
        raise ValueError(f'{route}: missing FAQ topics')
    contact = '/' + route.removesuffix('faq.html') + 'contact'
    return (f'<div class="faq-tools" id="faq-tools">'
            f'<div class="faq-search" role="search" hidden><label for="faq-query">{search}</label>'
            f'<div class="faq-field"><input type="search" id="faq-query" placeholder="{hint}" '
            f'autocomplete="off" spellcheck="false" enterkeyhint="search" dir="auto">'
            f'<button type="button" aria-label="{clear}" hidden>×</button></div></div>'
            f'<details class="faq-topics"><summary>{topics}</summary>'
            f'<nav aria-label="{topics}">{"".join(links)}</nav></details>'
            f'<output for="faq-query" aria-live="polite" aria-atomic="true"></output>'
            f'<div class="faq-empty" hidden>{empty} <a href="{contact}">{escape(label_for(contact, locale))}</a></div></div>')


def active_nodes(parent):
    for node in parent.children:
        if node.tag.startswith('#') or node.tag in ('template', 'noscript', 'style', 'script'):
            continue
        yield node
        yield from active_nodes(node)


def apply(source, route, root):
    locale = locales().get(route)
    if not locale or 'data-site-header' not in source:
        return source
    base = unprefixed_file(route)
    nodes = list(active_nodes(Parser(source).root))
    body = next(node for node in nodes if node.tag == 'body')
    head = next(node for node in nodes if node.tag == 'head')
    main = next((node for node in nodes if node.tag == 'main'), None)
    if not main:
        raise ValueError(f'{route}: no main content; regenerate translations after editing the source')
    changes = []
    css = ''
    assets = ''

    def target(node, name):
        target_id = node.attrs.get('id') or 'reader-' + name
        if 'id' not in node.attrs and any(other.attrs.get('id') == target_id for other in nodes):
            raise ValueError(f'{route}: duplicate target {target_id}')
        if 'tabindex' in node.attrs:
            raise ValueError(f'{route}: preserve existing focus behavior on {target_id}')
        assignment = '' if 'id' in node.attrs else f' id="{target_id}"'
        changes.append((node.inner - 1, f' data-reader-target=""{assignment} tabindex="-1"'))
        return '#' + escape(target_id)

    first = next((node for node in nodes if node.tag == 'a' and node.start > body.start), None)
    if not main.attrs.get('id') or not first or first.attrs.get('href') != '#' + main.attrs['id']:
        link = f'<a data-reader-skip href="{target(main, "main")}">{escape(SKIP[locale])}</a>'
        changes.append((body.inner, block('skip', link)))
        css += style(root, 'reader-skip.css')
    if any(node.tag == 'nav' and 'sd-hero-index' in node.attrs.get('class', '').split() for node in nodes):
        css += '.site-reading main .sd-hero h1{text-wrap:pretty}.site-reading main .sd-hero-index a{padding-block:14px;line-height:1.7;scroll-margin-top:108px}'
    if any(node.attrs.get('id') == 'navLinks' for node in nodes):
        assets += f'<noscript><link rel="stylesheet" href="{asset(root, "assets/css/navigation-static.css")}"></noscript>'
    if base == 'contact.html':
        css += style(root, 'contact-path.css')
    if route == 'index.html':
        css += style(root, 'delivery-path.css')
    if base == 'index.html' and locale in HOME:
        sections = {key: node for node in nodes if node.tag == 'section'
                    for key in node.attrs.get('class', '').split()}
        labels = HOME[locale]
        links = []
        for key, name, label in zip(('how-to-use', 'pricing', 'faq-preview' if locale == 'en' else 'faq'), ('how', 'pricing', 'faq'), labels):
            if key in sections:
                links.append(f'<a href="{target(sections[key], name)}">{escape(label)}</a>')
            elif key == 'pricing' and 'hero' in sections:
                faq = '/' + route.removesuffix('index.html') + 'faq'
                anchor = 'pricing-en' if locale == 'en' else 'pricing-ja'
                links.append(f'<a href="{faq}#{anchor}">{escape(label)}</a>')
        if links:
            nav = f'<nav class="home-path" aria-label="{escape(UI[locale][1])}">{"".join(links)}</nav>'
            changes.append((sections['hero'].stop, block('home', nav)))
            css += style(root, 'home-path.css')
    if base == 'faq.html':
        content = next(node for node in nodes if 'lang-body' in node.attrs.get('class', '').split())
        changes.append((content.inner, block('faq', finder(source, nodes, locale, route))))
        assets += (f'<link rel="stylesheet" href="{asset(root, "assets/css/faq-tools.css")}">'
                   f'<script defer src="{asset(root, "js/faq-tools.js")}"></script>')
    if css or assets:
        inline = f'<style>{css}</style>' if css else ''
        changes.append((head.end, block('head', inline + assets)))
    for position, markup in sorted(changes, reverse=True):
        source = source[:position] + markup + source[position:]
    return source
