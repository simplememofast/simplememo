"""Add route-scoped, script-free paths to the iPhone app at final delivery."""
import hashlib
import json
import re
from functools import lru_cache
from html import escape

from site_locales import unprefixed_file


COPY = {
    'ja': ('iPhone版と料金を見る', 'iPhoneで話して、あとでメールで読み返す。', 'iPhoneで話した一行を、Obsidianのデイリーノートに。', 'シンプルメモはダウンロード無料。最初の保存に必要な設定と料金を確認できます。'),
    'en': ('Get the iPhone app', 'Speak a thought. Find it in your inbox.', 'Dictate a line on iPhone. Find it in today’s Obsidian note.', 'Simple Memo is free to download. See how to save your first note and compare plans.'),
    'ko': ('iPhone 앱 보기', '생각이 떠오를 때 말하고 메일로 받아 보세요.', 'iPhone에서 말한 메모를 메일과 Obsidian으로 보내세요.', 'Simple Memo는 무료로 다운로드할 수 있어요. 첫 메모를 저장하는 방법과 요금제를 확인하세요.'),
    'zh-Hans': ('查看 iPhone 版', '说出灵感，打开邮箱就能找到。', '在 iPhone 上说出想法，发送到邮箱和 Obsidian。', 'Simple Memo 可免费下载。查看如何保存第一条笔记并比较各方案。'),
    'zh-Hant': ('查看 iPhone 版', '說出靈感，打開信箱就能找到。', '在 iPhone 上說出想法，傳到信箱和 Obsidian。', 'Simple Memo 可免費下載。查看如何儲存第一則筆記並比較各方案。'),
    'es': ('Ver la app para iPhone', 'Dicta una idea y recíbela por correo.', 'Envía notas dictadas desde el iPhone a tu correo y a Obsidian.', 'Descarga Simple Memo gratis. Consulta cómo guardar tu primera nota y compara los planes.'),
    'pt-BR': ('Ver app para iPhone', 'Dite uma ideia e receba por e-mail.', 'Envie notas ditadas no iPhone para o e-mail e o Obsidian.', 'Baixe o Simple Memo de graça. Veja como salvar a primeira nota e compare os planos.'),
    'ar': ('عرض تطبيق iPhone', 'قل فكرتك لتجدها في بريدك الوارد.', 'أرسل ملاحظاتك بالإملاء من iPhone إلى بريدك وObsidian.', 'تنزيل Simple Memo مجاني. تعرّف على كيفية حفظ ملاحظتك الأولى وقارن بين الخطط.'),
    'id': ('Lihat app iPhone', 'Ucapkan ide dan temukan di kotak masuk.', 'Kirim catatan yang didiktekan dari iPhone ke email dan Obsidian.', 'Unduh Simple Memo gratis. Lihat cara menyimpan catatan pertama dan bandingkan paket.'),
    'tr': ('iPhone uygulamasına bak', 'Fikrini söyle, gelen kutunda bul.', 'iPhone’a söylediğin notları e-postana ve Obsidian’a gönder.', 'Simple Memo ücretsiz indirilebilir. İlk notunuzu nasıl kaydedeceğinizi görün ve planları karşılaştırın.'),
}

GUIDE_LABEL = {
    'ja': 'アプリを見る', 'en': 'Get the app', 'ko': '앱 보기', 'zh-Hans': '查看应用',
    'zh-Hant': '查看 App', 'es': 'Ver app', 'pt-BR': 'Ver app', 'ar': 'عرض التطبيق',
    'id': 'Lihat app', 'tr': 'Uygulama',
}

