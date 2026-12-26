"""Put the missing space between words that meet at a link or at emphasis.

Japanese has no spaces between words, so the source has none at the edge of a tag:
「無料です。<a>料金</a>」. In a language that separates words the same markup reads
"free.Prices". The words may belong to two translation entries, so this works on the
finished markup of a page and not on one entry.
"""
import re

SPACED = frozenset({'en', 'es', 'pt-BR', 'id', 'ar', 'tr'})     # letters, numbers and signs
KOREAN = frozenset({'ko'})                                     # after a sign, and between words that are not one: see _korean_word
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
# Korean writes a particle or an ending together with the word before it: 「<b>Obsidian</b>에서」 is one
# word, 「이유는<a>여기</a>」 is two. What is not in this list begins a new word.
_PARTS = ('은 는 이 가 을 를 의 에 께 에게 한테 와 과 도 만 로 으로 로서 으로서 로써 으로써 에서 부터 까지 처럼 보다 마다 '
          '조차 마저 밖에 뿐 대로 만큼 쯤 씩 째 들 끼리 나 이나 라도 이라도 라고 이라고 라는 이라는 란 이란 라 이라 라면 이라면 '
          '라서 이라서 며 이며 고 이고 면 이면 지만 이지만 든 이든 든지 이든지 거나 이거나 다 이다 였다 이었다 인 일 임 인데 인지 '
          '인가 인가요 므로 이므로 야 이야 요 이요 죠 이죠 네요 이네요 여서 이어서 여야 이어야 여도 이어도 였던 이었던 이던 '
          '식 용 형 별 적 화 중 자 당 하고 하며 하면 하면서 하는 하다 하지 하게 하기 하거나 하도록 하려면 하려고 하려는 하여 하므로 '
          '하자 하던 하세요 한 한다 한다면 할 할지 함 해 해서 해야 해도 해요 해보세요 했다 했고 했던 했지만 되고 되며 되면 되는 되다 '
          '되지 되게 되기 되거나 되도록 되어 되므로 된 된다 될 됨 돼 돼요 됐다 됐고 시키고 시키는 시킨 시킬 시켜 받는 받은 받을 받고').split()
KOREAN_ENDING = re.compile(
    r'(?!(?:함께|나에게|하나)$)(?:(?:' + '|'.join(sorted(_PARTS, key=len, reverse=True)) + r'){1,3}|뿐이었고'
    r'|(?:이었|였|했|됐|되었|하였|입|합|됩|뿐입|이었습|였습|했습|됐습|되었습)(?:습)?(?:니다|니까)(?:만)?)')
KOREAN_COUNTER = re.compile(r'(?:점|개|분|초|시간|일|월|년|회|번|명|통|건|배|원|자|장|줄|곳|가지)[가-힣]{0,2}')
KOREAN_WORD = re.compile(rf'[{HANGUL}]+|[A-Za-z]+')
# و ف ب ك ل and the article are written together with the next word.
ARABIC_PREFIX = re.compile(r'(?:^|[^\u0621-\u064a])(?:[وف]?(?:[بكل](?:ال)?|ال|لل)|[وف])$')


def add_spaces(source, locale):
    """The page with a space where two words of this language touch at a tag."""
    if locale not in SPACED and locale not in KOREAN:
        return source
    result, last = [], 0
    for kept in KEEP.finditer(source):
        result += [_space(source[last:kept.start()], locale), kept[0]]
        last = kept.end()
    return ''.join(result) + _space(source[last:], locale)


def _space(text, locale):
    def edge(match):
        before, after, tags = text[match.start() - 1], text[match.end()], match[0]
        if locale in KOREAN and before not in ',;:.!?' and _korean_word(text, match, before):
            return tags
        if _one_word(text, match, before, after, locale):
            return tags
        cut = CLOSING.match(tags).end()
        return tags[:cut] + ' ' + tags[cut:]
    return EDGE.sub(edge, text)


def _korean_word(text, match, before):
    """Whether what follows the tags belongs to the word before them, or is no word at all."""
    word = KOREAN_WORD.match(text, match.end())
    if not word:
        return True        # a bracket or a number follows the word directly
    if '</' in match[0] and re.search(r'<[^/]', match[0]):
        return True        # one button or label ends and the next begins
    return bool(KOREAN_ENDING.fullmatch(word[0]) or before.isdigit() and KOREAN_COUNTER.fullmatch(word[0]))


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
