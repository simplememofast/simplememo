"""Lighter files that a finished page uses in place of the originals.

Screenshots get a WebP copy (the PNG stays as the fallback <img>), and one
generated page gets a compact copy of its own CSS. A person reviewed each pair.
"""
import hashlib
import re
from localization_registry import ROOT
from site_translation_units import Parser, all_nodes


def compact_reviewed_inline_css(source, file):
    """Keep the verified CSS-only optimization for this generated page."""
    if file != 'zh/obsidian/shortcuts-not-working/index.html':
        return source
    expected_source = 'a036d6ca30fd04f9bdbf7ce2f98495d37253a0cbeefcc480707de2b4d94bdffd'
    expected_compact = '396fc641e4c508a2443501c9a77ba49f5c00861076d98a7c93f28eed4bdb68a3'
    blocks = [
        node for node in all_nodes(Parser(source).root)
        if node.tag == 'style'
        and hashlib.sha256(source[node.inner:node.end].encode()).hexdigest() == expected_source
    ]
    if len(blocks) != 1:
        raise ValueError(f'{file}: source CSS changed; review the compact stylesheet')
    compact = (ROOT / 'scripts/perf/shortcuts-zh-inline-396fc641e4c5.css').read_text()
    if hashlib.sha256(compact.encode()).hexdigest() != expected_compact or '</style' in compact.lower():
        raise ValueError(f'{file}: compact stylesheet does not match the reviewed content')
    node = blocks[0]
    return source[:node.inner] + compact + source[node.end:]


TEMPLATE_PNG = '/assets/img/obsidian-templates/01-daily-note-reopened.png'
TEMPLATE_WEBP = '/assets/img/obsidian-templates/01-daily-note-reopened-a9957c3feefc.webp'
TEMPLATE_PICTURE = f'<picture><source type="image/webp" srcset="{TEMPLATE_WEBP}">'
# Screenshots served as a lossless WebP (decoded pixels identical to the PNG,
# which stays as the fallback <img>). Each name carries the WebP's own digest.
LOSSLESS_WEBP = {
    TEMPLATE_PNG: TEMPLATE_WEBP,
    '/assets/img/app-icon-256.png': '/assets/img/app-icon-256-32e584a7ec2b.webp',
    '/assets/img/obsidian-backup/restored-original-content.png': '/assets/img/obsidian-backup/restored-original-content-b967a8df33f6.webp',
    '/assets/img/obsidian-canvas/connected-labeled.png': '/assets/img/obsidian-canvas/connected-labeled-b106e72ab00b.webp',
    '/assets/img/obsidian-compare-anytype/obsidian-index.png': '/assets/img/obsidian-compare-anytype/obsidian-index-ca311efae58f.webp',
    '/assets/img/obsidian-daily-note-plugins/daily.png': '/assets/img/obsidian-daily-note-plugins/daily-0ba81318e111.webp',
    '/assets/img/obsidian-graph-view/global-after.png': '/assets/img/obsidian-graph-view/global-after-c6b414c86457.webp',
    '/assets/img/obsidian-import/notion-reopen.png': '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp',
    '/assets/img/obsidian-markdown-catalogue/old-basic-format-code.png': '/assets/img/obsidian-markdown-catalogue/old-basic-format-code-9e35587f40bd.webp',
    '/assets/img/obsidian-properties/properties-number.png': '/assets/img/obsidian-properties/properties-number-68663ba7d3d0.webp',
    '/assets/img/obsidian-publish/quartz-home-desktop.png': '/assets/img/obsidian-publish/quartz-home-desktop-fa85337caae9.webp',
    '/assets/img/obsidian-quickadd/inbox-result.png': '/assets/img/obsidian-quickadd/inbox-result-de24dc5c2476.webp',
    '/assets/img/obsidian-templater/insert-template.png': '/assets/img/obsidian-templater/insert-template-b6e67a348053.webp',
    '/assets/img/obsidian-zettelkasten/graph-linked.png': '/assets/img/obsidian-zettelkasten/graph-linked-ea5627cc6932.webp',
    # Lossy quality 92 from the PNG (48.8 -> 20.6 KB; PSNR 52 dB at the phone's
    # displayed size): this screenshot is the page's LCP on phones.
    '/assets/img/obsidian/memos-home.png': '/assets/img/obsidian/memos-home-q-ca7f9c8ae999.webp',
    '/assets/img/obsidian/slow-startup/trial-01-actual-gui.png': '/assets/img/obsidian/slow-startup/trial-01-actual-gui-d87aed5f48a2.webp',
}


# Wide screenshots that phones show at about a third of their width also get a
# half-size WebP (a 2x2 box reduction of the PNG, encoded lossy at quality 92:
# 67 -> 30 KB; at the phone's displayed size it differs from the lossless copy by
# PSNR 51 dB, max 12/255, no visible change). With srcset and sizes the
# browser takes the half-size copy only where it still covers the displayed width at
# the screen's density, so the image looks the same and a phone downloads half the
# bytes. sizes is the hero's measured width: 100vw - 62px up to 767px, at most 501px.
RESPONSIVE_WEBP = {
    '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp': (
        '/assets/img/obsidian-import/notion-reopen-860q-160bc996660e.webp 860w, '
        '/assets/img/obsidian-import/notion-reopen-9b991381679c.webp 1720w',
        '(max-width: 767px) calc(100vw - 62px), 501px',
    ),
}


def _picture(webp):
    if webp in RESPONSIVE_WEBP:
        srcset, sizes = RESPONSIVE_WEBP[webp]
        return f'<picture><source type="image/webp" srcset="{srcset}" sizes="{sizes}">'
    return f'<picture><source type="image/webp" srcset="{webp}">'


def _any_picture(webp):
    return '(?:' + re.escape(_picture(webp)) + '|' + re.escape(f'<picture><source type="image/webp" srcset="{webp}">') + ')'


def _img(png):
    return re.compile(r'<img\b[^>]*\ssrc="' + re.escape(png) + r'"[^>]*>')


def uses_lossless_webp(source):
    return any(f'src="{png}"' in source for png in LOSSLESS_WEBP)


def strip_template_webp(source, file):
    if not uses_lossless_webp(source):
        return source
    for png, webp in LOSSLESS_WEBP.items():
        source = re.sub(_any_picture(webp) + '(' + _img(png).pattern + r')</picture>', r'\1', source)
    return source


def apply_template_webp(source, file):
    if not uses_lossless_webp(source):
        return source
    source = strip_template_webp(source, file)
    for png, webp in LOSSLESS_WEBP.items():
        source = _img(png).sub(lambda match: _picture(webp) + match.group() + '</picture>', source)
    return source