# Each link opens the existing two-day example, without writing to a vault.
# Keep topic-specific copy in the delivery layer and scope it by locale.
EXAMPLES = {
    'obsidian/ai-plugins/index.html': (
        'AIに渡す前のメモをInbox.mdに集める例',
        'See how to collect ideas in Inbox.md before using an AI plugin',
    ),
    'obsidian/backup/index.html': (
        'バックアップに含めるMarkdownファイルを確認する',
        'Preview the Markdown files to include in a backup',
    ),
    'obsidian/canvas/index.html': (
        'Canvasで整理する前に、ひらめきをノートに残す例',
        'Preview the notes you can bring into Canvas',
    ),
    'obsidian/community/index.html': (
        '共有する前に、自分の保管庫に下書きを残す例',
        'See how a draft looks in your vault before you share it',
    ),
    'obsidian/compare/anytype/index.html': (
        '音声メモをMarkdownで残す例',
        'See a voice note saved as plain Markdown',
    ),
    'obsidian/compare/capacities/index.html': (
        '日付ごとのノートと1つの受信箱を見比べる',
        'Compare a daily note with a single Markdown inbox',
    ),
    'obsidian/compare/memos/index.html': (
        '短いメモを1つのファイルに時系列で残す例',
        'Preview a timeline of short notes in one Markdown file',
    ),
    'obsidian/import/index.html': (
        '移行後の保管庫に新しい一行を追記する例',
        'See how a new line fits into your vault after import',
    ),
    'obsidian/publish/index.html': (
        '公開前のアイデアを手元のノートに残す例',
        'Preview a draft note before publishing',
    ),
    'obsidian/second-brain/index.html': (
        'あとで整理するアイデアを1か所に集める例',
        'See two ideas collected in one inbox for later review',
    ),
    'obsidian/troubleshooting/sync-conflict/index.html': (
        '同期前に、どのファイルに追記されるか確認する',
        'See which file a new note changes before sync',
    ),
    'obsidian/graph-view/index.html': (
        '声で残した一行が入るノートを確認する',
        'See which note receives a line of dictation',
    ),
    'obsidian/templates/index.html': (
        '今日のノートに追記する例を見る',
        'See a saved daily note',
    ),
    'obsidian/daily-note-plugins/index.html': (
        '2日分のファイルを見比べる',
        'See how two days of notes look in separate files',
    ),
    'obsidian/journaling/index.html': (
        '今日と明日のメモを見比べる',
        'See a line of dictation for each day',
    ),
    'obsidian/markdown-guide/index.html': (
        'Markdownに音声メモを追記する例',
        'See how dictated text is appended to a Markdown file',
    ),
    'obsidian/plugins/quickadd/index.html': (
        '音声メモをInbox.mdに追記する例',
        'See two dictated notes land in the same Inbox.md',
    ),
    'obsidian/plugins/templater/index.html': (
        '日付ごとに分かれる保存例を見る',
        'See two days of notes side by side',
    ),
    'obsidian/properties/index.html': (
        '話した一行が本文に残る例を見る',
        'See where a dictated line appears in the note body',
    ),
    'obsidian/troubleshooting/slow-startup/index.html': (
        '起動を待たずに一行残す例を見る',
        'See how to capture a thought before opening Obsidian',
    ),
    'obsidian/uri-scheme/index.html': (
        'URIを書かずに追記する例を見る',
        'See how to append a dictated line without building a URI',
    ),
    'obsidian/use-cases/index.html': (
        '会議メモの保存先を2通り試す',
        'Compare keeping meeting notes by date or in one inbox',
    ),
    'obsidian/zettelkasten/index.html': (
        'アイデアをInbox.mdに集める例',
        'See how to collect ideas in Inbox.md before sorting them',
    ),
}

