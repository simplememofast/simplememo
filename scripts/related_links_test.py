"""scripts/related_links.py の自己試験（python3 scripts/related_links.py --selftest）。

話題の選び方と、ページに欄を書く所を、小さな見本で確かめる。最後に、実際のデータの約束を確かめる。
"""
import contextlib
import copy
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import related_links as links

LABELS = {name + '.html': {'ja': name + 'の話', 'en': 'About ' + name} for name in 'abcdefg'}
DATA = {
    'version': 1,
    'clusters': [
        {'id': 'one', 'pages': ['a.html', 'b.html', 'c.html', 'd.html', 'e.html'], 'lead': {'en': ['e.html', 'd.html', 'c.html']},
         'next': ['f.html', 'g.html']},
        {'id': 'two', 'pages': ['f.html', 'g.html'], 'next': ['a.html']},
    ],
    'next_only': {'g.html': ['ja', 'ko']}, 'without_block': ['g.html'], 'labels': LABELS, 'hold': {},
}
BLOCK = '<section class="related-links" style="x"><h3>関連</h3><ul>OLD</ul></div></section>'


def topic(page, source='ja', existing=('ja', 'en'), **more):
    pages = {locale: ('' if locale == 'ja' else locale + '/') + page for locale in ('ja', 'en', 'ko')}
    return {'source': pages[source], 'sourceLocale': source, 'pages': pages, 'existing': {locale: pages[locale] for locale in existing}, **more}


def site(data=None, hidden=lambda topic, locale: False, manifest=None, topics=None):
    return links.Site(data or DATA, topics or [topic(name) for name in LABELS], manifest or {}, hidden)


def page(block=BLOCK, body='', tail=''):
    return f'<html><body><nav><a href="/b">b</a></nav><main><p>本文{body}</p>{block}{tail}</main></body></html>'


def urls(source):
    return [href for start, stop in links.lists(source) for href in links.LINK.findall(source[start:stop])]


class Choice(unittest.TestCase):
    """どのページを選ぶか。"""

    def choose(self, name, locale='ja', allowed=lambda target: True, links_at_most=6):
        with patch.object(links, 'LINKS', links_at_most):
            return links.choose(DATA['clusters'][0], name, locale, allowed, DATA['next_only'])

    def test_leads_come_first_and_a_page_never_names_itself(self):
        self.assertEqual(self.choose('d.html')[:3], ['a.html', 'b.html', 'c.html'])
        self.assertEqual(self.choose('a.html')[:3], ['b.html', 'c.html', 'd.html'])
        self.assertEqual(self.choose('a.html', 'en')[:3], ['e.html', 'd.html', 'c.html'], '英語の先頭は lead')
        self.assertEqual(self.choose('a.html', 'ko')[:3], ['b.html', 'c.html', 'd.html'], 'lead の無い言語は pages の順')

    def test_every_block_has_a_link_to_the_next_topic(self):
        for name in DATA['clusters'][0]['pages']:
            self.assertTrue({'f.html', 'g.html'} & set(self.choose(name, links_at_most=4)), name)

    def test_a_full_block_does_not_read_unused_titles(self):
        large = {'pages': [f'{number}.html' for number in range(100)], 'next': ['x.html', 'y.html']}
        seen = []

        def allowed(target):
            seen.append(target)
            return True

        chosen = links.choose(large, '0.html', 'ko', allowed)
        self.assertEqual(chosen, ['1.html', '2.html', '3.html', '4.html', '5.html', 'x.html'])
        self.assertCountEqual(seen, chosen)

    def test_the_ring_reaches_every_page_of_the_topic(self):
        # 先頭の3つと次の話題で4本。残る1本が、欄ごとに違うページを指す
        large = {'pages': [f'{number}.html' for number in range(9)], 'next': ['f.html']}
        with patch.object(links, 'LINKS', 5):
            reached = {target for name in large['pages'] for target in links.choose(large, name, 'ja', lambda target: True)}
        self.assertEqual(reached, {*large['pages'], 'f.html'})

    def test_a_page_for_some_languages_stays_out_of_the_others(self):
        self.assertIn('g.html', self.choose('b.html', 'ko') + self.choose('a.html', 'ko'))
        self.assertNotIn('g.html', self.choose('b.html', 'en') + self.choose('a.html', 'en'))

    def test_a_page_that_may_not_be_linked_is_replaced(self):
        self.assertNotIn('a.html', self.choose('d.html', allowed=lambda target: target != 'a.html'))
        self.assertEqual(self.choose('d.html', allowed=lambda target: False), [])


