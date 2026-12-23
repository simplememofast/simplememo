"""Put the missing space between words that meet at a link or at emphasis.

Japanese has no spaces between words, so the source has none at the edge of a tag:
「無料です。<a>料金</a>」. In a language that separates words the same markup reads
"free.Prices". The words may belong to two translation entries, so this works on the
finished markup of a page and not on one entry.
"""
import re

SPACED = frozenset({'en', 'es', 'pt-BR', 'id', 'ar', 'tr'})     # letters, numbers and signs
SENTENCES = frozenset({'ko'})                                  # only after a sign: 「Obsidian에」 is one word
KEEP = re.compile(r'<head\b.*?</head>|<!--.*?-->|<(script|style|svg|pre|textarea|title)\b.*?</\1>', re.S | re.I)
TAGS = r'</?(?:a|abbr|b|bdi|cite|code|em|i|kbd|mark|q|s|samp|small|span|strong|time|u)\b[^<>]*>'
LETTER = r'A-Za-z0-9\u00c0-\u024f\u0621-\u063a\u0641-\u064a\u0660-\u0669\u0671-\u06d3'
HANGUL = r'\uac00-\ud7a3'
WORD = rf'[{LETTER}{HANGUL}\u00bf\u00a1]'
EDGE = re.compile('|'.join((
    # A straight quotation mark opens a quotation only when a word follows it.
    rf'(?<=[{LETTER}{HANGUL},;:.!?%)\u00bb\u201d\u060c\u061b\u061f])(?:{TAGS})+(?={WORD}|[(\u00ab\u201c\u2018]|"(?:{TAGS})*{WORD})',
    rf'(?<=:)(?:{TAGS})+(?=[#\[])',                                            # "Tags:</b>#work"
    rf'(?<=[{LETTER}{HANGUL},;:])(?:{TAGS})*<(?:code|kbd)\b[^<>]*>(?=\.\w)',    # "the folder<code>.obsidian"
)))
CLOSING = re.compile(r'(?:</[^<>]*>)*')
WORD_BEFORE = re.compile(rf'[{LETTER}]+$')
WORD_AFTER = re.compile(rf'[{LETTER}]+')
# Parts of one word that stand on both sides of a tag stay together.
ENDINGS = {
    'en': {'s', 'es', 'd', 'ed', 'ing', 'er', 'ers', 'ly', 'st', 'nd', 'rd', 'th'},
    'es': {'s'},           # "es" is also the verb
    'pt-BR': {'s'},
    'id': {'nya', 'kan', 'an', 'lah', 'kah', 'pun', 'ku', 'mu'},
    'tr': set('lar ler ları leri ların lerin larda lerde lardan lerden lara lere larla lerle '
              'ı i u ü yı yi yu yü nı ni nu nü sı si su sü a e ya ye na ne ın in un ün nın nin nun nün '
              'da de ta te nda nde dan den tan ten ndan nden la le yla yle '
              'dır dir dur dür tır tir tur tür daki deki taki teki lı li lu lü lık lik luk lük sız siz suz süz '
              'ım im um üm ınız iniz unuz ünüz ca ce ça çe'.split()),      # "mı" stands alone
    'ar': set(),
}
# و ف ب ك ل and the article are written together with the next word.
ARABIC_PREFIX = re.compile(r'(?:^|[^\u0621-\u064a])(?:[وف]?(?:[بكل](?:ال)?|ال|لل)|[وف])$')


def add_spaces(source, locale):
    """The page with a space where two words of this language touch at a tag."""
    if locale not in SPACED and locale not in SENTENCES:
        return source
    result, last = [], 0
    for kept in KEEP.finditer(source):
        result += [_space(source[last:kept.start()], locale), kept[0]]
        last = kept.end()
    return ''.join(result) + _space(source[last:], locale)


def _space(text, locale):
    def edge(match):
        before, after, tags = text[match.start() - 1], text[match.end()], match[0]
        if locale in SENTENCES and before not in ',;:.!?':
            return tags
        if _one_word(text, match, before, after, locale):
            return tags
        cut = CLOSING.match(tags).end()
        return tags[:cut] + ' ' + tags[cut:]
    return EDGE.sub(edge, text)


def _one_word(text, match, before, after, locale):
    if not re.match(rf'[{LETTER}]', before) or not re.match(rf'[{LETTER}]', after):
        # 1.5 and 10:30 may be split by a tag as well.
        return before in '.,:' and after.isdigit() and text[match.start() - 2:match.start() - 1].isdigit()
    left, right = WORD_BEFORE.search(text, max(0, match.start() - 40), match.start())[0], WORD_AFTER.match(text, match.end())[0]
    if after.isdigit() and left in ('v', 'V'):
        return True
    if locale == 'ar' and ARABIC_PREFIX.search(text[max(0, match.start() - 6):match.start()]):
        return True
    return right in ENDINGS.get(locale, ())