# Keep the practical answer, recovery instructions or template ahead of
# the optional example. Keep each article's existing store or setup path.
ARTICLE_EXAMPLES = {
    # The Japanese hub already uses a dedicated first-screen QR code.
    'obsidian/index.html': (
        None, 'reading-01', None, 'Compare two days of notes in daily files or one inbox',
    ),
    'obsidian/airpods/index.html': (
        'capture-section-1', 'capture-section-1',
        'AirPodsで話した一行がノートに残る例',
        'Preview the note after dictating with AirPods',
    ),
    'blog/obsidian-voice-input.html': (
        'guide-section-1', 'reading-01',
        '音声入力した一行がObsidianに残る例',
        'See where a dictated line goes in Obsidian',
    ),
    'blog/obsidian-iphone-memo.html': (
        'capture-section-1', 'reading-01',
        'iPhoneからInbox.mdとデイリーノートに追記する例',
        'Compare two places to save an iPhone note in Obsidian',
    ),
    'blog/fleeting-notes.html': (
        'chapter-3', 'reading-03',
        '思いついた一行をObsidianのInbox.mdに集める例',
        'Preview a fleeting note in your Obsidian inbox',
    ),
    'blog/email-to-obsidian.html': (
        'capture-section-3', 'reading-03',
        '新しいメモをObsidianのどこに保存するか比べる',
        'Compare destinations for a new note in Obsidian',
    ),
    'obsidian/shortcuts-not-working/index.html': (
        'capture-section-2', 'reading-02',
        'ショートカットを使わずObsidianに残す例',
        'Preview a note saved to Obsidian without Shortcuts',
    ),
    'obsidian/daily-note/index.html': (
        'capture-section-2', 'reading-02',
        '今日と明日のメモを別々のファイルで見る',
        'See two days of dictation in separate daily notes',
    ),
    'obsidian/apple-watch-not-working/index.html': (
        'heading-workarounds', 'reading-03',
        'iPhoneで音声入力したメモの保存先を見る',
        'See where an iPhone voice note lands in Obsidian',
    ),
    'blog/line-keep-alternative.html': (
        'reading-03', 'reading-03',
        'これから書く短いメモをObsidianに残す例',
        'See where new text notes go in Obsidian',
    ),
    'blog/google-keep-shutdown.html': (
        'reading-01', 'reading-01',
        '新しいメモをObsidianに書き足す例',
        'Preview a new note in Obsidian',
    ),
    'captio/index.html': (
        'capture-section-1', 'capture-section-1',
        '思いついた一行をObsidianのInbox.mdに集める例',
        'Preview an Obsidian inbox for one-line ideas',
    ),
    'blog/best-memo-apps-2026.html': (
        'reading-01', 'reading-01',
        'Obsidianで日付別と同じノートへの追記を比べる',
        'Compare daily notes and a single inbox in Obsidian',
    ),
    'blog/meeting-memo-template.html': (
        'heading-template-standard', 'reading-01',
        '会議後の一行をObsidianに残す例',
        'See a meeting follow-up in an Obsidian daily note',
    ),
    'blog/iphone-memo-katsuyou.html': (
        'heading-notes-quick', 'heading-notes-quick',
        'iPhoneで話した一行をObsidianに追記する例',
        'See where a line dictated on iPhone goes in Obsidian',
    ),
    'blog/memo-taking-tips.html': (
        'reading-03', 'reading-03',
        'Obsidianで一行メモを翌日も見返す例',
        'See two days of one-line notes in Obsidian',
    ),
}

# Two distinct campaigns keep the approval and routing of each article intact.
# LINE Keep has different routes by locale. The Japanese app roundup already
# has a code of its own. Neither pair should receive a second destination.
ARTICLE_QR = {
    **dict.fromkeys((
        'obsidian/index.html', 'obsidian/airpods/index.html',
        'blog/obsidian-voice-input.html', 'obsidian/shortcuts-not-working/index.html',
        'obsidian/daily-note/index.html', 'obsidian/apple-watch-not-working/index.html',
    ), 'obsidian-examples'),
    **dict.fromkeys((
        'blog/obsidian-iphone-memo.html', 'blog/fleeting-notes.html', 'blog/email-to-obsidian.html',
        'blog/google-keep-shutdown.html', 'captio/index.html', 'blog/meeting-memo-template.html',
        'blog/iphone-memo-katsuyou.html', 'blog/memo-taking-tips.html',
    ), 'memo-examples'),
}

# These routes retain the closing setup link instead of a direct store button.
SETUP_ARTICLES = {'blog/fleeting-notes.html', 'blog/email-to-obsidian.html'}
PLAIN_CHAPTERS = {
    'en/blog/obsidian-voice-input.html': 'reading-02',
    'en/blog/obsidian-iphone-memo.html': 'reading-02',
    'en/blog/fleeting-notes.html': 'reading-04',
}

