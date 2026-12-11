"""Keep route-specific delivery hints out of translated copies.

The original resources remain available and the published HTML retains its
localized content and structure. The reviewed Templater source page can use a
different screenshot hint without copying that hint to other locales.

No page preloads the Noto Sans JP fonts any more: the shared site design sets
a system font stack, so those preloads only competed with the stylesheets.
"""
import re

GOOGLE_KEEP = 'blog/google-keep-shutdown.html'
TEMPLATER = 'obsidian/plugins/templater/index.html'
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
    if file == TEMPLATER:
        preload = PRELOAD.search(source)
        if preload:
            before, after = preload.span()
            source = source[:before] + source[after:]
            asset = preload.group(1)
            source = source.replace('src="' + asset + '"', 'src="' + ORIGINAL + '"')
    return source
