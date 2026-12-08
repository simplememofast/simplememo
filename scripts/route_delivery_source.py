"""Keep route-specific delivery hints out of translated copies.

The original resources remain available and the published HTML retains its
localized content and structure. The two reviewed Japanese source pages can
choose different resource hints without copying those hints to other locales.
"""
import re

GOOGLE_KEEP = 'blog/google-keep-shutdown.html'
TEMPLATER = 'obsidian/plugins/templater/index.html'
FONT = re.compile(
    r'<!-- route-delivery:default-font '
    r'(/assets/fonts/NotoSansJP-(?:Regular|Bold)-subset\.woff2\?v=[0-9a-f]{10}) -->'
)
IMAGE = re.compile(r'/assets/top-speed/templates-shot-[0-9a-f]{12}\.webp')
PRELOAD = re.compile(
    r'\n<link rel="preload" as="image" href="(' + IMAGE.pattern +
    r')" fetchpriority="high" data-route-delivery="screenshot">'
)
ORIGINAL = '/assets/img/obsidian-templater/insert-template.png'


def normalize_source(source, file):
    """Restore translation defaults, never alter copy or unregistered pages."""
    if file not in (GOOGLE_KEEP, TEMPLATER):
        return source
    source = FONT.sub(
        r'<link rel="preload" href="\1" as="font" type="font/woff2" crossorigin>',
        source,
    )
    if file == TEMPLATER:
        preload = PRELOAD.search(source)
        if preload:
            before, after = preload.span()
            source = source[:before] + source[after:]
            asset = preload.group(1)
            source = source.replace('src="' + asset + '"', 'src="' + ORIGINAL + '"')
    return source