LEAD = re.compile(r'<p class="(?:lp-hero__sub|lead)">(?:(?!</?p\b).)+?</p>', re.S)
# Browsers fetch lazy images eagerly with scripting disabled. A local 1px
# source avoids downloading the desktop code on touch and small screens.
SKIP_SCAN = ('<source media="(max-width:1023px), (hover:none)" '
             'srcset="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">')
EXAMPLE = re.compile(
    r'<aside data-install-path="example"><span>[^<>]+</span>'
    r'<a data-install-link="example" href="/(?:en/)?download/#vault-preview">[^<>]+</a>'
    r'(?:<small>[^<>]+</small><picture>' + re.escape(SKIP_SCAN) +
    r'<img src="/assets/img/qr-(?:obsidian-guides|obsidian-examples|memo-examples)-(?:ja|en)\.svg\?v=[0-9a-f]{10}" '
    r'width="132" height="132" alt="[^"<>]+" loading="lazy" decoding="async"></picture>)?</aside>'
)

STYLE = re.compile(r'<style data-install-path="[a-z]+">[^<]*</style>\n')
INBOX_STYLE = re.compile(r'<style data-inbox-source="((?:/memo-inbox/)?style\.[0-9a-f]{12}\.css)">[^<]*</style>')
INBOX_LINK = re.compile(r'<link rel="stylesheet" href="((?:/memo-inbox/)?style\.([0-9a-f]{12})\.css)">')
NAV_METRICS = re.compile(
    r'<script data-install-path="metrics" src="/js/app-store-tracking\.js\?v=[0-9a-f]{10}" defer></script>\n'
)
NAV = re.compile(r'<a data-install-link="(?:guide|store)" [^<>]*>[^<>]*</a>')
NEXT = re.compile(r'<aside data-install-path="next">[^<]*<div><strong>[^<]*</strong><small>[^<]*</small></div><a data-install-link="next" [^<>]*>[^<>]*</a></aside>\n')
NO_PROMO = {'contact.html', 'legal.html', 'terms.html', 'privacy.html', 'about/index.html', 'download/index.html'}
ARABIC_FACE = re.compile(r"@font-face\s*\{[^{}<]*'Noto Sans Arabic'[^{}<]*\}")


@lru_cache(maxsize=4)
def routes(root):
    inventory = root / 'scripts/perf/install-paths.txt'
    return frozenset(inventory.read_text().splitlines()) if inventory.is_file() else frozenset()


@lru_cache(maxsize=16)
def css(root, name):
    source = (root / 'scripts/perf' / f'install-{name}.css').read_text()
    if '<' in source or 'url(' in source:
        raise ValueError(f'Unsafe install stylesheet: {name}')
    return ''.join(line.strip() for line in source.splitlines())


@lru_cache(maxsize=4)
def arabic_typography(root):
    match = ARABIC_FACE.search((root / 'assets/css/site-chrome.css').read_text())
    if not match or re.findall(r'url\(([^)]+)\)', match[0]) != ['/assets/fonts/NotoSansArabic-Arabic-VF.woff2']:
        return ''
    face = match[0].replace('Noto Sans Arabic', 'Arabic Optional').replace('font-display: swap', 'font-display: optional')
    return (face + 'html[lang=ar] body:is(body,.site-designed),'
            'html[lang=ar] body :is(.lpr,[data-site-header][data-site-header],[data-site-footer][data-site-footer])'
            '{font-family:"Arabic Optional",system-ui,-apple-system,Arial,sans-serif!important}')


def normalize(source, route):
    if 'data-install-path=' not in source and 'data-install-link=' not in source:
        return source
    source = STYLE.sub('', source, count=1)
    source = INBOX_STYLE.sub(r'<link rel="stylesheet" href="\1">', source, count=1)
    source = NAV_METRICS.sub('', source, count=1)
    source = NAV.sub('', source, count=1)
    source = NEXT.sub('', source, count=1)
    source = EXAMPLE.sub('', source, count=1)
    if 'data-install-path=' in source or 'data-install-link=' in source or 'data-inbox-source=' in source:
        raise ValueError(f'{route}: unexpected or duplicate install path')
    return source