class Writing(unittest.TestCase):
    """ページの欄を書き直す所。"""

    def test_a_block_is_filled_and_a_second_run_changes_nothing(self):
        source = site().render('d.html', 'ja', page())
        self.assertEqual(urls(source), ['/a', '/b', '/c', '/e', '/g', '/f'], '先頭の3つ、その次のページ、次の話題')
        self.assertIn('>aの話</a>', source)
        self.assertNotIn('OLD', source)
        self.assertEqual(site().render('d.html', 'ja', source), source)
        self.assertIn('href="/en/e"', site().render('a.html', 'en', page()))

    def test_main_text_excludes_an_existing_link_but_navigation_does_not(self):
        self.assertNotIn('/a', urls(site().render('d.html', 'ja', page(body='<a href="https://simplememofast.com/a?x=1#y">a</a>'))))
        self.assertIn('/b', urls(site().render('d.html', 'ja', page())), '本文の外（ナビ）のリンクは数えない')

    def test_a_planned_link_only_excludes_the_destination_in_the_file_receiving_it(self):
        planned = {'en/d.html': [{'before': 'x', 'wraps': [{'href': '/en/a?src=guide#setup'}]}]}
        pages = site(manifest=planned)
        self.assertNotIn('/en/a', urls(pages.render('d.html', 'en', page())))
        self.assertIn('/a', urls(pages.render('d.html', 'ja', page())))
        self.assertIn('/en/a', urls(pages.render('c.html', 'en', page())))

    def test_plans_for_different_languages_do_not_cancel_each_other(self):
        planned = {'d.html': [{'wraps': [{'href': '/a'}, {'href': '/b'}]}],
                   'en/d.html': [{'wraps': [{'href': '/en/c'}]}]}
        pages = site(manifest=planned)
        self.assertEqual(urls(pages.render('d.html', 'ja', page())), ['/c', '/e', '/g', '/f'])
        en = urls(pages.render('d.html', 'en', page()))
        self.assertIn('/en/a', en)
        self.assertIn('/en/b', en)
        self.assertNotIn('/en/c', en)

    def test_a_page_out_of_search_is_not_linked(self):
        hidden = lambda topic, locale: topic['source'] == 'a.html' and locale == 'ja'
        self.assertNotIn('/a', urls(site(hidden=hidden).render('d.html', 'ja', page())))
        self.assertIn('/en/a', urls(site(hidden=hidden).render('d.html', 'en', page())))

    def test_a_missing_block_goes_before_the_author_and_the_sources(self):
        tail = '\n<aside class="author-bio">著者</aside>\n<section class="references">出典</section>\n'
        source = site().render('d.html', 'ja', page(block='', tail=tail))
        self.assertLess(source.index('class="related-links"'), source.index('author-bio'))
        self.assertEqual(site().render('d.html', 'ja', source), source)
        self.assertEqual(links.lists(site().render('g.html', 'ja', page(block=''))), [], 'without_block のページには足さない')

    def test_a_measured_page_keeps_its_block_and_gets_no_new_link(self):
        held = {**DATA, 'hold': {'ja': {'a.html': 'an-experiment'}}}
        self.assertEqual(site(held).render('a.html', 'ja', page()), page())
        self.assertNotIn('/a', urls(site(held).render('d.html', 'ja', page())))
        self.assertIn('/en/a', urls(site(held).render('d.html', 'en', page())), '測っていない言語には影響しない')

    def test_a_page_this_tool_cannot_decide_is_an_error(self):
        with self.assertRaisesRegex(ValueError, 'どの話題にも無い'):
            site(topics=[*(topic(name) for name in LABELS), topic('z.html')]).render('z.html', 'ja', page())
        with self.assertRaisesRegex(ValueError, '2つある'):
            site().render('d.html', 'ja', page(block=BLOCK + BLOCK))
        notes = '<section class="related-links"><h2>集計方法</h2><p><a href="/a">a</a></p></section>'
        self.assertEqual(site().render('g.html', 'ja', page(block=notes)), page(block=notes), '一覧の無い欄は、この道具の物ではない')


