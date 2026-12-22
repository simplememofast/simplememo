"""CSS read as text: which rules of a stylesheet can apply to a page.

A rule is dropped only when a class or id it requires appears nowhere in the page
outside <style> and nowhere in the scripts the page loads; names inside :not(),
:is(), :where(), :has() and similar never count as required. Statements and other
at-rules (@font-face, @keyframes, ...) are always kept, comments are dropped
(1.1 KB gzip of notes the sources keep), and kept rules are copied verbatim (only the
whitespace between rules goes), so the result is reproducible from the same inputs.
"""
from __future__ import annotations
import re
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Names that site scripts set at run time without spelling them out whole.
DYNAMIC = frozenset('''
    open active hidden visible loaded loading menu-open skip-link copied
    copy-error is-active site-chrome-js site-ready in-view is-visible
    is-current is-open focused disabled
'''.split())
GROUPING_AT_RULES = ('@media', '@supports', '@layer', '@container')
NAME_NEUTRAL_FUNCTIONS = re.compile(r':(?:not|is|where|has|matches|-webkit-any|-moz-any|nth-child|nth-last-child|lang|dir|host|host-context|slotted)\(')


def _css_scan(css: str, i: int, stop: str) -> int:
    """Index of the first character in `stop` at bracket depth 0, outside strings and comments."""
    depth, quote, n = 0, '', len(css)
    while i < n:
        c = css[i]
        if quote:
            if c == '\\':
                i += 2
                continue
            if c == quote:
                quote = ''
        elif css.startswith('/*', i):
            end = css.find('*/', i + 2)
            i = n if end < 0 else end + 2
            continue
        elif c in '"\'':
            quote = c
        elif c in '([':
            depth += 1
        elif c in ')]':
            depth = max(0, depth - 1)
        elif depth == 0 and c in stop:
            return i
        i += 1
    return n


def css_blocks(css: str) -> list[tuple[str, str | None]]:
    """Top-level (prelude, body) pairs; body is None for statements and comments."""
    out: list[tuple[str, str | None]] = []
    i, n = 0, len(css)
    while i < n:
        if css[i].isspace():
            i += 1
            continue
        if css.startswith('/*', i):
            end = css.find('*/', i + 2)
            end = n if end < 0 else end + 2
            out.append((css[i:end], None))
            i = end
            continue
        j = _css_scan(css, i, '{;')
        if j >= n:
            out.append((css[i:], None))
            break
        if css[j] == ';':
            out.append((css[i:j + 1], None))
            i = j + 1
            continue
        k, level = j + 1, 1
        while k < n and level:
            k = _css_scan(css, k, '{}')
            if k < n:
                level += 1 if css[k] == '{' else -1
                k += 1
        out.append((css[i:j], css[j + 1:k - 1]))
        i = k
    return out


def css_selectors(prelude: str) -> list[str]:
    out, i = [], 0
    while True:
        j = _css_scan(prelude, i, ',')
        out.append(prelude[i:j])
        if j >= len(prelude):
            return out
        i = j + 1


def required_names(selector: str) -> list[str]:
    s = re.sub(r'/\*.*?\*/', '', selector, flags=re.S)
    s = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', '', s)
    s = re.sub(r'\[[^\]]*\]', '', s)
    while True:
        match = NAME_NEUTRAL_FUNCTIONS.search(s)
        if not match:
            break
        depth, k = 1, match.end()
        while k < len(s) and depth:
            depth += {'(': 1, ')': -1}.get(s[k], 0)
            k += 1
        s = s[:match.start()] + s[k:]
    return re.findall(r'[.#](-?[A-Za-z_][\w-]*)', s)


def prunable(css: str, path: str) -> bool:
    """Whether purge_unused may cut this file. Escapes, @import and closing tags are not
    read here, and every page uses the shared header and footer, so those stay whole."""
    return not (re.search(r'@import|</style|\\[?#a-zA-Z]', css) or Path(path).name == 'site-chrome.css')


@lru_cache(maxsize=2048)
def _blocks_with_names(css: str) -> tuple:
    """css_blocks, plus each selector with the names it requires. Two thousand pages share about
    twenty stylesheets, and reading the text is the slow part, so each text is read once."""
    return tuple(
        (prelude, prelude.strip(), body,
         () if body is None or prelude.strip().startswith('@') else
         tuple((selector, frozenset(required_names(selector))) for selector in css_selectors(prelude)))
        for prelude, body in css_blocks(css))


def purge_unused(css: str, tokens: set[str]) -> str:
    out: list[str] = []
    for prelude, head, body, selectors in _blocks_with_names(css):
        if body is None:
            if not head.startswith('/*'):  # comments carry no rules; the source files keep them
                out.append(prelude)
        elif head.startswith(GROUPING_AT_RULES):
            inner = purge_unused(body, tokens)
            if inner.strip():
                out.append(prelude + '{' + inner + '}')
        elif head.startswith('@'):
            out.append(prelude + '{' + body + '}')
        else:
            kept = [selector for selector, names in selectors if names <= tokens]
            if len(kept) == len(selectors):
                out.append(prelude + '{' + body + '}')
            elif kept:
                out.append(','.join(s.strip() for s in kept) + '{' + body + '}')
    return ''.join(out)


def page_tokens(html: str, root: Path = ROOT) -> set[str]:
    """Every word of the page outside <style> and generated preloads, plus its scripts."""
    text = re.sub(r'<style\b[^>]*>.*?</style>', '', html, flags=re.S)
    text = re.sub(r'<!-- home-perf preload -->.*?<!-- /home-perf preload -->', '', text, flags=re.S)
    text = re.sub(r'<source data-home-perf="image"[^>]*>', '', text)
    for src in re.findall(r'<script\b[^>]*\bsrc="(/[^"?#]+)', text):
        path = root / src.lstrip('/')
        if path.is_file():
            text += '\n' + path.read_text(encoding='utf-8')
    return set(re.findall(r'[A-Za-z0-9_-]+', text))