def chapter_end(content, heading, route):
    """Insert at the end of this specific chapter body, never above the answer."""
    anchors = list(re.finditer(rf'<h2\b[^>]* id="{re.escape(heading)}"[^>]*>', content))
    if len(anchors) != 1:
        raise ValueError(f'{route}: missing or duplicate chapter heading {heading}')
    start = anchors[0].end()
    if route in PLAIN_CHAPTERS:
        # Three editorial English articles use adjacent headings, without a
        # wrapping section. The example goes after the last answer paragraph.
        following = re.escape(PLAIN_CHAPTERS[route])
        ends = list(re.finditer(rf'<h2\b[^>]* id="{following}"[^>]*>', content))
        if len(ends) == 1 and ends[0].start() > start:
            body = content[start:ends[0].start()].rstrip()
            if body.endswith('</p>') and not re.search(r'<(?:h2|/?section)\b', body):
                return start + len(body)
        raise ValueError(f'{route}: unexpected plain chapter after {heading}')
    stop = content.find('</section>', start)
    chapter = content[start:stop]
    if (stop < 0 or not chapter.endswith('</div>') or
            chapter.count('class="ce-chapter__body"') != 1 or re.search(r'<(?:section|h2)\b', chapter)):
        raise ValueError(f'{route}: unexpected example placement in {heading}')
    return stop - len('</div>')


def guide_qr(root, locale, campaign='obsidian-guides'):
    # No client-side redirect. The SVG and every referring route are decoded
    # against the current CPP map by generate-qr-codes.mjs in CI.
    prompt, alt = {
        'ja': ('iPhoneでスキャンしてApp Storeへ', 'シンプルメモのダウンロード用QRコード'),
        'en': ('Scan to open the App Store on iPhone.', 'QR code for Simple Memo on the App Store'),
    }[locale]
    asset = f'assets/img/qr-{campaign}-{locale}.svg'
    version = hashlib.sha256((root / asset).read_bytes()).hexdigest()[:10]
    return (f'<small>{prompt}</small><picture>{SKIP_SCAN}<img src="/{asset}?v={version}" width="132" height="132" '
            f'alt="{alt}" loading="lazy" decoding="async"></picture>')


def insert_example(content, position, label, text, destination, qr=''):
    example = (f'<aside data-install-path="example"><span>{escape(label)}</span>'
               f'<a data-install-link="example" href="{destination}#vault-preview">{escape(text)}</a>{qr}</aside>')
    return content[:position] + example + content[position:]


# These guides start with no store anchor. Keep the in-page note preview
# and pricing link separate from the direct download in the header.
STORE_NAV = frozenset({'obsidian/use-cases/index.html', 'obsidian/uri-scheme/index.html'})


def obsidian_store_nav(root, locale):
    catalog = json.loads((root / 'data/cpp-map.json').read_text())
    target, = (item for item in catalog['cpps'] if item['id'] == 'obsidian-vault')
    if (target['asc_state'] != 'APPROVED' or target['asc_visible'] is not True or
            not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', target['ppid']) or
            not str(catalog['provider_token']).isdigit()):
        raise ValueError('Missing approved Obsidian store destination')
    region, text = {'ja': ('jp', 'ダウンロード'), 'en': ('us', 'Download')}[locale]
    url = (f"https://apps.apple.com/{region}/app/id6758438948?ppid={target['ppid']}"
           f"&pt={catalog['provider_token']}&ct=web_obsidian_v1&mt=8")
    return ('<a data-install-link="store" class="global-nav__cta" data-cta-variant="v1" '
            'data-cta-cluster="obsidian" data-cta-placement="nav" '
            f'href="{escape(url)}">{text}</a>')


