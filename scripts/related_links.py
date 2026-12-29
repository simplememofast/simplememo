#!/usr/bin/env python3
"""ページの下にある「関連コンテンツ」の欄を、話題ごとに作る。

  python3 scripts/related_links.py --write     # 日本語と英語の編集ページの欄を作り直す
  python3 scripts/related_links.py --check     # 古い欄があれば 1 で終わる（書かない）
  python3 scripts/related_links.py --report    # どのページが何本受け取るか、名前がタイトルから離れていないか
  python3 scripts/related_links.py --selftest

2026-12-22 まで、この欄は記事の内容にかかわらず同じ4〜5ページ（/captio-alternative/、/vs/、/guides/、
/faq、/blog/ など）を指していた。日英だけで300ページを超え、検索でよく読まれるページほど、内側からの
リンクが少なかった。いまは data/topic-clusters.json の話題（cluster）から決める。

  1. その話題でいちばん読まれているページ（pages の先頭3つ。言語ごとに違うときは lead）
  2. 話題の中で、自分の次に並ぶページ（どのページにも、必ずどこかから届くようにする）
  3. 次に読む話題（next）から1つ。足りない分も next で埋める

欄に入れないもの: 自分、本文ですでにリンクしているページ、data/editorial-internal-links.json でこの言語の本文に
リンクを足す予定のページ、検索に出さないページ、測定の途中のページ（hold）。

日本語と英語の編集ページは、この道具が書く。話題に入れたページに欄が無ければ、本文の終わりに足す
（without_block のページは足さない）。訳のページは、build_site_translations.py がこのモジュールを呼んで作る。
元のページの欄は訳さず（strip）、訳のページのタイトルから名前を付ける（fill）ので、訳の追加は要らない。
"""
import argparse
import html
import json
import re
import sys
from collections import Counter
from functools import lru_cache
from itertools import islice
from pathlib import Path

from editorial_internal_links import canonical, load_manifest
from localization_registry import LOCALES, ROOT, groups, page_noindex, page_url

TOPICS = ROOT / 'data/topic-clusters.json'
WRITTEN = ('ja', 'en')  # 名前を labels に書いておく言語。ほかの言語は、そのページのタイトルから作る
LEADS, LINKS = 3, 6
STYLE = ('display:inline-flex;align-items:center;padding:8px 16px;font-size:.875rem;color:var(--accent,#6ab4ff);'
         'border:1px solid var(--border-highlight,rgba(100,180,255,0.22));border-radius:8px;text-decoration:none;'
         'min-height:48px;transition:all .25s ease;')
SECTION = re.compile(r'<section class="related-links[^"]*"[^>]*>(?:(?!</section>).)*</section>', re.S)
LIST = re.compile(r'<ul\b[^>]*>(?P<items>(?:(?!</ul>).)*)</ul>', re.S)
# 本文の終わり。著者と出典の欄は、いちばん後ろのまま残す
TAIL = re.compile(r'(?:\s*<aside class="author-bio"(?:(?!</aside>).)*</aside>|\s*<section class="references"(?:(?!</section>).)*</section>)*\s*</main>', re.S)
HEADINGS = {'ja': '関連コンテンツ', 'en': 'Related Content'}  # 訳は data/i18n/translations/ にある
EMPTY = '''
    <section class="related-links" style="margin-top:3rem;padding-top:2rem;border-top:1px solid var(--border,rgba(100,160,220,0.10));">
      <h3 style="font-size:1rem;font-weight:700;margin-bottom:1rem;">{heading}</h3>
      <ul style="list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:8px;"></ul>
    </section>'''
LINK = re.compile(r'<a\b[^>]*?\shref="([^"]+)"', re.S)
MAIN = re.compile(r'<main\b.*</main>', re.S)
TITLE = re.compile(r'<title>(.*?)</title>', re.S)
CUT = re.compile(r'\s*[|｜]\s*|\s+[—―–-]\s+|[—―]\s+|\s+[—―]')


def validate(data, known):
    """データの形を確かめ、{ページ: 話題} を返す。known は登録簿にある日本語のファイル名。"""
    problems, home = [], {}
    if data.get('version') != 1:
        problems.append('version は 1')
    for cluster in data['clusters']:
        name, pages = cluster['id'], cluster['pages']
        for page in pages:
            if page in home:
                problems.append(f'{page}: {home[page]["id"]} と {name} の両方にある')
            home[page] = cluster
        for locale, leads in cluster.get('lead', {}).items():
            if locale not in LOCALES or locale == 'ja':
                problems.append(f'{name}: lead の {locale} は使えない（日本語の順番は pages で決める）')
            problems += [f'{name}: lead の {page} が pages に無い' for page in leads if page not in pages]
        problems += [f'{name}: next の {page} は同じ話題のページ' for page in cluster['next'] if page in pages]
    onward = {page for cluster in data['clusters'] for page in cluster['next']}
    linked = set(home) | onward
    problems += [f'{page}: next_only にあるが、どの next にも無い' for page in sorted(set(data['next_only']) - onward)]
    problems += [f'{page}: without_block にあるが、どの話題にも無い' for page in sorted(set(data['without_block']) - set(home))]
    problems += [f'{page}: data/i18n/pages.json に無い'
                 for page in sorted(linked | {page for held in data['hold'].values() for page in held}) if page not in known]
    problems += [f'{page}: labels に ja と en が要る' for page in sorted(linked)
                 if any(not data['labels'].get(page, {}).get(locale, '').strip() for locale in WRITTEN)]
    problems += [f'{page}: labels だけにある' for page in sorted(set(data['labels']) - linked)]
    if set(data['hold']) - set(LOCALES) or {name for names in data['next_only'].values() for name in names} - set(LOCALES):
        problems.append('hold と next_only に、知らない言語がある')
    if problems:
        raise ValueError('data/topic-clusters.json: ' + '; '.join(problems[:12]))
    return home