class Translation(unittest.TestCase):
    """訳のページ。名前は、その言語のタイトルから作る。"""

    def use(self, data=None, topics=None):
        return patch.object(links, 'load', return_value=site(data, topics=topics))

    def test_labels_are_left_out_of_the_text_to_translate(self):
        with self.use():
            source = links.strip(site().render('d.html', 'ja', page()), 'd.html')
            self.assertEqual([source[start:stop] for start, stop in links.lists(source)], [''])
            self.assertIn('<h3>関連</h3>', source, '見出しは訳す')
            self.assertEqual(links.strip(page(), 'unknown.html'), page())

    def test_links_are_named_after_the_pages_of_that_language(self):
        built = {f'ko/{name}.html': f'<title>{name} 사용법｜설정 &amp; 예시</title>' for name in 'abcdefg'}
        with self.use(), patch.object(links, 'title_on_disk', side_effect=AssertionError('いっしょに作ったページを読む')):
            source = links.fill(page(block=BLOCK.replace('OLD', '')), 'ko/d.html', built)
        self.assertEqual(urls(source)[:3], ['/ko/a', '/ko/b', '/ko/c'])
        self.assertIn('>a 사용법</a>', source)

    def test_a_translated_page_keeps_the_topic_link_until_it_has_its_own_inline_link(self):
        built = {f'ko/{name}.html': f'<title>{name} 사용법</title>' for name in 'abcdefg'}
        planned = {'d.html': [{'wraps': [{'href': '/a'}]}]}
        with patch.object(links, 'load', return_value=site(manifest=planned)):
            source = links.fill(page(), 'ko/d.html', built)
            self.assertIn('/ko/a', urls(source))
            self.assertEqual(links.fill(source, 'ko/d.html', built), source)
            linked = page(body='<a href="/ko/a#setup">설정</a>')
            self.assertNotIn('/ko/a', urls(links.fill(linked, 'ko/d.html', built)))
        planned['ko/d.html'] = [{'wraps': [{'href': '/ko/a'}]}]
        with patch.object(links, 'load', return_value=site(manifest=planned)):
            self.assertNotIn('/ko/a', urls(links.fill(page(), 'ko/d.html', built)))

    def test_a_page_that_is_not_there_yet_is_skipped(self):
        titles = {'ko/b.html': 'B', 'ko/c.html': 'C'}
        with self.use(), patch.object(links, 'title_on_disk', side_effect=titles.get):
            self.assertEqual(urls(links.fill(page(), 'ko/d.html', {})), ['/ko/b', '/ko/c'])

    def test_a_translation_of_a_measured_page_keeps_the_block_as_translated(self):
        held = {**DATA, 'hold': {'ja': {'a.html': 'an-experiment'}}}
        with self.use(held), patch.object(links, 'title_on_disk', return_value='T'):
            self.assertEqual(links.strip(page(), 'a.html'), page())
            self.assertEqual(links.fill(page(), 'ko/a.html', {}), page())
            self.assertIn('/ko/a', urls(links.fill(page(), 'ko/d.html', {})), '測っているのは日本語のページだけ')

    def test_headline(self):
        for title, wanted in (
                ('옵시디언 그래프 뷰 사용법｜필터 설정', '옵시디언 그래프 뷰 사용법'),
                ('Captioo y SimpleMemo | Diferencias', 'Captioo y SimpleMemo'),
                ('¿Qué es PKM — y para qué sirve?', '¿Qué es PKM?'),
                ('AI自動標籤｜用聲音記錄。― SimpleMemo', 'AI自動標籤'),
                ('Tareas pendientes - guía', 'Tareas pendientes'),
                ('Plug-in de Obsidian: guía', 'Plug-in de Obsidian: guía')):
            self.assertEqual(links.headline(title), wanted)


class Command(unittest.TestCase):
    def test_check_fails_until_the_blocks_are_written(self):
        with tempfile.TemporaryDirectory() as folder:
            root, topics = Path(folder), [topic(name) for name in LABELS]
            for entry in topics:
                for file in entry['existing'].values():
                    (root / file).parent.mkdir(exist_ok=True)
                    (root / file).write_text(page(), encoding='utf-8')
            real = links.Site(DATA, topics, {}, lambda *_: False, root=root)
            with (patch.object(links, 'load', return_value=real), patch.object(links, 'ROOT', root),
                  contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as names):
                self.assertEqual(links.run(write=False), 1)
                self.assertIn('関連コンテンツの欄が古い: en/d.html', names.getvalue())
                self.assertEqual((root / 'd.html').read_text(encoding='utf-8'), page(), '--check は書かない')
                self.assertEqual([links.run(write=True), links.run(write=False)], [0, 0])


class Data(unittest.TestCase):
    def test_mistakes_in_the_data_are_named(self):
        known = set(LABELS)
        links.validate(DATA, known)
        for change, message in (
                (lambda d: d['clusters'][1]['pages'].append('a.html'), 'one と two の両方'),
                (lambda d: d['clusters'][0]['lead']['en'].append('g.html'), 'lead の g.html'),
                (lambda d: d['clusters'][0].update(lead={'ja': ['a.html']}), 'lead の ja'),
                (lambda d: d['clusters'][0]['next'].append('b.html'), 'next の b.html'),
                (lambda d: d['labels'].pop('c.html'), 'c.html: labels'),
                (lambda d: d['labels'].update(z={'ja': 'z', 'en': 'z'}), 'labels だけ'),
                (lambda d: d['next_only'].update({'c.html': ['ja']}), 'next_only'),
                (lambda d: d['without_block'].append('z.html'), 'without_block'),
                (lambda d: d['hold'].update(ja={'z.html': 'x'}), 'z.html: data/i18n/pages.json'),
                (lambda d: d['hold'].update(xx={}), '知らない言語')):
            broken = copy.deepcopy(DATA)
            change(broken)
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                links.validate(broken, known)

    def test_every_page_of_a_topic_can_be_reached_from_its_topic(self):
        """実際のデータ。検索に出すページが、欄からも本文からも一本も受け取らないことが無いように。"""
        real = links.load()
        for locale in links.WRITTEN:
            reached = set()
            for name, language, path in real.pages():
                if language == locale:
                    source = path.read_text(encoding='utf-8')
                    reached |= links.body_links(source, real.files[name]['pages'][locale]) | {
                        links.canonical(href) for href in urls(source)}
            alone = [name for name in real.home if locale in real.files[name]['existing']
                     and links.canonical(links.page_url(real.files[name]['pages'][locale])) not in reached
                     and not real.hidden(real.files[name], locale)]
            self.assertEqual(alone, [], locale)


def main():
    suite = unittest.defaultTestLoader.loadTestsFromName(__name__)
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1