def apply(source, route, root):
    if route not in routes(root):
        return source
    head, body = source.split('</head>', 1)
    header, main = body.split('<main', 1)
    locale = re.search(r'<html\b[^>]*\blang="([^"]+)"', head)[1]
    action, inbox, obsidian, limit = map(escape, COPY[locale])
    base = unprefixed_file(route)
    prefix = {'ja': '', 'zh-Hans': 'zh/'}.get(locale, locale + '/')
    destination = '/' + prefix + 'download/'
    if not (root / prefix / 'download/index.html').is_file():
        raise ValueError(f'{route}: missing localized download page')
    if 'class="header-cta"' in header:
        profile = 'editorial'
    elif 'id="navLinks"' in header:
        profile = 'nav'
        if 'class="global-nav__cta"' not in header:
            marker = '<button type="button" class="global-nav__hamburger"'
            if header.count(marker) != 1:
                raise ValueError(f'{route}: no navigation slot')
            guide = (f'<a data-install-link="guide" class="global-nav__cta" href="{destination}" '
                     f'aria-label="{GUIDE_LABEL[locale]} · iPhone">{GUIDE_LABEL[locale]}</a>')
            if locale in ('ja', 'en') and base in STORE_NAV:
                guide = obsidian_store_nav(root, locale)
            header = header.replace(marker, guide + marker)
    elif base == 'memo-inbox/index.html':
        profile = 'utility'
        link = INBOX_LINK.search(head)
        if link:
            asset = root / 'memo-inbox' / link[1].split('/')[-1]
            data = asset.read_bytes()
            if hashlib.sha256(data).hexdigest()[:12] == link[2] and not re.search(rb'<|url\s*\(|@import', data, re.I):
                head = head.replace(link[0], f'<style data-inbox-source="{link[1]}">{data.decode()}</style>', 1)
    else:
        raise ValueError(f'{route}: unknown header')
    styles = css(root, profile) if profile != 'utility' else ''
    if locale == 'ar' and profile != 'utility':
        styles += arabic_typography(root)
    content, footer = main.split('</main>', 1)
    if 'data-install-link="store"' in header and '/js/app-store-tracking.js' not in source:
        # Match the other store buttons. This first-party script queues
        # placement events locally and leaves the consent loader untouched.
        digest = hashlib.sha256((root / 'js/app-store-tracking.js').read_bytes()).hexdigest()[:10]
        if footer.count('</body>') != 1:
            raise ValueError(f'{route}: missing end of document')
        footer = footer.replace('</body>', f'<script data-install-path="metrics" '
                                f'src="/js/app-store-tracking.js?v={digest}" defer></script>\n</body>')
    has_store = re.search(r'<a\b[^>]*href="https://apps\.apple\.com/[^"<>]*6758438948', content)
    article = ARTICLE_EXAMPLES.get(base) if locale in ('ja', 'en') else None
    index = 0 if locale == 'ja' else 1
    if article and article[index]:
        if bool(has_store) != (base not in SETUP_ARTICLES):
            raise ValueError(f'{route}: unexpected article store link configuration')
        position = chapter_end(content, article[index], route)
        label = 'シンプルメモ · iPhone' if locale == 'ja' else 'Simple Memo · iPhone'
        campaign = ARTICLE_QR.get(base)
        qr = guide_qr(root, locale, campaign) if campaign else ''
        content = insert_example(content, position, label, article[index + 2], destination, qr)
        styles += css(root, 'example')
        if qr:
            styles += css(root, 'scan')
    if base not in NO_PROMO and not has_store:
        if base in EXAMPLES and locale in ('ja', 'en'):
            lead = LEAD.search(content)
            first_heading = content.find('<h2')
            if not lead or first_heading < lead.end() or not 0 <= content.find('</h1>') < lead.start():
                raise ValueError(f'{route}: missing guide introduction')
            label = 'シンプルメモ · iPhone' if locale == 'ja' else 'Simple Memo · iPhone'
            text = EXAMPLES[base][0 if locale == 'ja' else 1]
            content = insert_example(content, lead.end(), label, text, destination, guide_qr(root, locale))
            styles += css(root, 'example') + css(root, 'scan')
        message = obsidian if 'obsidian' in base or article else inbox
        content += (f'<aside data-install-path="next"><div><strong>{message}</strong><small>{limit}</small></div>'
                    f'<a data-install-link="next" href="{destination}">{action}</a></aside>\n')
        styles += css(root, 'next')
    return (head + f'<style data-install-path="{profile}">{styles}</style>\n</head>' + header +
            '<main' + content + '</main>' + footer)