def after(items, item):
    """item の次から一周した並び。item が無ければそのまま。"""
    at = items.index(item) + 1 if item in items else 0
    return items[at:] + items[:at]


def choose(cluster, page, locale, allowed, next_only=()):
    """この欄に入れるページ。allowed(ページ) が偽の物は飛ばす。"""
    further = [target for target in cluster['next'] if target not in next_only or locale in next_only[target]]
    leads = cluster.get('lead', {}).get(locale, cluster['pages'])
    # プレビューでは候補の判定ごとに別のHTMLを読むことがある。欄が埋まったら残りは読まない。
    chosen = list(islice((target for target in leads if target != page and allowed(target)), min(LEADS, LINKS)))
    if len(chosen) == LINKS:
        return chosen
    ring = (target for target in after(cluster['pages'], page) if target != page and target not in chosen and allowed(target))
    start = cluster['pages'].index(page) % max(1, len(further))
    onward = (target for target in further[start:] + further[:start] if target != page and allowed(target))
    first = next(onward, None)
    slots = LINKS - len(chosen) - (1 if first is not None else 0)
    chosen.extend(islice(ring, slots))
    if first is not None:
        chosen.append(first)
        chosen.extend(islice(onward, LINKS - len(chosen)))
    return chosen


def lists(source):
    """この欄のリンクが並ぶ所の (始まり, 終わり)。リンクの一覧を持たない欄（集計方法の案内など）は数えない。"""
    found = []
    for section in SECTION.finditer(source):
        found += [match.span('items') for match in LIST.finditer(source, section.start(), section.end())]
    return found


def body_links(source, file):
    """本文（main）にあるリンク先。この欄の中のリンクは数えない。"""
    main = MAIN.search(source)
    text = SECTION.sub('', main[0] if main else source)
    return {canonical(href, file) for href in LINK.findall(text)} - {None}


def headline(title):
    """タイトルのうち、補足（「｜」や「 — 」の後）より前。訳のページの、リンクの名前にする。"""
    head = CUT.split(title.strip())[0].strip()
    return head + '?' if '¿' in head and '?' not in head else head


def title_on_disk(file):
    path = ROOT / file
    found = TITLE.search(path.read_text(encoding='utf-8')) if path.is_file() else None
    return html.unescape(found[1]).strip() if found else None


class Site:
    """登録簿と話題のデータから、1ページずつ欄を作る。ページの名前は、日本語のファイル名で持つ。"""

    def __init__(self, data, topics, manifest, hidden, root=ROOT):
        self.root, self.data, self.hidden = root, data, hidden
        self.home = validate(data, {topic['pages']['ja'] for topic in topics})
        self.files = {topic['pages']['ja']: topic for topic in topics}
        self.owner = {file: (topic['pages']['ja'], locale) for topic in topics for locale, file in topic['pages'].items()}
        # 本文リンクは実際に挿入するファイルだけで重複を避ける。別の言語には同じリンクが入るとは限らない。
        self.planned = {
            file: {canonical(wrap['href'], file) for patch in patches for wrap in patch['wraps']}
            for file, patches in manifest.items()
        }

    def held(self, page, locale):
        """測定の途中のページか。ここへのリンクを増やさない。"""
        return page in self.data['hold'].get(locale, {})

    def kept(self, page, locale):
        """欄をそのまま残すページか。訳のページは、元のページの欄を写すので、元のページと同じに扱う。"""
        topic = self.files[page]
        return self.held(page, locale) or (locale not in topic['existing'] and self.held(page, topic['sourceLocale']))

    def targets(self, page, locale, source, name=lambda target: True):
        file = self.files[page]['pages'][locale]
        linked = body_links(source, file) | self.planned.get(file, set())

        def allowed(target):
            other = self.files[target]['pages'][locale]
            return not (self.held(target, locale) or canonical(page_url(other)) in linked
                        or self.hidden(self.files[target], locale)) and bool(name(target))
        return choose(self.home[page], page, locale, allowed, self.data['next_only'])

    def items(self, page, locale, source, title=None):
        """欄に並ぶリンク。title(ファイル) は、そのページのタイトルか None（まだ無いページ）。"""
        @lru_cache(maxsize=None)  # この欄の候補判定と出力だけで共有する
        def name(target):
            if locale in WRITTEN:
                return self.data['labels'][target][locale]
            text = title(self.files[target]['pages'][locale])
            return text and headline(text)
        rows = ''.join(f'    <li><a href="{page_url(self.files[target]["pages"][locale])}" style="{STYLE}">'
                       f'{html.escape(name(target), quote=False)}</a></li>\n'
                       for target in self.targets(page, locale, source, name))
        return '\n' + rows + '  '

    def list_of(self, file, source):
        """この道具が中身を決める一覧の位置。無ければ None。"""
        page, _ = self.owner[file]
        blocks = lists(source)
        if not blocks:
            return None
        if page not in self.home:
            raise ValueError(f'{file}: 関連コンテンツの欄があるのに、data/topic-clusters.json のどの話題にも無い')
        if len(blocks) > 1:
            raise ValueError(f'{file}: 関連コンテンツの欄が2つある')
        return blocks[0]

    def replace(self, file, source, items):
        """一覧の中身を items(ページ, 言語, ページの中身) に替えたページ。欄の無いページと、残すページは、そのまま返す。"""
        page, locale = self.owner[file]
        if self.kept(page, locale):
            return source
        found = self.list_of(file, source)
        return source if not found else source[:found[0]] + items(page, locale, source) + source[found[1]:]

    def render(self, page, locale, source):
        """日本語か英語の編集ページの、欄を作り直したもの。欄が無ければ足す。"""
        file = self.files[page]['pages'][locale]
        if page in self.home and page not in self.data['without_block'] and not self.kept(page, locale) and not lists(source):
            end = TAIL.search(source)
            if not end:
                raise ValueError(f'{file}: </main> が無いので、関連コンテンツの欄を足せない')
            source = source[:end.start()] + EMPTY.format(heading=HEADINGS[locale]) + source[end.start():]
        return self.replace(file, source, self.items)

    def pages(self):
        for page, topic in self.files.items():
            for locale in WRITTEN:
                if locale in topic['existing']:
                    yield page, locale, self.root / topic['existing'][locale]


