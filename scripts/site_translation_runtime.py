"""When a translated page may load its message runtime with defer."""
import hashlib
import re
from site_translation_units import Parser, all_nodes

# The message runtime only defines globalThis.SimpleMemoI18n, but as the first
# classic script in <head> it held back the first paint of every translated
# page until its 8-9 KB arrived (mobile lab: FCP about 600 ms -> about 310 ms
# with defer on ko/obsidian/use-cases, ko/obsidian/travel-planning and
# zh-Hant/obsidian/templates). Deferring is only safe when nothing reads the
# runtime before DOMContentLoaded. These digests are the reviewed inline
# scripts that use it only inside event handlers (copy buttons, a click
# delegate); string literals are blanked so every locale shares one digest.
# Any other inline user, such as top-level text tables on tiktok, roadmap,
# ai-tags and the benchmark article, or an edited script, keeps the runtime
# synchronous.
HANDLER_ONLY_RUNTIME_USERS = frozenset({
    'c2ded02582703349',  # obsidian/use-cases copy buttons
    '4b72ba3fe90f88aa',  # obsidian/markdown-guide click delegate
    'baef289fc2019fd4',  # obsidian/templates copy-template
    'c46698b68758bb69',  # obsidian/compare/anytype copy buttons
    '811f7cd1d1ae03f9',  # obsidian/import copy buttons
    'c9cf3163069a4815',  # obsidian/daily-note-plugins copy buttons
    '8c77048f50ddc884',  # templates copy buttons
})
_SCRIPT_LITERAL = re.compile(r'"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'|`[^`]*`')


def runtime_user_digest(body):
    return hashlib.sha256(_SCRIPT_LITERAL.sub('""', body.strip()).encode()).hexdigest()[:16]


def runtime_can_defer(source, localized_scripts=()):
    localized = set(localized_scripts)
    for node in all_nodes(Parser(source).root):
        if node.tag != 'script':
            continue
        src = node.attrs.get('src')
        if src is not None:
            # A localized external script that runs before DOMContentLoaded
            # without waiting for deferred scripts could miss the runtime.
            if src in localized and 'async' not in node.attrs and (
                    'defer' in node.attrs or (node.attrs.get('type') or '') == 'module'):
                continue
            if src in localized:
                return False
            continue
        body = source[node.inner:node.end]
        if 'SimpleMemoI18n' in body and runtime_user_digest(body) not in HANDLER_ONLY_RUNTIME_USERS:
            return False
    return True
