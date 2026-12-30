"""Samples to copy, in the language of the reader.

The translation catalogs leave <pre>, <code>, <kbd> and <samp> as they are, because most of them
hold commands and file names. Some hold words that the reader is meant to copy: a meeting template
in Japanese is of no use on a Korean page. data/i18n/code/<locale>.json gives such samples whole,
so that a heading, a property name and the query that reads it stay consistent:

  {"<first 20 digits of the sha256 of the text>": {"source": "…", "text": "…"}}

A sample without an entry stays as it is on every page. An entry applies wherever the text occurs.
"""
import hashlib
import html
import json
import re
from functools import lru_cache
from pathlib import Path
from site_translation_units import document_nodes

ROOT = Path(__file__).resolve().parent.parent
TABLES = ROOT / 'data/i18n/code'
TAGS = ('pre', 'code', 'kbd', 'samp')
SAMPLE_START = re.compile(r'<(?:' + '|'.join(TAGS) + ')', re.I)
# What a sample must keep for the program that reads it, whatever the language.
# A Japanese sentence goes on right after an address, without a space.
FIXED = re.compile(r'\{\{.*?\}\}|<%.*?%>|\$\{.*?\}|https?://[^\s（）「」、。]+|^\s*(?:```+\S*|---+|[-*+] \[.\]|[-*+]|\d+\.|#{1,6})(?=\s|$)|\[\[|\]\]', re.M)
JAPANESE = re.compile(r'[\u3040-\u30ff\u3400-\u9fff]')
# {{date:YYYY年M月D日(ddd)}} is {{date:D [de] MMMM [de] YYYY (ddd)}} in Spanish: other words, same parts.
WRITTEN_DATE = re.compile(r'(?:YYYY年|M{1,2}月|D{1,2}日)+(?:\(d{3,4}\))?')
DATE_FORMAT = re.compile(r'(?:YYYY|M{1,4}|D{1,2}|d{3,4}|\[[^][{}<>"%]*\]|[ ,./()年月日년월일])+')


def same_date(source, text):
    """Is this the same placeholder, with its date written in the order and words of another language?"""
    date = WRITTEN_DATE.search(source)
    before, after = (source[:date.start()], source[date.end():]) if date else (source, '')
    if not date or len(text) <= len(before) + len(after) or not (text.startswith(before) and text.endswith(after)):
        return False
    written = text[len(before):len(text) - len(after)]

    def parts(value):   # Y, M, D and d, without the literal words in [ ]
        return sorted(run[0] for run in re.findall(r'Y+|M+|D+|d+', re.sub(r'\[[^]]*\]', '', value)))
    return bool(DATE_FORMAT.fullmatch(written)) and parts(written) == parts(date[0])


def same_role(source, text):
    """Is this the same address or placeholder, with only its Japanese words translated?

    https://github.com/ユーザー名/リポジトリ名.git names two placeholders, and {{date:M月D日}} is a
    date in Japanese order. Everything else in them belongs to the program.
    """
    if source == text or not JAPANESE.search(source):
        return source == text
    if source.startswith(('{{', '<%')):
        return same_date(source, text)
    parts, others = source.split('/'), text.split('/')
    tails = [JAPANESE.split(part)[-1] for part in parts]   # the ".git" of リポジトリ名.git
    return len(parts) == len(others) and all(
        a == b or (JAPANESE.search(a) and b.endswith(tail) and b != tail) for a, b, tail in zip(parts, others, tails))


def key(text):
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def samples(source):
    """[(start, end, tag, text)] of the samples that hold nothing but text, in positions of source."""
    if not SAMPLE_START.search(source):
        return []
    found, inside = [], []
    for node in document_nodes(source):
        if node.tag not in TAGS or any(a <= node.start < b for a, b in inside):
            continue
        inner = node
        while [c.tag for c in inner.children] == ['code']:   # <pre><code>…</code></pre>
            inner, = inner.children
        inside.append((node.start, node.stop))
        if inner.children and all(c.tag == '#text' for c in inner.children):
            found.append((inner.inner, inner.end, node.tag, html.unescape(source[inner.inner:inner.end])))
    return found


@lru_cache(maxsize=None)
def table(locale):
    path = TABLES / (locale + '.json')
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}


def localize(source, locale, entries=None):
    entries = table(locale) if entries is None else entries
    for start, end, _, text in reversed(samples(source) if entries else []):
        entry = entries.get(key(text))
        if entry:
            source = source[:start] + html.escape(entry['text'], quote=False) + source[end:]
    return source


def problems(entries):
    """Why these entries may not be used. [] when they are sound."""
    found = []
    for digest, entry in entries.items():
        source, text = entry['source'], entry['text']
        if key(source) != digest:
            found.append(digest + ': the key is not the digest of the source')
        elif not text.strip():
            found.append(digest + ': empty')
        elif len(FIXED.findall(source)) != len(FIXED.findall(text)) or not all(
                map(same_role, FIXED.findall(source), FIXED.findall(text))):
            found.append(digest + ': headings, lists, links or placeholders differ from the source')
    return found