def out_of_search(topic, locale):
    return locale in topic.get('noindex', ()) or page_noindex(ROOT / topic['existing'].get(locale, topic['source']))


@lru_cache(maxsize=1)
def load():
    return Site(json.loads(TOPICS.read_text(encoding='utf-8')), groups(), load_manifest(), out_of_search)


# ── 訳のページ（build_site_translations.py が呼ぶ） ──────────────────

def strip(source, file):
    """訳す前の元のページ。この道具が作り直すリンクを抜く（訳す文に数えない）。"""
    site = load()
    return site.replace(file, source, lambda *_: '') if file in site.owner else source


def fill(source, file, documents):
    """訳のページの欄に、その言語のリンクを入れる。documents は、いっしょに作っている {ファイル: 中身}。"""
    site = load()
    if file not in site.owner:
        return source

    def title(other):
        if other not in documents:
            return title_on_disk(other)
        return html.unescape(TITLE.search(documents[other])[1]).strip()
    return site.replace(file, source, lambda page, locale, text: site.items(page, locale, text, title))


# ── コマンド ────────────────────────────────────────

def report(site):
    received = {locale: Counter() for locale in WRITTEN}
    blocks = Counter()
    for page, locale, path in site.pages():
        source = path.read_text(encoding='utf-8')
        if lists(site.render(page, locale, source)) and not site.kept(page, locale):
            blocks[locale] += 1
            received[locale].update(site.targets(page, locale, source))
    for locale in WRITTEN:
        print(f'{locale}: 欄 {blocks[locale]}、リンク {sum(received[locale].values())}、届くページ {len(received[locale])}')
        for page, count in received[locale].most_common():
            print(f'  {count:3} {page_url(site.files[page]["pages"][locale])}')
    print('名前がタイトルの言葉から離れたページ（見直しの候補）:')
    for page, label in site.data['labels'].items():
        for locale in WRITTEN:
            title = title_on_disk(site.files[page]['pages'][locale]) or ''
            words = {word for word in re.findall(r'[A-Za-z0-9]{3,}|[ァ-ヶー]{2,}|[一-鿿]{2,}', label[locale])}
            if words and not any(word.lower() in title.lower() for word in words):
                print(f'  {locale} {page}: {label[locale]} ← {title}')


def run(write):
    site, stale = load(), []
    for page, locale, path in site.pages():
        source = path.read_text(encoding='utf-8')
        wanted = site.render(page, locale, source)
        if wanted != source:
            stale.append(str(path.relative_to(ROOT)))
            if write:
                path.write_text(wanted, encoding='utf-8')
    for file in stale if not write else ():
        print('関連コンテンツの欄が古い: ' + file, file=sys.stderr)
    print(f'関連コンテンツの欄: {len(stale)}ページを{"書いた" if write else "直す必要がある"}')
    return 1 if stale and not write else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    for name in ('write', 'check', 'report', 'selftest'):
        mode.add_argument('--' + name, action='store_true')
    args = parser.parse_args()
    if args.selftest:
        import related_links_test
        return related_links_test.main()
    if args.report:
        return report(load())
    return run(args.write)


if __name__ == '__main__':
    raise SystemExit(main())
