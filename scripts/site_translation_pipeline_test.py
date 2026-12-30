"""Regression tests for translated links, FAQ data, program messages and output."""
import hashlib
import html
import json
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import build_site_translations as build
import site_translation_code as code
import site_translation_dynamic as dynamic
from site_translation_units import collect, collect_extra, prepare_source, examples_for, source_language
from site_translation_validation import render, validate
from site_translation_faq import synchronize
from site_translation_spacing import add_spaces
from faq_question_audit import audit_page


def script_body(output):
    # Where a browser ends the first JSON-LD element: "</script" followed by
    # whitespace, "/" or ">", in any letter case.
    return re.search(r'<script type="application/ld\+json">(.*?)</script(?=[\t\n\r\f />])', output, re.S | re.I)[1]


class TranslationPipelineTests(unittest.TestCase):
    def test_schema_offsets_are_reused_but_each_language_gets_its_own_payload(self):
        source = '<script type="application/ld+json">{"inLanguage":"ja"}</script>'
        build.schema_ranges.cache_clear()
        self.addCleanup(build.schema_ranges.cache_clear)
        with patch.object(build, 'document_nodes', wraps=build.document_nodes) as parse:
            for locale in ('ar', 'en'):
                page = SimpleNamespace(locale=locale, file=locale + '/index.html')
                payloads = {}
                start, end, value = build.structured_data(page, source, payloads)[0]
                self.assertEqual(json.loads(value), {'inLanguage': locale})
                self.assertEqual(payloads[start, end], {'inLanguage': 'ja'})
                payloads[start, end]['extra'] = True
            self.assertEqual(parse.call_count, 1)
            self.assertEqual(build.schema_ranges('<p>Changed</p>' + source)[0][0], start + len('<p>Changed</p>'))
            self.assertEqual(parse.call_count, 2)

    def test_text_without_sample_tags_needs_no_sample_parse(self):
        source = '<style>p{color:red}</style><p>pre, code, kbd, samp</p>'
        with patch.object(code, 'document_nodes', side_effect=AssertionError):
            self.assertEqual(code.samples(source), [])
        for tag in code.TAGS:
            sample, = code.samples(f'<{tag.upper()} class="x">Hello</{tag}>')
            self.assertEqual(sample[2:], (tag, 'Hello'))

    def test_attributes_and_raw_style_urls_share_the_original_offsets(self):
        page = SimpleNamespace(locale='en', canonical='https://example.com/en/', routes={},
                               source_file='blog/sample.html', file='en/sample.html', scripts={})
        source = '<img src="1.png"><style>p{background:url("2&amp;.png")}</style><img src="3.png">'
        with patch.object(build, 'document_nodes', wraps=build.document_nodes) as parse:
            self.assertEqual(build.localize_addresses(page, source),
                             '<img src="/blog/1.png"><style>p{background:url("/blog/2&amp;.png")}</style>'
                             '<img src="/blog/3.png">')
            self.assertEqual(parse.call_count, 1)

    def test_ordered_edits_preserve_adjacent_nested_and_overlapping_replacements(self):
        source = 'abcde日'
        for edits in ([], [(0, 1, ''), (1, 1, '先'), (1, 2, 'long'), (5, 6, '本')],
                      [(1, 4, 'x'), (2, 5, 'y')]):
            expected = source
            for start, end, value in reversed(edits):
                expected = expected[:start] + value + expected[end:]
            self.assertEqual(build.apply_edits(source, edits), expected)
        self.assertEqual(build.replace_ranges(source, [(2, 3, 'C'), (1, 4, 'bcd!')], 'example'), 'abCd!e日')

    def test_samples_to_copy_are_given_in_the_language_of_the_page(self):
        note = '# 会議\n\n- [ ] {{date}} の <要点>\n[[議事録]]'
        entries = {code.key(note): {'source': note, 'text': '# 회의\n\n- [ ] {{date}} <요점>\n[[회의록]]'},
                   code.key('日記/'): {'source': '日記/', 'text': '일기/'}}
        page = ('<p>フォルダー<code>日記/</code>と<code>Inbox.md</code></p>'
                '<pre class="a"><code># 会議\n\n- [ ] {{date}} の &lt;要点&gt;\n[[議事録]]</code></pre>'
                '<pre><span>日記/</span> 日記/</pre>')
        self.assertEqual(code.problems(entries), [])
        self.assertEqual(code.localize(page, 'ko', entries),
                         '<p>フォルダー<code>일기/</code>と<code>Inbox.md</code></p>'
                         '<pre class="a"><code># 회의\n\n- [ ] {{date}} &lt;요점&gt;\n[[회의록]]</code></pre>'
                         '<pre><span>日記/</span> 日記/</pre>')

    def test_uri_example_translates_the_values_and_keeps_the_javascript_and_evidence(self):
        group = next(g for g in build.groups() if g['source'] == 'obsidian/uri-scheme/index.html')
        source = (build.ROOT / group['source']).read_text(encoding='utf-8')

        def examples(page):
            return [s for _, _, tag, s in code.samples(page) if tag == 'pre']

        original = examples(source)
        example, = [s for s in original if s.startswith('const vault = encodeURIComponent')]
        for locale in group['pages']:
            if locale == 'ja':
                continue
            with self.subTest(locale=locale):
                sample = code.table(locale)[code.key(example)]['text']
                values = re.findall(r"encodeURIComponent\('([^'\n]+)'\)", sample)
                self.assertEqual(len(values), 3)
                self.assertRegex(values[1], r'^[^/]+/[^/]+ [^/]+$')
                self.assertIn(r' # & ? + % / =\n', values[2])
                self.assertNotRegex(sample, r'練習Vault|ノート/|日本語 メモ|二行目')
                def structure(s):
                    return re.sub(r"encodeURIComponent\('[^'\n]+'\)", 'encodeURIComponent()', s)
                self.assertEqual(structure(sample), structure(example))
                self.assertEqual(examples(code.localize(source, locale)),
                                 [sample if s == example else s for s in original])

    def test_a_sample_translation_that_breaks_the_note_is_refused(self):
        source = '# 会議\n- [ ] {{date}}\n[[議事録]]'
        for text in ('회의\n- [ ] {{date}}\n[[회의록]]', '# 회의\n- {{date}}\n[[회의록]]',
                     '# 회의\n- [ ] {{날짜}}\n[[회의록]]', '# 회의\n- [ ] {{date}}\n회의록', ' '):
            with self.subTest(text=text):
                self.assertTrue(code.problems({code.key(source): {'source': source, 'text': text}}))
        self.assertTrue(code.problems({'0' * 20: {'source': source, 'text': source}}))

    def test_only_the_japanese_part_of_an_address_or_a_date_may_change(self):
        address, week = 'git clone https://github.com/ユーザー名/リポジトリ名.git', '# {{monday:M月D日}}の週'
        for source, text, sound in (
                (address, 'git clone https://github.com/사용자명/저장소명.git', True),
                (address, 'git clone https://github.com/user-name/repository.git', True),
                (address, 'git clone https://example.com/user-name/repository.git', False),
                (address, 'git clone https://github.com/repository.git', False),
                (address, 'git clone https://github.com/user-name/repository', False),
                (week, '# Week of {{monday:MMMM D}}', True), (week, '# Week of {{sunday:MMMM D}}', False),
                (week, '# Week of {{monday}}', False),
                ('https://obsidian.md/日本語', 'https://obsidian.md/', False)):
            with self.subTest(text=text):
                self.assertEqual(not code.problems({code.key(source): {'source': source, 'text': text}}), sound)

    def test_a_date_inside_a_sample_is_written_as_in_the_language_of_the_page(self):
        def sound(source, text):
            return code.problems({code.key(source): {'source': source, 'text': text}}) == []
        source = '# {{date:YYYY年M月D日(ddd)}}\n\n[[{{date:YYYY-MM-DD}}|前の日]]'
        rest = '\n\n[[{{date:YYYY-MM-DD}}|x]]'
        for written in ('YYYY年M月D日(ddd)', 'YYYY년 M월 D일(ddd)', 'MMMM D, YYYY (ddd)', 'D [de] MMMM [de] YYYY (ddd)', 'D MMMM YYYY (ddd)'):
            with self.subTest(written=written):
                self.assertTrue(sound(source, '# {{date:' + written + '}}' + rest))
        for changed in ('# {{date:YYYY年M月(ddd)}}', '# {{date:M월 D일(ddd)}}', '# {{date:YYYY년 M월 D일}}', '# {{date:YYYY YYYY M D (ddd)}}',
                        '# {{time:YYYY년 M월 D일(ddd)}}', '# {{date:YYYY년 M월 D일(ddd) 회의}}', '# {{date:}}', '# {{date:[YYYY M D ddd]}}'):
            with self.subTest(changed=changed):
                self.assertFalse(sound(source, changed + rest))
        self.assertFalse(sound(source, '# {{date:YYYY年M月D日(ddd)}}\n\n[[{{date:YYYY.MM.DD}}|x]]'))
        call = '<% tp.date.now("YYYY年M月D日(ddd)", 0, tp.file.title, "YYYY-MM-DD") %>'
        self.assertTrue(sound(call, call.replace('YYYY年M月D日(ddd)', 'D MMMM YYYY (ddd)')))
        self.assertFalse(sound(call, call.replace('YYYY年M月D日(ddd)', 'D MMMM YYYY (ddd)').replace('0,', '1,')))

    def test_an_address_in_a_sample_ends_at_japanese_punctuation(self):
        source = '根拠: https://obsidian.md/license（確認日: 　）'
        entry = {code.key(source): {'source': source, 'text': 'Source: https://obsidian.md/license (checked on: )'}}
        self.assertEqual(code.problems(entries=entry), [])
        entry[code.key(source)]['text'] = 'Source: https://obsidian.md/licence (checked on: )'
        self.assertTrue(code.problems(entry))

    def test_published_sample_translations_are_sound(self):
        for path in sorted(code.TABLES.glob('*.json')):
            with self.subTest(table=path.name):
                self.assertEqual(code.problems(json.loads(path.read_text(encoding='utf-8'))), [])

    def test_mobile_example_retains_storefront_terms_and_desktop_jump(self):
        group, = [g for g in build.groups() if g['source'] == 'download/index.html']
        for language, route in group['pages'].items():
            with self.subTest(route=route):
                source = (build.ROOT / route).read_text()
                nodes = build.document_nodes(source)
                def single(class_name):
                    node, = [n for n in nodes if class_name in n.attrs.get('class', '').split()]
                    return node

                mobile = single('vp-store')
                self.assertEqual(mobile.attrs['aria-describedby'], 'vp-terms')
                terms = single('vp-terms')
                self.assertEqual(terms.attrs['id'], 'vp-terms')
                self.assertIn('3', source[terms.inner:terms.end])
                self.assertNotIn('5.9.47', source[terms.inner:terms.end])
                self.assertEqual(single('vp-jump').attrs['href'], '#get-app')
                if language != 'zh-Hant':
                    self.assertEqual(mobile.attrs['href'], single('app-store-badge').attrs['href'])
                    self.assertEqual(mobile.attrs['data-cta-placement'], 'mid')
                    self.assertIn('ct=web_other_v1', mobile.attrs['href'])

    def test_zh_hant_storefronts_keep_the_campaign_and_localize_prices(self):
        from zh_hant_storefronts import picker, STYLE, PICKER_URL, PRICE_NOTE
        campaign = '?pt=128498560&ct=web_other_v1&mt=8'
        link = 'https://apps.apple.com/jp/app/id6758438948' + campaign
        for invalid in (link.split('?')[0], link.replace('6758438948', '123'),
                        link.replace('apps.apple.com', 'example.com')):
            with self.assertRaises(ValueError):
                picker(invalid)
        for route, cluster, slots in [('zh-Hant/index.html', 'home', ('hero', 'bottom')),
                                      ('zh-Hant/download/index.html', 'other', ('hero',))]:
            with self.subTest(route=route):
                source = (build.ROOT / route).read_text()
                self.assertEqual(source.count('id="app-store-regions"'), 1)
                # On download, both navigation links and the example lead to the picker.
                self.assertEqual(source.count('href="#app-store-regions"'), 3)
                if cluster == 'other':
                    self.assertIn('class="vp-get vp-store" href="#app-store-regions" aria-describedby="vp-terms"', source)
                    self.assertEqual(source.count('href="https://apps.apple.com/'), 4)
                self.assertIn(PRICE_NOTE, source)
                self.assertIn(STYLE, source)
                for slot in slots:
                    self.assertIn(' '.join(picker(link, cluster, slot).split()), ' '.join(source.split()))
                payloads = [json.loads(source[n.inner:n.end]) for n in build.document_nodes(source)
                            if n.tag == 'script' and n.attrs.get('type') == 'application/ld+json']
                app, = [p for p in payloads if isinstance(p, dict) and p.get('@type') == 'SoftwareApplication']
                self.assertEqual(app['downloadUrl'], PICKER_URL)
                self.assertEqual([o['price'] for o in app['offers']], ['0'])
                self.assertNotRegex(source, r'¥[0-9]|￥[0-9]')
                if cluster == 'other':
                    self.assertIn('日本 App Store 的 QR Code', source)
                    self.assertIn('/assets/img/qr-download-ja.svg?', source)
                    self.assertIn('每天最多可傳送 3 則', app['offers'][0]['description'])
                    self.assertNotIn('5.9.47', app['offers'][0]['description'])
                    self.assertIn('免費方案', source)
                    self.assertNotIn('原有免費方案', source)
                    self.assertNotIn('data-japan-plan-prices', source)
                    self.assertIn('日本 <span>App Store', source)
                else:
                    self.assertIn('日本 App Store', source)

    def test_email_tokens_stop_at_japanese_words_and_preserve_both_domains(self):
        text = '<p>担当者にnoreply@mail.simplememofast.comを伝え、@me.comや@mac.comの設定を確認します。</p>'
        unit, = collect(text)
        self.assertEqual([v['raw'] for v in unit['tokens'].values()],
                         ['noreply@mail.simplememofast.com', '@me.com', '@mac.com'])
        self.assertIn('ZXQ0001やZXQ0002', unit['text'])

    def test_copyable_template_keeps_blank_lines_and_checkboxes(self):
        source = '<div class="template-content">□\n□\n\n会議名：\n日時：</div>'
        units = collect(source)
        self.assertEqual([u['text'] for u in units], ['会議名：', '日時：'])
        for unit, label in reversed(list(zip(units, ['Meeting:', 'Date:']))):
            start, end = unit['range']
            source = source[:start] + render(unit, label) + source[end:]
        self.assertIn('□\n□\n\nMeeting:\nDate:', source)

    def test_korean_and_turkish_pages_carry_the_rules_of_their_language(self):
        page = '<html lang="ko"><head><title>x</title></head><body></body></html>'
        korean = build.add_language_style(page, 'ko')
        self.assertIn('word-break:keep-all', korean)
        self.assertLess(korean.index('data-language-style'), korean.index('</head>'))
        self.assertEqual(build.add_language_style(korean, 'ko'), korean)  # once is enough
        self.assertIn('system-ui', build.add_language_style(page, 'tr'))
        self.assertEqual(build.add_language_style(page, 'es'), page)

    def test_recovery_heading_uses_normal_wrapping_only_on_its_indonesian_page(self):
        route = 'id/blog/iphone-memo-fukugen.html'
        page = '<html lang="id"><head></head><body><h1>First<br>Second</h1></body></html>'
        result = build.add_language_style(page, 'id', route)
        self.assertIn('html[lang="id"] main h1.lp-hero__title{text-wrap:wrap}', result)
        self.assertEqual(result.split('</head>')[1], page.split('</head>')[1])
        self.assertEqual(build.add_language_style(result, 'id', route), result)
        self.assertEqual(build.add_language_style(page, 'id', 'id/blog/iphone-memo-line.html'), page)
        self.assertEqual(build.add_language_style(page, 'es', route), page)

    def test_shutdown_hero_wraps_normally_only_in_the_two_affected_translations(self):
        article = 'blog/memo-app-service-shutdown-risk.html'
        for locale in ('es', 'pt-BR'):
            with self.subTest(locale=locale):
                page = f'<html lang="{locale}"><head></head><body><main><h1>A<br>B</h1></main></body></html>'
                route = f'{locale}/{article}'
                result = build.add_language_style(page, locale, route)
                self.assertIn(f'html[lang="{locale}"] main h1.lp-hero__title{{text-wrap:wrap}}', result)
                self.assertEqual(result.split('</head>')[1], page.split('</head>')[1])
                self.assertEqual(build.add_language_style(result, locale, route), result)
                self.assertEqual(build.add_language_style(page, locale, f'{locale}/blog/other.html'), page)
                self.assertEqual(build.add_language_style(page, 'en', route), page)
        self.assertEqual(build.add_language_style(page, 'id', f'id/{article}'), page)

    def test_korean_capacities_hero_keeps_word_boundaries_and_wraps_normally(self):
        page = '<html lang="ko"><head></head><body><main><h1 class="lp-hero__title"><span>A<br>B</span></h1></main></body></html>'
        route = 'ko/vs/capacities/index.html'
        rule = 'html[lang="ko"] main h1.lp-hero__title{text-wrap:wrap}'
        result = build.add_language_style(page, 'ko', route)
        self.assertIn('word-break:keep-all!important', result)
        self.assertIn(rule, result)
        self.assertEqual(result.split('</head>')[1], page.split('</head>')[1])
        self.assertEqual(build.add_language_style(result, 'ko', route), result)
        self.assertNotIn(rule, build.add_language_style(page, 'ko', 'ko/vs/dynalist/index.html'))
        self.assertNotIn('text-wrap:wrap', build.add_language_style(page, 'es', route))

    def test_quoted_memos_and_templates_keep_their_line_breaks(self):
        for name in ('template-block', 'example-block__text', 'scenario-block__memo'):
            source = f'<div class="{name}">[会議名]\n誰が → 何を</div>'
            units = collect(source)
            self.assertEqual([u['text'] for u in units], ['[会議名]', '誰が → 何を'])
            for unit, line in reversed(list(zip(units, ['[Meeting]', 'Who → what']))):
                start, end = unit['range']
                source = source[:start] + render(unit, line) + source[end:]
            self.assertIn('[Meeting]\nWho → what<', source)
        # One line is the same unit as before, so its translation still applies.
        self.assertEqual(collect('<div class="scenario-block__memo">牛乳を買う</div>')[0]['id'],
                         collect('<p>牛乳を買う</p>')[0]['id'])

    def test_document_validates_each_unit_once_and_aggregates_errors(self):
        import site_translation_validation as validation
        source = '<p>説明</p><p>別の説明</p>'
        units = collect(source)
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'en': 'en/source.html'}}
        catalog = {'ja:'+u['id']: {'source': u['text'], 'text': '<script>bad</script>'} for u in units}
        expected = 'source.html → en: ' + '; '.join('ja:'+u['id']+': unknown_markup' for u in units)
        with patch.object(build, 'units_for', return_value=(source, units)), patch.object(validation, 'validate', wraps=validation.validate) as check:
            with self.assertRaises(ValueError) as error:
                build.translate_document(group, 'en', catalog, {})
            self.assertEqual(str(error.exception), expected)
            self.assertEqual(check.call_count, len(units))
        # A subsequent call must see the changed catalog; no persisted result.
        catalog['ja:'+units[0]['id']]['text'] = ''
        with patch.object(build, 'units_for', return_value=(source, units)):
            with self.assertRaisesRegex(ValueError, ': empty;'):
                build.translate_document(group, 'en', catalog, {})

    def test_json_payload_is_decoded_once_and_isolated_per_document(self):
        import site_translation_validation as validation
        payload = '{"@type":"WebPage","name":"説明","description":"別の説明","url":"https://simplememofast.com/source"}'
        source = '<html><head><meta content="Obsidian連携シンプルメモ" property="og:site_name"><script type="application/ld+json">'+payload+'</script></head><body><details class="site-languages"><summary>JA</summary></details><p>説明</p></body></html>'
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'ja': 'source.html', 'es': 'es/source.html', 'ko': 'ko/source.html'}}
        units = collect(source) + collect_extra(source)
        decode = json.loads
        with patch.object(build, 'units_for', return_value=(source, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
            for locale, text in [('es', 'Descripción'), ('ko', '설명')]:
                catalog = {'ja:'+u['id']: {'source': u['text'], 'text': text} for u in units}
                with patch.object(build.json, 'loads', wraps=decode) as loads, patch.object(validation, 'validate', wraps=validation.validate) as check:
                    output = build.translate_document(group, locale, catalog, {'/source': group})
                self.assertEqual(sum(call.args[0] == payload for call in loads.call_args_list), 1)
                # Includes only unit calls: diagram validation may warm its own cache.
                for u in units:
                    self.assertEqual(sum(call.args == (u['text'], text, locale) for call in check.call_args_list), sum(v['text'] == u['text'] for v in units))
                data = decode(re.search(r'<script type="application/ld\+json">(.*?)</script>', output, re.S)[1])
                self.assertIn('content="Simple Memo - for Obsidian" property="og:site_name"', output)
                self.assertEqual(data['name'], text)
                self.assertEqual(data['description'], text)
                self.assertEqual(data['url'], 'https://simplememofast.com/'+locale+'/source')
        self.assertIn('説明', source)

    def test_editorial_language_menu_keeps_visible_locale_in_accessible_name(self):
        from site_locales import language_menu, NAMES
        from site_translation_units import Parser, all_nodes
        group = {'source': 'blog/obsidian-voice-input.html', 'sourceLocale': 'ja',
                 'existing': {'ja': 'blog/obsidian-voice-input.html'},
                 'pages': {'ja': 'blog/obsidian-voice-input.html',
                           **{locale: locale+'/blog/obsidian-voice-input.html'
                              for locale in ('es', 'ar', 'zh-Hant')}}}
        for body_class in ('sm-editorial sm-article', 'capture-editorial capture-full'):
            source = ('<html lang="ja"><head><title>Guide</title></head><body class="'+body_class+'">'
                      '<header><details class="site-languages"><summary>JA</summary></details></header>'
                      '<main><h1>Guide</h1><div class="sm-editorial">Body class selects the menu.</div></main>'
                      '</body></html>')
            for locale in ('es', 'ar', 'zh-Hant'):
                with self.subTest(body_class=body_class, locale=locale):
                    with patch.object(build, 'units_for', return_value=(source, [])), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
                        output = build.translate_document(group, locale, {}, {})
                    nodes = list(all_nodes(Parser(output).root))
                    menu = next(n for n in nodes if 'site-languages' in (n.attrs.get('class') or '').split())
                    summary = next(n for n in nodes if n.tag == 'summary' and menu.start < n.start < menu.stop)
                    if body_class.startswith('sm-editorial'):
                        self.assertTrue(summary.attrs['aria-label'].startswith(NAMES[locale][0]+' · '))
                        self.assertEqual(output.count('class="site-languages"'), 1)
                        self.assertIn('href="/blog/obsidian-voice-input"', output[menu.start:menu.stop])
                    else:
                        expected = language_menu(group['pages'][locale], locale,
                            {language: build.page_url(file) for language, file in group['pages'].items()})
                        self.assertEqual(output[menu.start:menu.stop], expected, 'legacy menu stays byte-for-byte unchanged')

    def test_inline_no_binding_fast_path_does_not_parse(self):
        source = '<html><script>const x = "unchanged";</script><p>Content</p></html>'
        with patch.object(dynamic, 'document_nodes', side_effect=AssertionError('unnecessary parse')):
            self.assertEqual(dynamic.inline_code(source, 'source.html', []), source)
            self.assertEqual(dynamic.inline_code(source, 'source.html', [{'file': 'other.html'}]), source)

    def test_inline_bindings_still_fail_when_script_changed_or_absent(self):
        code = 'const x = "保存";'
        start = code.index('"保存"')
        row = {'file': 'source.html', 'scriptHash': hashlib.sha256(code.encode()).hexdigest(), 'start': start, 'end': start+4, 'literal': '"保存"', 'text': '保存'}
        for source in ['<p>No script</p>', '<script>'+code+' // changed</script>']:
            with self.assertRaisesRegex(ValueError, 'Re-extract changed inline program text: source.html'):
                dynamic.inline_code(source, 'source.html', [row])
        output = dynamic.inline_code('<script>'+code+'</script>', 'source.html', [row])
        self.assertIn('globalThis.SimpleMemoI18n.text(', output)
        row['literal'] = 'stale'
        with self.assertRaisesRegex(ValueError, 'Dynamic text binding no longer matches'):
            dynamic.inline_code('<script>'+code+'</script>', 'source.html', [row])

    def test_keep_product_labels_are_preserved_but_ordinary_verbs_translate(self):
        source='<p>KeepメモとKeepの設定</p><a>Keep</a><h2>Export Keep data</h2><p>Keep a backup</p>'
        units=collect(source)
        self.assertEqual([v['raw'] for u in units[:3] for v in u['tokens'].values()],['Keep','Keep','Keep','Keep'])
        self.assertEqual(units[3]['text'],'Keep a backup')

    def test_a_list_of_names_gets_the_separator_of_the_language(self):
        from site_translation_literals import list_separators
        names = collect('<td>Notion、OneNote</td>')[0]
        self.assertTrue(names['direct'])
        for locale, expected in (('ko', 'Notion, OneNote'), ('ar', 'Notion، OneNote'), ('zh-Hant', 'Notion、OneNote')):
            self.assertEqual(render(names, list_separators(names['text'], locale), locale=locale), expected)

    def test_the_free_plan_is_a_name_but_free_to_download_is_not(self):
        plan, offer = collect('<p>Free keeps 3 sends a day.</p><p>Free to download. Saving needs Premium.</p>')
        self.assertIn('Free', [v['raw'] for v in plan['tokens'].values()])
        self.assertEqual(offer['text'], 'Free to download. Saving needs Premium.')

    def test_uri_actions_remain_literal_without_swallowing_ordinary_words(self):
        entry=collect('<p>open・new・daily・unique・search・hook-get-address・choose-vaultを使う。openedは別の単語。</p>', examples_for('obsidian/uri-scheme/index.html'))[0]
        literals=[v['raw'] for v in entry['tokens'].values()]
        self.assertEqual(literals, ['open','new','daily','unique','search','hook-get-address','choose-vault'])
        self.assertIn('opened',entry['text'])

    def test_obsidian_folder_and_markdown_extension_remain_literal(self):
        from site_translation_literals import literal_filenames
        source='<p>.obsidianフォルダと.mdを保存します。</p>'
        entry=collect(source,literal_filenames(source,'example.html',Path('.')))[0]
        self.assertEqual([v['raw'] for v in entry['tokens'].values()],['.obsidian','.md'])

    def test_evidence_case_ids_remain_complete_in_translated_prose(self):
        from site_translation_literals import literal_filenames
        source='<p>I:W1とS:D1/D2/D3、T:P1〜P3の結果を比較します。</p>'
        entry=collect(source,literal_filenames(source,'obsidian/uri-scheme/index.html',Path('.')))[0]
        self.assertEqual([v['raw'] for v in entry['tokens'].values()],['I:W1','S:D1/D2/D3','T:P1〜P3'])
        self.assertEqual(render(entry,'Compare ZXQ0000, ZXQ0001 and ZXQ0002.',locale='en'),'Compare I:W1, S:D1/D2/D3 and T:P1〜P3.')

    def test_translated_faq_heading_keeps_language_independent_question_markers(self):
        faq={'@type':'FAQPage','mainEntity':[{'name':'Question?','acceptedAnswer':{'text':'Answer.'}}]}
        source='<html lang="en"><script type="application/ld+json">'+json.dumps(faq)+'</script><h2>FAQ</h2><p><strong>Question?</strong><br>Answer.</p></html>'
        translated=source.replace('lang="en"','lang="es"').replace('<h2>FAQ</h2>','<h2>Preguntas frecuentes</h2>').replace('<strong>Question?</strong>','<strong>¿Pregunta?</strong>').replace('<br>Answer.','<br>Respuesta.')
        output=synchronize(source,translated,'https://simplememofast.com/es/example','es')
        self.assertIn('<strong data-faq-question="">¿Pregunta?</strong>',output)
        self.assertEqual(audit_page('example',output)[0]['state'],'match')

    def test_faq_audit_counts_a_visible_foreign_language_command(self):
        faq={'@type':'FAQPage','inLanguage':'es','mainEntity':[{'name':'¿Digo シンプルメモで残す?'}]}
        source='<html lang="es"><script type="application/ld+json">'+json.dumps(faq)+'</script><summary>¿Digo <span lang="ja" translate="no">シンプルメモで残す</span>?</summary></html>'
        self.assertEqual(audit_page('example',source)[0]['state'],'match')

    def test_plain_prose_keeps_date_format_and_app_scheme_literal(self):
        from site_translation_literals import literal_filenames
        from site_translation_units import collect
        source = '<p>保存先は yyyy-MM-dd.md、時刻は HH:mm、固定ノートは Inbox.md。失敗時は obsidian:// を使います。</p>'
        names = literal_filenames(source, 'obsidian/index.html', Path('.'))
        entry = collect(source, names)[0]
        translated = render(entry, 'Archivo ZXQ0000, hora ZXQ0001, nota fija ZXQ0002. Si falla, se usa ZXQ0003.', locale='es')
        for literal in ('yyyy-MM-dd.md', 'HH:mm', 'Inbox.md', 'obsidian://'):
            self.assertIn(literal, translated)

    def test_translated_chart_preserves_geometry_and_wraps_caveats(self):
        from site_translation_diagrams import label_units, translate_svg
        source = '<svg viewBox="0 0 200 100" aria-label="図"><rect width="200" height="100"/><path d="M1 2L3 4"/><text x="10" y="90" font-size="12">未観測ZXQ9999</text></svg>'
        # Source examples use actual prose and digits; ZXQ is reserved for the
        # extracted representation, never an authored label.
        source=source.replace('ZXQ9999','3件')
        labels={u['id']:{'source':u['text'],'translations':{'en':'Chart' if u.get('kind')=='attribute' else 'The first ZXQ0000 cases have not been observed; this qualification remains visible.'}} for _,u in label_units(source)}
        output=translate_svg(source,'en',labels)
        self.assertIn('d="M1 2L3 4"',output)
        self.assertIn('aria-label="Chart"',output)
        self.assertIn('<tspan',output)
        self.assertIn('have not been', re.sub(r'\s+', ' ', re.sub('<[^>]+>', '', output)))
        self.assertNotIn('0 0 200 100',output)

    def test_diagram_labels_fail_on_stale_source_or_missing_language(self):
        from site_translation_diagrams import translate_svg
        with self.assertRaisesRegex(ValueError,'Missing or stale'):
            translate_svg('<svg viewBox="0 0 200 100"><text>未観測</text></svg>','en',{})

    def test_diagram_reference_updates_preserve_original_download(self):
        import site_translation_diagrams as diagrams
        source='<img src="/chart.svg"><a href="/chart.svg?view=large#plot">Chart</a><a href="/chart.svg?raw=1#original" download="original.svg">Japanese original</a>'
        path='/assets/img/i18n/en/chart.12345678.abcdef123456.svg'
        with patch.object(diagrams,'diagram_assets',return_value=({}, {'/chart.svg':path})):
            output=diagrams.localize_references(source,'en')
            self.assertIn(path+'?view=large#plot',output)
            self.assertIn('href="/chart.svg?raw=1#original" download="original.svg"', output)
            self.assertEqual(output,diagrams.localize_references(output,'en'))

    def test_nested_locale_pages_keep_their_sitemap_partition(self):
        from generate_sitemap import determine_target, SITE_URL, MINOR_LOCALES
        for locale in MINOR_LOCALES:
            self.assertEqual(determine_target(SITE_URL+'/'+locale+'/guides/'), 'locales')
        self.assertEqual(determine_target(SITE_URL+'/en/guides/'), 'en')
        self.assertEqual(determine_target(SITE_URL+'/guides/'), 'ja')

    def test_faq_uses_its_own_answer_before_identical_unrelated_prose(self):
        faq = {'@type':'FAQPage','mainEntity':[{'name':'Question?','acceptedAnswer':{'text':'An answer.'}}]}
        source = '<script type="application/ld+json">'+json.dumps(faq)+'</script><details><summary>Question?</summary><p>An <strong>answer</strong>.</p></details><aside><p>An answer.</p></aside>'
        translated = source.replace('<p>An <strong>answer</strong>.</p>','<p>The <strong>FAQ answer</strong>.</p>').replace('<p>An answer.</p>','<p>Separate explanation.</p>')
        output = synchronize(source, translated, 'https://simplememofast.com/en/example', 'en')
        schema = json.loads(re.search(r'<script[^>]*>(.*?)</script>', output, re.S)[1])
        self.assertEqual(schema['mainEntity'][0]['acceptedAnswer']['text'], 'The FAQ answer.')

    def test_demonstrated_search_keeps_literal_tag_in_translated_prose(self):
        unit = collect('<p>tag:#研究で4ノートを表示。</p>', examples_for('obsidian/graph-view/index.html'))[0]
        output = render(unit, 'Displayed ZXQ0001 notes with ZXQ0000.', locale='en')
        self.assertIn('tag:#研究', output)
        self.assertIn('4 notes', output)

    def test_unregistered_public_page_cannot_silently_escape_translation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp);(root/'source.html').write_text('source')
            groups = [{'existing':{'ja':'source.html'},'pages':{'ja':'source.html','en':'en/source.html'}}]
            self.assertEqual(build.coverage_errors(root,groups,['source.html','admin/index.html']),[])
            errors=build.coverage_errors(root,groups,['source.html','unlisted.html'])
            self.assertTrue(errors)
            self.assertIn('unlisted.html',errors[0])
            (root/'source.html').unlink()
            errors=build.coverage_errors(root,groups,[])
            self.assertTrue(errors)
            self.assertIn('missing',errors[0])

    def test_internal_routes_keep_query_and_fragment(self):
        group = {'pages': {'ar': 'ar/guides/index.html'}}
        routes = {'/guides/index.html': group}
        self.assertEqual(build.map_reference('../guides/index.html?mode=read#steps', 'blog/example.html', 'ar', routes, True), '/ar/guides/?mode=read#steps')
        store = 'https://apps.apple.com/jp/app/id6758438948?mt=8&uo=4'
        self.assertEqual(build.map_reference(store, 'blog/example.html', 'ar', routes, True), store)
        self.assertEqual(build.map_reference(store.replace('&','&amp;'), 'blog/example.html', 'ar', routes, True), store)

    def test_vendor_help_opens_in_the_language_of_the_translated_page(self):
        def mapped(url, locale, document=True):
            return build.map_reference(url, 'obsidian/example.html', locale, {}, document=document)
        cases = [
            ('https://support.apple.com/ja-jp/guide/iphone/iph1ac0b3a2/ios',
             {'en': 'https://support.apple.com/guide/iphone/iph1ac0b3a2/ios',
              'ko': 'https://support.apple.com/ko-kr/guide/iphone/iph1ac0b3a2/ios',
              'zh-Hans': 'https://support.apple.com/zh-cn/guide/iphone/iph1ac0b3a2/ios',
              'ar': 'https://support.apple.com/ar-sa/guide/iphone/iph1ac0b3a2/ios'}),
            ('https://support.google.com/mail/answer/7190?hl=ja&amp;co=GENIE.Platform%3DiOS',
             {'en': 'https://support.google.com/mail/answer/7190?hl=en&co=GENIE.Platform%3DiOS',
              'zh-Hant': 'https://support.google.com/mail/answer/7190?hl=zh-TW&co=GENIE.Platform%3DiOS',
              'pt-BR': 'https://support.google.com/mail/answer/7190?hl=pt-BR&co=GENIE.Platform%3DiOS'}),
            ('https://obsidian.md/ja/help/ios#URI',
             {'en': 'https://obsidian.md/help/ios#URI', 'zh-Hans': 'https://obsidian.md/zh/help/ios#URI',
              'zh-Hant': 'https://obsidian.md/zh-TW/help/ios#URI', 'es': 'https://obsidian.md/es/help/ios#URI'}),
            # A publisher that does not offer the language answers in English.
            ('https://obsidian.md/ja/roadmap/',
             {'ko': 'https://obsidian.md/ko/roadmap/', 'zh-Hant': 'https://obsidian.md/roadmap/',
              'en': 'https://obsidian.md/roadmap/'}),
            ('https://code.claude.com/docs/ja/memory#claude-md',
             {'en': 'https://code.claude.com/docs/en/memory#claude-md',
              'pt-BR': 'https://code.claude.com/docs/pt/memory#claude-md',
              'ar': 'https://code.claude.com/docs/en/memory#claude-md'}),
            ('https://help.dropbox.com/ja-jp/organize/conflicted-copy',
             {'zh-Hans': 'https://help.dropbox.com/zh-cn/organize/conflicted-copy',
              'tr': 'https://help.dropbox.com/organize/conflicted-copy'}),
            ('https://notebook.google/intl/ja/plans',
             {'en': 'https://notebook.google/intl/en/plans', 'es': 'https://notebook.google/intl/es-ES/plans'}),
            ('https://help.line.me/line/smartphone?contentId=20010180&amp;lang=ja',
             {'ko': 'https://help.line.me/line/smartphone?contentId=20010180&lang=ko',
              'es': 'https://help.line.me/line/smartphone?contentId=20010180&lang=en'}),
            ('https://help.line.me/line/smartphone?contentId=20027124&amp;lang=ja',
             {'ko': 'https://help.line.me/line/smartphone?contentId=20027124&lang=en',
              'zh-Hant': 'https://help.line.me/line/smartphone?contentId=20027124&lang=zh-Hant'}),
        ]
        for url, expected in cases:
            for locale, target in expected.items():
                with self.subTest(url=url, locale=locale):
                    self.assertEqual(mapped(url, locale), target)
            self.assertEqual(mapped(url, 'ja'), html.unescape(url))
            self.assertEqual(mapped(url, 'ko', document=False), html.unescape(url))
        for url in ('https://support.apple.com/guide/iphone/iph1ac0b3a2/ios', 'https://support.apple.com/ja-jpx/1',
                    'https://support.google.com/mail/answer/7190?hl=en', 'https://example.com/ja-jp/1?hl=ja',
                    'https://github.com/obsidianmd/obsidian-help/tree/master/ja', 'https://obsidian.md/japan/',
                    'https://help.line.me/line/smartphone?contentId=20010180&lang=en'):
            self.assertEqual(mapped(url, 'ko'), url)

    def test_japanese_download_button_keeps_apple_campaign_and_product_page(self):
        store = 'https://apps.apple.com/us/app/id6758438948'
        query = '?pt=128498560&ct=web_other_v1&mt=8&ppid=example'
        def mapped(url, locale='ja'):
            return build.map_reference(url, 'en/example.html', locale, {}, document=True)
        self.assertEqual(mapped(store + query.replace('&', '&amp;')), store.replace('/us/', '/jp/') + query)
        self.assertEqual(mapped(store + query, 'en'), store + query)
        self.assertEqual(mapped(store), store)
        competitor = store.replace('6758438948', '1468716847') + query
        self.assertEqual(mapped(competitor), competitor)

    def test_english_download_button_preserves_the_query_and_product_page(self):
        store = 'https://apps.apple.com/jp/app/id6758438948'
        campaign = '?pt=128498560&ct=web_obsidian_v1&mt=8&ppid=example&x=%2F#details'

        def mapped(url, locale='en', document=True):
            return build.map_reference(url, 'obsidian/example.html', locale, {}, document=document)

        expected = store.replace('/jp/', '/us/') + campaign
        self.assertEqual(mapped(store + campaign.replace('&', '&amp;')), expected)
        self.assertEqual(mapped(expected), expected)
        self.assertEqual(mapped(store + campaign, 'ja'), store + campaign)
        self.assertEqual(mapped(store + campaign, document=False), store + campaign)

        # The other eight languages send readers to the store their native
        # homepage uses. Cited Japanese listings and other apps stay put.
        for locale in ('ko', 'zh-Hans', 'zh-Hant', 'es', 'pt-BR', 'id', 'ar', 'tr'):
            with self.subTest(locale=locale):
                self.assertEqual(mapped(store + campaign, locale), expected)
                self.assertEqual(mapped(expected, locale), expected)
                self.assertEqual(mapped(store, locale), store)
                self.assertEqual(mapped(store + '?mt=8', locale), store + '?mt=8')
                competitor = store.replace('6758438948', '1468716847') + campaign
                self.assertEqual(mapped(competitor, locale), competitor)
        for link in (store, store + '?mt=8', store + '?ct=&mt=8', store + '#reviews',
                     store.replace('/jp/', '/ca/') + campaign,
                     store.replace('6758438948', '1468716847') + campaign,
                     store.replace('apps.apple.com', 'example.org') + campaign):
            self.assertEqual(mapped(link), link)

    def test_responsive_images_and_css_keep_asset_locations(self):
        self.assertEqual(build.map_srcset('../img/a.webp 1x, ../img/b.webp 2x', 'blog/example.html', 'es', {}), '/img/a.webp 1x, /img/b.webp 2x')
        self.assertEqual(build.map_css_urls("url('../img/a.webp')", 'blog/example.html', 'es', {}), "url('/img/a.webp')")
        data = 'url("data:image/svg+xml,<svg></svg>")'
        self.assertEqual(build.map_css_urls(data, 'blog/example.html', 'es', {}), data)

    def test_style_element_urls_are_mapped_as_raw_text(self):
        # A <style> element is raw text: browsers leave &lt; as it is there.
        css = 'a{background:url("&lt;/style&gt;&lt;script&gt;x&lt;/script&gt;.png")}'
        mapped = build.map_style_element(css, 'blog/example.html', 'es', {})
        self.assertEqual(mapped, 'a{background:url("/blog/&lt;/style&gt;&lt;script&gt;x&lt;/script&gt;.png")}')
        # Dot segments can still assemble an end tag from inert source text.
        # Which end tag matters depends on the container: </style for plain
        # raw text, </noscript inside <noscript> (scripting browsers), and any
        # tag inside <svg>/<math>, where <style> is not raw text at all.
        for value in ('</x/../style><script>x</script><style>.png', '</x/../STYLE x>.png',
                      '</x/../noscript><img src=x onerror=alert(1)>.png', '</./noscript>.png',
                      '</x/../p><video src=x onerror=alert(1)></video>.png', 'img/<b>.png'):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'would write a raw "<"'):
                build.map_style_element('a{background:url("'+value+'")}', 'blog/example.html', 'es', {})
        # A value that mapping leaves alone is the source page's own bytes.
        for css in ('a{background:url("data:image/svg+xml,<svg></svg>")}',
                    'a{background:url("https://example.com/</p>.png")}'):
            self.assertEqual(build.map_style_element(css, 'blog/example.html', 'es', {}), css)
        # Attribute values are still decoded; their caller escapes the result.
        self.assertEqual(build.map_css_urls("url('../img/a.webp?x=1&amp;y=2')", 'blog/example.html', 'es', {}), "url('/img/a.webp?x=1&y=2')")

    def test_document_style_element_cannot_be_closed_by_a_mapped_url(self):
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'ja': 'source.html', 'es': 'es/source.html'}}
        def translate(css, container='<style>CSS</style>', in_body=False):
            element = container.replace('CSS', css)
            head, body = ('', element) if in_body else (element, '')
            source = '<html lang="ja"><head><title>説明</title>'+head+'</head><body><details class="site-languages"><summary>JA</summary></details><p>説明</p>'+body+'</body></html>'
            units = collect(source) + collect_extra(source)
            catalog = {'ja:'+u['id']: {'source': u['text'], 'text': 'Descripción'} for u in units}
            with patch.object(build, 'units_for', return_value=(source, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
                return build.translate_document(group, 'es', catalog, {'/source': group})
        output = translate('a{background:url("img/&lt;/style&gt;&lt;script&gt;x&lt;/script&gt;.png")}')
        self.assertEqual(output.lower().count('</style'), 1)
        self.assertNotIn('<script>x</script>', output)
        self.assertIn('url("/img/&lt;/style&gt;&lt;script&gt;x&lt;/script&gt;.png")', output)
        message = 'source.html → es: <style> url\\(\\) would write a raw "<" that could close the element'
        with self.assertRaisesRegex(ValueError, message):
            translate('a{background:url("</x/../style><script>x</script><style>.png")}')
        # The same lock holds where the browser ends the element elsewhere.
        noscript, svg = '<noscript><style>CSS</style></noscript>', '<svg width="10" height="10"><style>CSS</style></svg>'
        cases = [
            ('a{background:url("</x/../noscript><img src=x onerror=alert(1)>.png")}', noscript, False),
            ('a{background:url("</./noscript>.png")}', noscript, False),
            ('a{background:url("</x/../p><video src=x onerror=alert(1)></video>")}', svg, True),
        ]
        for css, container, in_body in cases:
            with self.subTest(css=css), self.assertRaisesRegex(ValueError, message):
                translate(css, container, in_body)
        # Mapping inside those containers still works for ordinary values.
        output = translate('a{background:url("img/a.png")}', svg, True)
        self.assertIn('<svg width="10" height="10"><style>a{background:url("/img/a.png")}</style></svg>', output)

    def test_document_schema_cannot_close_its_script_element(self):
        # Untranslated JSON-LD values are decoded and written back; "\u003c"
        # in the source must not come back as a raw "<" that ends the script.
        value = '</script><img src=x onerror=alert(1)><!--'
        payload = '{"@type":"WebPage","url":"https://simplememofast.com/source","identifier":"\\u003c/script\\u003e\\u003cimg src=x onerror=alert(1)\\u003e\\u003c!--"}'
        source = '<html lang="ja"><head><title>説明</title><script type="application/ld+json">'+payload+'</script></head><body><details class="site-languages"><summary>JA</summary></details><p>説明</p></body></html>'
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'ja': 'source.html', 'es': 'es/source.html'}}
        units = collect(source) + collect_extra(source)
        catalog = {'ja:'+u['id']: {'source': u['text'], 'text': 'Descripción'} for u in units}
        with patch.object(build, 'units_for', return_value=(source, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
            output = build.translate_document(group, 'es', catalog, {'/source': group})
        body = script_body(output)
        self.assertNotIn('</', body)
        self.assertNotIn('<!--', body)
        data = json.loads(body)
        self.assertEqual(data['identifier'], value)
        self.assertEqual(data['url'], 'https://simplememofast.com/es/source')

    def test_faq_schema_keeps_decoded_markup_inside_its_script_element(self):
        # Visible prose decodes &lt; to "<". Written back raw into JSON-LD,
        # "</script" would end the element and "<!--" would escape it.
        shown = '&lt;/script/&gt;&lt;img src=x onerror=alert(1)&gt;&lt;!--'
        value = '</script/><img src=x onerror=alert(1)><!--'
        faq = {'@type':'FAQPage','mainEntity':[{'@type':'Question','name':'Question?','acceptedAnswer':{'@type':'Answer','text':'Use '+shown+' here.'}}]}
        source = '<script type="application/ld+json">'+json.dumps(faq)+'</script><details><summary>Question?</summary><p>Use <code>'+shown+'</code> here.</p></details>'
        translated = source.replace('<p>Use <code>', '<p>Usa <code>').replace('</code> here.</p>', '</code> aquí.</p>')
        output = synchronize(source, translated, 'https://simplememofast.com/es/example', 'es')
        body = script_body(output)
        self.assertNotIn('</', body)
        self.assertNotIn('<!--', body)
        schema = json.loads(body)
        self.assertEqual(schema['mainEntity'][0]['acceptedAnswer']['text'], 'Usa '+value+' aquí.')

    def test_schema_values_do_not_open_a_script_tag_that_check_script_tags_counts(self):
        # check-script-tags.mjs counts every "<script" and every "</script>"
        # in the document. A value that mentions a <script>…</script> pair
        # must not leave a raw "<script" behind once "</" is escaped, or a
        # correct page fails CI as an unclosed element.
        def balanced(output):
            return len(re.findall(r'<script\b', output, re.I)) == len(re.findall(r'</script\s*>', output, re.I))
        shown = '&lt;SCRIPT src="a.js"&gt;&lt;/script&gt;'
        value = '<SCRIPT src="a.js"></script>'
        faq = {'@type':'FAQPage','mainEntity':[{'@type':'Question','name':'Question?','acceptedAnswer':{'@type':'Answer','text':'Add '+shown+' to the page.'}}]}
        source = '<script type="application/ld+json">'+json.dumps(faq)+'</script><details><summary>Question?</summary><p>Add <code>'+shown+'</code> to the page.</p></details>'
        translated = source.replace('<p>Add <code>', '<p>Añade <code>').replace('</code> to the page.</p>', '</code> a la página.</p>')
        output = synchronize(source, translated, 'https://simplememofast.com/es/example', 'es')
        self.assertTrue(balanced(output), output)
        self.assertEqual(json.loads(script_body(output))['mainEntity'][0]['acceptedAnswer']['text'], 'Añade '+value+' a la página.')
        payload = '{"@type":"WebPage","url":"https://simplememofast.com/source","identifier":"\\u003cscript src=\\"a.js\\"\\u003e\\u003c/script\\u003e"}'
        page = '<html lang="ja"><head><title>説明</title><script type="application/ld+json">'+payload+'</script></head><body><details class="site-languages"><summary>JA</summary></details><p>説明</p></body></html>'
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'ja': 'source.html', 'es': 'es/source.html'}}
        units = collect(page) + collect_extra(page)
        catalog = {'ja:'+u['id']: {'source': u['text'], 'text': 'Descripción'} for u in units}
        with patch.object(build, 'units_for', return_value=(page, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
            output = build.translate_document(group, 'es', catalog, {'/source': group})
        self.assertTrue(balanced(output), output)
        self.assertEqual(json.loads(script_body(output))['identifier'], '<script src="a.js"></script>')

    def test_own_schema_nodes_have_one_name_and_address_in_every_language(self):
        site, names = build.SITE, build.CONSTANTS
        payload = {'@graph': [
            {'@type': 'WebPage', '@id': site + '/guide/#webpage', 'url': site + '/guide/', 'inLanguage': 'ja',
             'isPartOf': {'@id': site + '/#website'}},
            {'@type': 'Article', 'inLanguage': 'ja', 'publisher': {'@type': 'Organization', '@id': site + '/#organization', 'name': 'SimpleMemo'},
             'author': {'@type': 'Person', '@id': site + '/about/#person', 'name': 'SimpleMemo Developer', 'url': site + '/about/'},
             'about': [{'@type': 'SoftwareApplication', 'name': 'SimpleMemo'}, {'@type': 'SoftwareApplication', 'name': 'Drafts'}]},
            {'@type': 'SoftwareApplication', '@id': site + '/#app', 'name': 'SimpleMemo'}, {'@id': site + '/#app'},
            {'@type': 'VideoObject', 'name': '설명', 'inLanguage': 'ja', 'embedUrl': 'https://example.com/v'}]}
        routes = {'/': {'pages': {'ja': 'index.html', 'ko': 'ko/index.html'}},
                  '/guide/': {'pages': {'ja': 'guide/index.html', 'ko': 'ko/guide/index.html'}},
                  '/about/': {'pages': {'ja': 'about/index.html', 'ko': 'ko/about/index.html'}}}
        def localized(file, locale='ko'):
            page = SimpleNamespace(file=file, locale=locale, source_file='guide/index.html', routes=routes)
            return build.localize_schema(page, payload)['@graph']
        page, article, app, reference, video = localized('ko/guide/index.html')
        self.assertEqual((page['@id'], page['url'], page['inLanguage']), (site + '/ko/guide/#webpage', site + '/ko/guide/', 'ko'))
        self.assertEqual(page['isPartOf'], {'@id': site + '/#website'})
        self.assertEqual(article['publisher'], {'@type': 'Organization', '@id': site + '/#organization', 'name': names['appNameEn']})
        self.assertEqual(article['author']['@id'], site + '/about/#person')
        self.assertEqual([x['name'] for x in article['about']], [names['appNameEn'], 'Drafts'])
        self.assertEqual((app['name'], reference), (names['appNameEn'], {'@id': site + '/#app'}))
        self.assertEqual((article['inLanguage'], video['inLanguage'], video['name']), ('ko', 'ja', '설명'))
        self.assertEqual(localized('guide/index.html', 'ja')[2]['name'], names['appNameJa'])
        # A page whose results are being compared stays as it was.
        for file in build.MEASURED_PAGES:
            self.assertTrue((build.ROOT / file).exists(), file)
            page, article, app, reference, video = localized(file)
            self.assertEqual((page['isPartOf']['@id'], article['publisher']['name'], app['name'], video['inLanguage']),
                             (site + '/ko/#website', 'SimpleMemo', 'SimpleMemo', 'ko'))

    def test_decimals_follow_the_language_but_versions_keep_their_point(self):
        def written(text, locale):
            unit, = collect(f'<html><body><p>{text}</p></body></html>')
            return render(unit, unit['text'], locale=locale)
        for text, comma in (
                ('Ready in 0.4 seconds', 'Ready in 0,4 seconds'),
                ('Ready in <b>0.4</b> seconds', 'Ready in <b>0,4</b> seconds'),
                ('Runs: 0.90, 1.55 and 1.45 s', 'Runs: 0,90, 1,55 and 1,45 s'),
                ('From 0.366–0.433 s', 'From 0,366–0,433 s'),
                ('It costs $2.99 a month', 'It costs $2,99 a month'),
                ('Rated 4.3 (32 ratings)', 'Rated 4,3 (32 ratings)'),
                ('Version 1.15 and 1.15.1', 'Version 1.15 and 1.15.1'),
                ('TLS 1.3, AGPL-3.0, iOS 16.4 and RFC 8446 §9.1', 'TLS 1.3, AGPL-3.0, iOS 16.4 and RFC 8446 §9.1')):
            for locale in ('pt-BR', 'id', 'tr'):
                self.assertEqual(written(text, locale), comma)
            for locale in ('en', 'es', 'ko', 'ar', 'zh-Hans'):
                self.assertEqual(written(text, locale), text)
        # A cell that holds nothing but numbers.
        unit, = collect('<html><body><table><tr><td>0.90 / 1.55</td></tr></table></body></html>')
        self.assertEqual(render(unit, unit['text'], locale='tr'), '0,90 / 1,55')

    def test_the_code_leads_to_the_store_of_the_button(self):
        group = next(g for g in build.groups() if g['source'] == 'obsidian/index.html')
        def image(slug, locale, file='ko/obsidian/index.html'):
            page = SimpleNamespace(file=file, locale=locale, source_file='obsidian/index.html', routes={}, scripts={}, canonical='', group=group)
            return build.localize_addresses(page, f'<p><img src="/assets/img/qr-{slug}-ja.svg" alt=""></p>')
        self.assertIn('/assets/img/qr-obsidian-guides-en.svg', image('obsidian-guides', 'ko'))
        self.assertIn('/assets/img/qr-obsidian-guides-ja.svg', image('obsidian-guides', 'ja', 'obsidian/index.html'))
        self.assertIn('/assets/img/qr-no-such-code-ja.svg', image('no-such-code', 'ko'))
        self.assertIn('/assets/img/qr-blog-free-memo-apps-ranking-intl.svg', image('blog-free-memo-apps-ranking', 'ko'))
        self.assertIn('/assets/img/qr-download-ja.svg', image('download', 'zh-Hant', 'zh-Hant/download/index.html'))
        self.assertEqual(build.localized_qr('ko/download/index.html', '/assets/img/qr-download-ja.svg?v=old'),
                         build.asset_url(build.ROOT, 'assets/img/qr-download-en.svg'))
        for url in ('https://example.org/assets/img/qr-download-ja.svg', '/assets/img/qr-download-ja.svg?demo=1'):
            self.assertEqual(build.localized_qr('ko/download/index.html', url), url)
        for file in build.MEASURED_PAGES:
            self.assertIn('/assets/img/qr-obsidian-guides-ja.svg', image('obsidian-guides', 'es', file))

    def test_words_that_meet_at_a_tag_are_separated(self):
        for locale, joined, separated in (
                ('es', '<p>7 días gratis.<a href="/es/faq">Precios</a></p>', '<p>7 días gratis. <a href="/es/faq">Precios</a></p>'),
                ('en', '<li><strong>Tool:</strong>SimpleMemo</li>', '<li><strong>Tool:</strong> SimpleMemo</li>'),
                ('es', '<a>La bóveda</a>es una carpeta', '<a>La bóveda</a> es una carpeta'),
                ('pt-BR', '<b><i>0,4 segundo</i></b><small>(medido)</small>', '<b><i>0,4 segundo</i></b> <small>(medido)</small>'),
                ('id', 'folder<code>notes</code>di iPhone', 'folder <code>notes</code> di iPhone'),
                ('en', '<b>Rule:</b>"If a word"', '<b>Rule:</b> "If a word"'),
                ('es', '<b>Estado:</b>#raw', '<b>Estado:</b> #raw'),
                ('id', 'folder<code>.obsidian</code>', 'folder <code>.obsidian</code>'),
                ('ko', '무엇인가요?</b>‘나중에’', '무엇인가요?</b> ‘나중에’'),
                ('ar', 'افتح<b>الملاحظة</b>ثم', 'افتح <b>الملاحظة</b> ثم'),
                ('ko', '이유는<a>여기</a>에 있습니다', '이유는 <a>여기</a>에 있습니다'),
                ('ko', '긴 글에는<a>Bear</a>가', '긴 글에는 <a>Bear</a>가'),
                ('ko', '<span>1</span>오늘 할 일', '<span>1</span> 오늘 할 일'),
                ('ko', '<b>메모</b>함께 보내기', '<b>메모</b> 함께 보내기'),
                ('ko', '무료입니다.<a>요금</a>', '무료입니다. <a>요금</a>')):
            self.assertEqual(add_spaces(joined, locale), separated)
            self.assertEqual(add_spaces(separated, locale), separated)

    def test_parts_of_one_word_or_number_stay_together(self):
        for locale, text in (
                ('en', 'two <b>note</b>s'), ('tr', '<b>kasa</b>da'), ('tr', "<b>iPhone</b>'da"), ('id', '<b>catatan</b>nya'),
                ('ar', 'و<b>الملاحظة</b>'), ('ar', 'بال<b>ملاحظة</b>'), ('ko', '<b>Obsidian</b>에서'), ('ja', '無料です。<a>料金</a>'),
                ('ko', '<b>저장</b>됩니다'), ('ko', '<b>전송</b>하지만'), ('ko', '<b>메모</b>에서도'), ('ko', '<b>13.7</b>점'), ('ko', '<b>메모</b>(무료)'),
                ('ko', '<a>가이드</a><a>활용</a>'), ('zh-Hans', '免费。<a>价格</a>'), ('es', '<b>1.</b>5 GB'), ('en', '<b>10:</b>30'), ('en', 'v<b>5.9</b>'),
                ('en', 'H<sub>2</sub>O'), ('es', '<b>nota</b>, y'), ('id', '"<b>Zettelkasten</b>" milik'), ('en', '<b>Note</b>#Heading'), ('es', '<p>uno</p><p>dos</p>')):
            self.assertEqual(add_spaces(text, locale), text)

    def test_code_scripts_and_comments_keep_their_text(self):
        kept = '<head><title>a<b>c</b></title></head><pre><b>a</b>b</pre><script>x="<b>a</b>b"</script><!-- <b>a</b>b -->'
        self.assertEqual(add_spaces(kept + '<p><b>a</b>and</p>', 'en'), kept + '<p><b>a</b> and</p>')

    def test_existing_translations_keep_their_actual_section_anchor(self):
        group = next(g for g in build.groups() if g['source'] == 'faq.html')
        routes = {'/faq': group, '/en/faq': group}
        self.assertEqual(build.map_reference('/faq?via=guide#pricing-ja', 'blog/example.html', 'en', routes, True), '/en/faq?via=guide#pricing-en')
        self.assertEqual(build.map_reference('/en/faq#pricing-en', 'example.html', 'es', routes, True), '/es/faq#pricing-ja')
        self.assertEqual(build.map_reference('/faq#unknown', 'example.html', 'en', routes, True), '/en/faq#unknown')

    def test_links_can_start_from_a_generated_language_route(self):
        routes = build.document_routes()
        self.assertEqual(build.map_reference('/en/captio/?from=guide#steps',
            'en/blog/example.html', 'es', routes, True), '/es/captio/?from=guide#steps')

    def test_missing_and_stale_catalogs_fail_before_output(self):
        source = '<html lang="ja"><head><title>説明</title></head><body><p>説明</p></body></html>'
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'en': 'en/source.html'}}
        unit = collect(source)[0]
        with patch.object(build, 'units_for', return_value=(source, collect(source))):
            with self.assertRaisesRegex(ValueError, 'missing'):
                build.translate_document(group, 'en', {}, {})
            with self.assertRaisesRegex(ValueError, 'stale source'):
                build.translate_document(group, 'en', {'ja:'+unit['id']: {'source': 'outdated', 'text': 'Description'}}, {})

    def test_arabic_task_labels_keep_at_sign_on_the_left_only_in_main_text(self):
        text = 'استخدم @Next・@Waiting و@Someday أو (@Reference).'
        labels = ('استخدم <bdi dir="ltr">@Next</bdi>・<bdi dir="ltr">@Waiting</bdi> '
                  'و<bdi dir="ltr">@Someday</bdi> أو (<bdi dir="ltr">@Reference</bdi>).')
        page = ('<head><title>Label @Next</title></head><nav> @Next </nav>'
                '<main><p title="Label @Waiting">' + text + '</p>'
                '<p>hello@Next.com و@NextItem و@Waiting-room وhttps://example.org/@Next أو @Next.org.</p>'
                '<script type="application/ld+json">{"description":"Label @Waiting"}</script>'
                '<code>@Someday</code><pre>@Reference</pre><!-- @Next --></main>')
        actual = build.isolate_task_labels(page, 'ar', 'example.html')
        self.assertEqual(actual, page.replace(text, labels))
        self.assertEqual(build.isolate_task_labels(actual, 'ar', 'example.html'), actual)
        self.assertEqual(build.isolate_task_labels(page, 'en', 'example.html'), page)

    def test_open_graph_alternate_never_points_at_the_generated_locale(self):
        def alternates(source, target, values, file='test.html'):
            group = {'source': 'source.html', 'sourceLocale': source, 'pages': {target: file}}
            page = build.Page(group, target, {}, {}, {}, [])
            tags = ''.join('<meta property="og:locale:alternate" content="' + code + '">' for code in values)
            output = build.localize_addresses(page, '<html><head>' + tags + '</head><body></body></html>')
            return re.findall(r'property="og:locale:alternate" content="([^"]+)"', output)
        self.assertEqual(alternates('en', 'ja', ['ja_JP']), ['en_US'])
        self.assertEqual(alternates('ja', 'en', ['en_US', 'ko_KR']), ['ja_JP', 'ko_KR'])
        self.assertEqual(alternates('ja', 'es', ['en_US']), ['en_US'])
        self.assertEqual(alternates('en', 'ja', ['ja_JP', 'en_US']), ['en_US'])
        self.assertEqual(alternates('ja', 'en', []), [])
        for file in build.MEASURED_PAGES:
            self.assertEqual(alternates('ja', 'es', ['es_ES'], file), ['es_ES'])

    def test_document_preserves_root_attributes_and_sets_rtl(self):
        source = '<html class="theme" lang="ja"><head><title>説明</title><meta property="og:locale" content="ja_JP"><meta content=\'https://simplememofast.com/source\' property=\'og:url\'><meta name="twitter:url" content="https://simplememofast.com/source"><script type="application/ld+json">{"@type":"WebPage","url":"https://simplememofast.com/source","inLanguage":"ja"}</script></head><body><details class="site-languages"><summary>JA</summary></details><main><h1>説明</h1></main></body></html>'
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'pages': {'ja': 'source.html', 'ar': 'ar/source.html'}}
        units = collect(source) + collect_extra(source)
        catalog = {'ja:'+u['id']: {'source': u['text'], 'text': 'وصف'} for u in units}
        with patch.object(build, 'units_for', return_value=(source, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f:s), patch('sync_page_design.transform', side_effect=lambda s, f:s):
            output = build.translate_document(group, 'ar', catalog, {'/source': group})
        self.assertIn('<html class="theme" lang="ar" dir="rtl">', output)
        self.assertIn('href="https://simplememofast.com/ar/source"', output)
        self.assertIn('<h1>وصف</h1>', output)
        self.assertNotIn('messages.', output)
        self.assertIn('property="og:locale" content="ar_SA"', output)
        self.assertIn("content='https://simplememofast.com/ar/source' property='og:url'", output)
        self.assertIn('name="twitter:url" content="https://simplememofast.com/ar/source"', output)
        payload=json.loads(re.search(r'<script type="application/ld\+json">(.*?)</script>',output,re.S)[1])
        self.assertEqual(payload['url'],'https://simplememofast.com/ar/source')
        self.assertEqual(payload['inLanguage'],'ar')

    def test_faq_schema_uses_the_visible_translation(self):
        faq = {'@type':'FAQPage','inLanguage':'ja','mainEntity':[{'@type':'Question','name':'質問ですか？','acceptedAnswer':{'@type':'Answer','text':'回答です。'}}]}
        source = '<html lang="ja"><head><!-- faq-schema: managed by scripts/inject_faq_schema.py --><script type="application/ld+json">'+json.dumps(faq,ensure_ascii=False)+'</script></head><body><details class="faq-item"><summary>質問ですか？</summary><p>回答です。</p></details></body></html>'
        translated = source.replace('<summary>質問ですか？</summary>','<summary>Is this a question?</summary>').replace('<p>回答です。</p>','<p>This is the answer.</p>')
        output = synchronize(source,translated,'https://simplememofast.com/en/example','en').replace('lang="ja"','lang="en"')
        self.assertEqual([row['state'] for row in audit_page('example',output)],['match'])
        self.assertIn('This is the answer.',output)

    def test_managed_faq_summary_still_matches_the_generator(self):
        from inject_faq_schema import extract_faqs
        faq = {'@type':'FAQPage','mainEntity':[{'@type':'Question','name':'質問ですか？','acceptedAnswer':{'@type':'Answer','text':'回答です。'}}]}
        source = '<html lang="ja"><head><!-- faq-schema: managed by scripts/inject_faq_schema.py --><script type="application/ld+json">'+json.dumps(faq,ensure_ascii=False)+'</script></head><body><details class="faq-details"><summary class="faq-summary">質問ですか？</summary><div class="faq-answer">回答です。</div></details></body></html>'
        translated = source.replace('質問ですか？','¿Pregunta?').replace('回答です。','Respuesta.').replace('lang="ja"','lang="es"')
        output = synchronize(source,translated,'https://simplememofast.com/es/example','es')
        self.assertEqual(extract_faqs(output,'es'),[('¿Pregunta?','Respuesta.')])
        self.assertEqual([row['state'] for row in audit_page('example',output)],['match'])

    def test_localized_store_landing_keeps_a_working_link_and_script_targets(self):
        from urllib.parse import parse_qs, urlsplit
        from site_translation_units import document_nodes

        group = next(g for g in build.groups() if g['source'] == 'tiktok/index.html')
        for locale, file in group['pages'].items():
            with self.subTest(locale=locale):
                source = (build.ROOT / file).read_text(encoding='utf-8')
                nodes = document_nodes(source)
                ids = {n.attrs['id'] for n in nodes if n.attrs.get('id')}
                # The original has two sets of instructions. Translations have one.
                # Accessing the removed English labels used to abort initialization.
                for element in re.findall(r"""document\.getElementById\(['"]([^'"]+)['"]\)""", source):
                    self.assertIn(element, ids)
                cta, = [n for n in nodes if n.attrs.get('id') == 'cta-button']
                self.assertEqual(cta.tag, 'a')
                self.assertEqual(cta.attrs.get('data-cta-placement'), 'hero')
                link = urlsplit(html.unescape(cta.attrs['href']))
                country = 'jp' if locale == 'ja' else 'us'
                self.assertEqual((link.scheme, link.netloc, link.path),
                                 ('https', 'apps.apple.com', f'/{country}/app/id{build.CONSTANTS["appStoreId"]}'))
                self.assertEqual(parse_qs(link.query).get('ct'), ['web_other_v1'])
                self.assertIn('noindex', next(n.attrs['content'] for n in nodes
                                               if n.tag == 'meta' and n.attrs.get('name') == 'robots'))

    def test_localized_utility_keeps_code_and_app_route(self):
        source = '<html><head></head><body><h1>認証</h1><div id="codeDisplay">------</div><a id="appLinkJa">開く</a><div class="lang-divider"></div><h2>Verification</h2><a id="appLinkEn">Open</a><script>var here = window.location.href;document.getElementById(\'appLinkJa\').setAttribute(\'href\', here);document.getElementById(\'appLinkEn\').setAttribute(\'href\', here);</script></body></html>'
        output = prepare_source(source, 'ja', 'verify.html')
        self.assertIn('id="codeDisplay"', output)
        self.assertNotIn('appLinkEn', output)
        self.assertIn('new URL("/verify" + window.location.search + window.location.hash, window.location.origin)',output)

    def test_program_binding_rejects_changed_source(self):
        code = "const message = '保存';"
        start = code.index("'保存'")
        row = {'file':'page.html','scriptHash':hashlib.sha256(code.encode()).hexdigest(),'start':start,'end':start+4,'literal':"'保存'",'source':'ja','text':'保存'}
        good, count = dynamic.wrap_code(code,[row])
        self.assertEqual(count,1)
        self.assertIn('SimpleMemoI18n.text',good)
        with self.assertRaisesRegex(ValueError,'Re-extract'):
            dynamic.inline_code('<script>'+code+' </script>','page.html',[row])

    def test_program_binding_parameters_come_from_the_literal(self):
        code = "const message = '保存 ' + count + ' 件';"
        literal = "'保存 ' + count + ' 件'"
        start = code.index(literal)
        row = {'file':'page.html','scriptHash':hashlib.sha256(code.encode()).hexdigest(),'start':start,
               'end':start+len(literal),'literal':literal,'source':'ja','text':'保存 {0} 件','parameters':['count']}
        good, count = dynamic.wrap_code(code,[row])
        self.assertEqual(count,1)
        self.assertIn('SimpleMemoI18n.format("保存 {0} 件",[count])',good)
        for parameters in (['fetch("//x")'], [''], [1], ['count + fetch("//x")']):
            with self.subTest(parameters=parameters), self.assertRaisesRegex(ValueError,'not an expression of its literal'):
                dynamic.wrap_code(code,[dict(row, parameters=parameters)])
        for text, parameters in (('保存 件', ['count']), ('保存 {1} 件', ['count']), ('保存 {0} {1} 件', ['count'])):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError,'placeholders do not match'):
                dynamic.wrap_code(code,[dict(row, text=text, parameters=parameters)])

    def test_program_binding_text_cannot_leave_an_inline_script(self):
        code = "const message = '保存';"
        start = code.index("'保存'")
        row = {'file':'page.html','scriptHash':hashlib.sha256(code.encode()).hexdigest(),'start':start,'end':start+4,'literal':"'保存'",'source':'ja'}
        # Ordinary closing tags already occur in approved fragments and stay as-is.
        good, count = dynamic.wrap_code(code,[dict(row, text='<span class="y">---</span>')])
        self.assertEqual(count,1)
        self.assertIn('SimpleMemoI18n.text("<span class=\\"y\\">---</span>")',good)
        for text in ('</script><script>alert(1)</script>', '保存</SCRIPT >', '<!-- 保存', '<script>保存'):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError,'cannot be embedded in a script'):
                dynamic.wrap_code(code,[dict(row, text=text)])

    def test_program_yaml_fragment_keeps_line_breaks_and_indentation(self):
        source = '<span>title:</span> 買い物\n<span>tags:</span> [<span>日用品</span>]\n<span>---</span>\n  本文\n'
        translations = {'title:':'title:', '買い物':'Shopping', 'tags:':'tags:',
                        '日用品':'Supplies', '本文':'Body'}
        catalog = {}
        for unit in collect(source):
            key = ('ja' if re.search(r'[\u3040-\u30ff\u3400-\u9fff]',unit['text']) else 'en') + ':' + unit['id']
            catalog[key] = {'source':unit['text'], 'text':translations[unit['text']]}
        actual = dynamic.translated_message({'source':'ja','text':source},'es',catalog)
        self.assertEqual(actual, '<span>title:</span> Shopping\n<span>tags:</span> [<span>Supplies</span>]\n<span>---</span>\n  Body\n')

    def test_initial_ai_tags_note_matches_interactive_translation_and_keeps_other_code(self):
        fragment = '<span>title:</span> 買い物\n<span>tags:</span> [<span>日用品</span>]\n<span>---</span>\n  本文\n'
        translations = {'title:':'title:', '買い物':'Shopping', 'tags:':'tags:',
                        '日用品':'Supplies', '本文':'Body'}
        catalog = {}
        for unit in collect(fragment):
            language = 'ja' if re.search(r'[\u3040-\u30ff\u3400-\u9fff]', unit['text']) else 'en'
            catalog[language + ':' + unit['id']] = {'source':unit['text'], 'text':translations[unit['text']]}
        binding = {'file':'ai-tags/index.html', 'source':'ja', 'text':fragment}
        unrelated = '<pre><code>' + fragment + '</code></pre>'
        source = '<pre id="demo-note" tabindex="0">' + fragment + '</pre>' + unrelated
        output = dynamic.initial_demo_note(source, binding['file'], 'en', catalog, [binding])
        interactive = dynamic.translated_message(binding, 'en', catalog)
        self.assertEqual(output, '<pre id="demo-note" tabindex="0">' + interactive + '</pre>' + unrelated)
        self.assertIn('Shopping\n', output)
        self.assertIn('\n  Body\n', output)
        self.assertEqual(collect(source), [])
        self.assertEqual(dynamic.initial_demo_note(source, 'other/index.html', 'en', {}, []), source)

    def test_program_fragment_keeps_protected_markup_encoded(self):
        # Escaped sample text inside <code> or an attribute must not become live
        # markup in the translated message; only translated text is decoded.
        fragment = ('<span class="c" title="&quot;&gt;">tags:</span> 買い物 '
                    '<code>&lt;img src=x onerror=1&gt;</code>\n本文 &amp; メモ\n')
        translations = {'tags:':'tags:', '買い物':'Shopping', '本文 & メモ':'Body & Memo'}
        catalog = {}
        for unit in collect(fragment):
            language = 'ja' if re.search(r'[぀-ヿ㐀-鿿]', unit['text']) else 'en'
            catalog[language + ':' + unit['id']] = {'source':unit['text'], 'text':translations[unit['text']]}
        binding = {'file':'ai-tags/index.html', 'source':'ja', 'text':fragment}
        actual = dynamic.translated_message(binding, 'en', catalog)
        self.assertEqual(actual, '<span class="c" title="&quot;&gt;">tags:</span> Shopping '
                                 '<code>&lt;img src=x onerror=1&gt;</code>\nBody & Memo\n')
        self.assertNotIn('<img', actual)
        source = '<pre id="demo-note">' + fragment + '</pre>'
        self.assertEqual(dynamic.initial_demo_note(source, binding['file'], 'en', catalog, [binding]),
                         '<pre id="demo-note">' + actual + '</pre>')

    def test_program_block_unit_keeps_skipped_child_encoded(self):
        # A skipped element inside an element unit is a raw token of that unit.
        # Element units are not decoded, so the escaped sample stays text.
        fragment = '<li>リンク <code>&lt;img src=x onerror=1&gt;</code> です</li>'
        [unit] = collect(fragment)
        self.assertEqual(unit['tag'], 'li')
        catalog = {'ja:' + unit['id']: {'source':unit['text'], 'text':'Link ZXQ0000 here'}}
        binding = {'file':'obsidian/index.html', 'source':'ja', 'text':fragment}
        actual = dynamic.translated_message(binding, 'en', catalog)
        self.assertEqual(actual, '<li>Link <code>&lt;img src=x onerror=1&gt;</code> here</li>')
        self.assertNotIn('<img', actual)

    def test_program_text_cannot_decode_into_markup(self):
        # validate() checks a translation with its ZXQ markers removed, so a '<'
        # placed before a protected token passes there; escaped source text
        # passes too. Both would only become markup after the token value is
        # restored and the #text unit is decoded, and these messages reach
        # innerHTML. The decoded value is checked instead.
        def catalog_for(fragment, translations):
            catalog = {}
            for unit in collect(fragment):
                language = source_language(unit, 'ja')
                if language != 'en':
                    catalog[language + ':' + unit['id']] = {'source':unit['text'], 'text':translations[unit['text']]}
            return catalog
        cases = (
            # Catalog only: a '<' placed before a brand, an address or a placeholder.
            ('<span class="c">tags:</span> Obsidian メモ\n', {'ZXQ0000 メモ':'<ZXQ0000 onmouseover=1> note'}),
            ('<span class="c">From:</span> 送信元 noreply@mail.simplememofast.com\n',
             {'送信元 ZXQ0000':'Sender <ZXQ0000 onmouseover=1>'}),
            ('保存 {0} 件', {'保存 ZXQ0000 件':'<ZXQ0000 saved'}),
            # Source only: escaped sample text in its own English text node.
            ('<span class="c">tags:</span> 買い物\n<span class="c">---</span>\n&lt;Obsidian onmouseover=1&gt;\n',
             {'買い物':'Shopping'}),
        )
        for fragment, translations in cases:
            catalog = catalog_for(fragment, translations)
            for unit in collect(fragment):
                entry = catalog.get('ja:' + unit['id'])
                if entry:
                    # Precondition of this case, not a requirement on validate().
                    self.assertIsNone(validate(unit['text'], entry['text'], 'en'),
                                      'validate() now rejects this case; it no longer reaches the decoded check')
            binding = {'file':'ai-tags/index.html', 'source':'ja', 'text':fragment}
            with self.subTest(fragment=fragment):
                with self.assertRaisesRegex(ValueError, 'Invalid dynamic translation: .*: unknown_markup'):
                    dynamic.translated_message(binding, 'en', catalog)
                with self.assertRaisesRegex(ValueError, 'unknown_markup'):
                    dynamic.initial_demo_note('<pre id="demo-note">' + fragment + '</pre>',
                                              binding['file'], 'en', catalog, [binding])
        # A '<' that cannot start a tag is ordinary text and is still decoded once.
        fragment = '<span class="c">tags:</span> 買い物\n<span class="c">---</span>\n1 &lt; 2 &amp;&amp; 3 &lt;3\n'
        binding = {'file':'ai-tags/index.html', 'source':'ja', 'text':fragment}
        self.assertEqual(dynamic.translated_message(binding, 'en', catalog_for(fragment, {'買い物':'Shopping'})),
                         '<span class="c">tags:</span> Shopping\n<span class="c">---</span>\n1 < 2 && 3 <3\n')

    def test_initial_ai_tags_note_rejects_missing_or_changed_approval(self):
        source = '<pre id="demo-note">本文</pre>'
        binding = {'file':'ai-tags/index.html', 'source':'ja', 'text':'本文'}
        for rows in ([], [dict(binding, file='other/index.html')],
                     [dict(binding, text='以前の本文')], [binding, binding]):
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, 'must match one approved program literal'):
                dynamic.initial_demo_note(source, binding['file'], 'en', {}, rows)
        for document in ('<pre>本文</pre>', source + source):
            with self.subTest(document=document), self.assertRaisesRegex(ValueError, 'Expected one initial AI-tags demo note'):
                dynamic.initial_demo_note(document, binding['file'], 'en', {}, [binding])

    def test_localized_module_names_hash_the_final_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp);folder=root/'memo-inbox';folder.mkdir()
            files = {
                'memo-inbox/core.123456789abc.js': "export const error='保存';",
                'memo-inbox/app.abcdef123456.js': "import {error} from './core.123456789abc.js';export const label='送信';",
            }
            rows=[];catalog={}
            for file,code in files.items():
                (root/file).write_text(code)
                word='保存' if 'core.' in file else '送信';literal="'"+word+"'";start=code.index(literal)
                rows.append({'file':file,'scriptHash':hashlib.sha256(code.encode()).hexdigest(),'start':start,'end':start+len(literal),'literal':literal,'source':'ja','text':word})
                unit=collect(word)[0];catalog['ja:'+unit['id']]={'source':unit['text'],'text':'Save' if word=='保存' else 'Send'}
            with patch.object(dynamic,'ROOT',root),patch.object(dynamic,'bindings',return_value=rows):
                assets, paths, _ = dynamic.locale_assets('en',catalog)
            for path,code in assets.items():
                self.assertIn(hashlib.sha256(code.encode()).hexdigest()[:12],path)
            core=Path(paths['/memo-inbox/core.123456789abc.js']).name
            app=assets[paths['/memo-inbox/app.abcdef123456.js'].lstrip('/')]
            self.assertIn("from './"+core+"'",app)
            self.assertNotIn('core.123456789abc.js',app)

    def test_japanese_dates_use_each_locales_date_format(self):
        from site_translation_dates import source_dates, localize_dates, leftover_dates
        unit = collect('<p>最終更新：<time>2026年10月4日</time>（2025年3月に改定、8月11日に計測。1年で削除）</p>')[0]
        dates = source_dates(unit)
        self.assertEqual(dates, [(2026, 10, 4), (2025, 3, None), (None, 8, 11)])
        cases = {
            'en': ('2026 years 10 month 4 days (revised 2025 year 3 month, measured 8 month 11 day, deleted in 1 year)',
                   'October 4, 2026 (revised March 2025, measured August 11, deleted in 1 year)'),
            'es': ('2026 años 10 mes 4 días; 2025 año 3 mes; 8 mes 11 día',
                   '4 de octubre de 2026; marzo de 2025; 11 de agosto'),
            'pt-BR': ('2026 ano 10 mês 04 dia', '4 de outubro de 2026'),
            'id': ('2026 tahun 10 bulan 4 hari; tanggal 11 bulan 8 tahun 2026', '4 Oktober 2026; tanggal 11 Agustus tahun 2026'),
            'tr': ('2026 yıl 10 ay 4 güncellemesi; 2025 yılı 3 ayında', '4 Ekim 2026 güncellemesi; 2025 yılı Mart ayında'),
            'ar': ('(نشر على 2026، 10 شهر 4)', '(نشر على 4 أكتوبر 2026)'),
        }
        for locale, (literal, expected) in cases.items():
            with self.subTest(locale=locale):
                self.assertEqual(localize_dates(literal, dates, locale), expected)
        # Only the source's own dates change: another year, a duration or a
        # version number stays as the translation wrote it.
        self.assertEqual(localize_dates('2024 año 10 mes; 3 meses', dates, 'es'), '2024 año 10 mes; 3 meses')
        self.assertEqual(localize_dates('2026年10月4日', dates, 'zh-Hans'), '2026年10月4日')
        self.assertEqual(leftover_dates('Desde 2026 año 9 mes', 'es'), ['2026 año 9 mes'])
        self.assertEqual(leftover_dates('Desde septiembre de 2026', 'es'), [])

    def test_links_that_name_their_language_are_not_localized(self):
        source = ('<html lang="ja"><head><title>説明</title></head><body><details class="site-languages"><summary>JA</summary></details>'
                  '<main><h1>説明</h1><p><a href="/en/source" lang="en">English report</a> <a href="/source">この記事</a></p></main></body></html>')
        group = {'source': 'source.html', 'sourceLocale': 'ja', 'existing': {'ja': 'source.html', 'en': 'en/source.html'},
                 'pages': {'ja': 'source.html', 'en': 'en/source.html', 'ko': 'ko/source.html'}}
        units = collect(source) + collect_extra(source)
        catalog = {'ja:' + u['id']: {'source': u['text'], 'text': re.sub(r'[\u3040-\u30ff\u3400-\u9fff]+', '설명', u['text'])} for u in units}
        routes = {'/source': group, '/en/source': group, '/ko/source': group}
        with patch('localization_registry.page_noindex', return_value=False), patch.object(build, 'units_for', return_value=(source, units)), patch('sync_shared_chrome.transform', side_effect=lambda s, f: s), patch('sync_page_design.transform', side_effect=lambda s, f: s):
            output = build.translate_document(group, 'ko', catalog, routes)
        self.assertIn('href="/en/source"', output, 'a link labelled as English keeps pointing at the English page')
        self.assertNotIn('<a href="/ko/source" lang="en"', output)
        self.assertIn('href="/ko/source"', output, 'an ordinary same-language link is still localized')

    def test_turkish_suffixes_follow_the_localized_date(self):
        from site_translation_dates import localize_dates
        self.assertEqual(localize_dates("9 ay 13'daki değişiklik", [(None, 9, 13)], 'tr'), "13 Eylül'deki değişiklik")
        self.assertEqual(localize_dates("2024 yılı 10 ayı 1'te sona erdi", [(2024, 10, 1)], 'tr'), "1 Ekim 2024'te sona erdi")
        self.assertEqual(localize_dates("2026 yıl 8 ay'den", [(2026, 8, None)], 'tr'), "Ağustos 2026'dan")

    def test_indonesian_noun_first_dates_are_localized(self):
        from site_translation_dates import localize_dates
        self.assertEqual(localize_dates('pada tanggal 13 bulan 7 tahun 2026 merupakan', [(2026, 7, 13)], 'id'),
                         'pada tanggal 13 Juli 2026 merupakan')

    def test_dates_with_the_noun_in_front_are_localized(self):
        from site_translation_dates import localize_dates
        cases = (
            ('es', 'Precios del mes 8 de 2026; el mes 8 de 2026', [(2026, 8, None)], 'Precios de agosto de 2026; agosto de 2026'),
            ('es', 'publicado el mes 8 3 de 2026', [(2026, 8, 3)], 'publicado el 3 de agosto de 2026'),
            ('pt-BR', 'mudou no mês 8 de 2026', [(2026, 8, None)], 'mudou em agosto de 2026'),
            ('id', 'sejak bulan 8 tahun 2026', [(2026, 8, None)], 'sejak Agustus 2026'),
            ('id', 'pada bulan 8', [(None, 8, None)], 'pada bulan Agustus'),
            ('ar', 'في الشهر 8 من عام 2026', [(2026, 8, None)], 'في أغسطس 2026'),
            ('ar', 'حتى الشهر 8 11', [(None, 8, 11)], 'حتى 11 أغسطس'),
        )
        for locale, literal, dates, expected in cases:
            with self.subTest(locale=locale, literal=literal):
                self.assertEqual(localize_dates(literal, dates, locale), expected)
        # Another month, a number that goes on and a duration stay as they are.
        self.assertEqual(localize_dates('el mes 9 de 2026; el mes 8.5', [(2026, 8, None)], 'es'), 'el mes 9 de 2026; el mes 8.5')
        self.assertEqual(localize_dates('8 bulan', [(2026, 8, None)], 'id'), '8 bulan')

    def test_a_year_that_stands_alone_is_not_an_amount_of_years(self):
        from site_translation_dates import source_dates, localize_dates
        self.assertEqual(source_dates(collect('<p>おすすめのメモアプリ【2026年版】。3年間の記録</p>')[0]), [(2026, None, None)])
        self.assertEqual(source_dates(collect('<p>2026年8月に確認（2026年版）</p>')[0]), [(2026, 8, None)])
        year = [(2026, None, None)]
        self.assertEqual(localize_dates('Las mejores apps [2026 años]', year, 'es'), 'Las mejores apps [2026]')
        self.assertEqual(localize_dates('Aplikasi terbaik 2026 tahun', year, 'id'), 'Aplikasi terbaik 2026')
        self.assertEqual(localize_dates('أفضل تطبيقات 2026 سنوات', year, 'ar'), 'أفضل تطبيقات 2026')
        self.assertEqual(localize_dates('2026 yılı için en iyi uygulamalar', year, 'tr'), '2026 yılı için en iyi uygulamalar')
        self.assertEqual(localize_dates('dentro de 3 años', year, 'es'), 'dentro de 3 años')

    def test_dates_without_the_word_for_month_are_localized(self):
        from site_translation_dates import localize_dates
        self.assertEqual(localize_dates('desde 2024 año 11.', [(2024, 11, None)], 'es'), 'desde noviembre de 2024.')
        self.assertEqual(localize_dates('mulai 2026 tahun 12', [(2026, 12, None)], 'id'), 'mulai Desember 2026')
        self.assertEqual(localize_dates('2026 tahun 12 23', [(2026, 12, 23)], 'id'), '23 Desember 2026')

    def test_generated_pages_name_their_machine_translated_original(self):
        from site_translation_notice import add_machine_translation_note
        group = {'source': 'blog/example.html', 'sourceLocale': 'ja', 'existing': {'ja': 'blog/example.html'},
                 'pages': {'ja': 'blog/example.html', 'es': 'es/blog/example.html'}}
        page = '<html lang="es"><body><main><h1>Título</h1><p>Texto</p></main></body></html>'
        output = add_machine_translation_note(page, group, 'es')
        self.assertIn('</h1>\n<p class="machine-translation-note" data-machine-translation-note=""', output)
        self.assertIn('<a href="/blog/example" hreflang="ja">Leer el original en japonés</a>', output)
        self.assertEqual(add_machine_translation_note(output, group, 'es'), output, 'the note is added once')
        self.assertEqual(add_machine_translation_note(page, group, 'ja'), page, 'editorial pages carry no note')
        english_source = dict(group, source='en/blog/example.html', sourceLocale='en', existing={'en': 'en/blog/example.html'})
        self.assertIn('hreflang="en">Leer el original en inglés</a>', add_machine_translation_note(page, english_source, 'es'))

    def test_pages_about_the_apps_voice_input_name_the_languages_it_lacks(self):
        from site_translation_notice import add_machine_translation_note
        group = {'source': 'blog/example.html', 'sourceLocale': 'ja', 'existing': {'ja': 'blog/example.html'},
                 'pages': {'ja': 'blog/example.html', 'tr': 'tr/blog/example.html'}}
        page = '<html><body><main><h1>T</h1><p>x</p></main></body></html>'
        about_voice = '<main><h1>題</h1><p>シンプルメモの<b>音声入力</b>で残します。</p></main>'
        apart = '<main><p>シンプルメモは無料で試せます。</p><p>音声入力は標準のメモでも使えます。</p></main>'
        in_navigation = '<nav><ul><li>シンプルメモの音声入力</li></ul></nav><main><p>題</p></main>'
        for locale, sentence in (('tr', 'Türkçeyi tanımıyor'), ('id', 'belum mengenali bahasa Indonesia'), ('ar', 'لا يتعرّف على العربية')):
            self.assertIn(sentence, add_machine_translation_note(page, group, locale, about_voice))
            for other in (apart, in_navigation, ''):
                self.assertNotIn(sentence, add_machine_translation_note(page, group, locale, other))
        for locale in ('ko', 'zh-Hant', 'zh-Hans', 'es', 'pt-BR'):
            self.assertNotIn('<br>', add_machine_translation_note(page, group, locale, about_voice))

    def test_noindex_editorial_results_are_excluded_in_all_inherited_locales(self):
        from localization_registry import indexed
        group = next(g for g in build.groups() if g['source'] == 'obsidian/uri-scheme/results/index.html')
        self.assertEqual(indexed(group, group['pages']), {})
        self.assertEqual(len(group['pages']), 10)

    def test_noindex_locales_leave_search_but_keep_the_language_menu(self):
        from localization_registry import indexed
        group = {'source': 'legal.html', 'existing': {'ja': 'legal.html'}, 'noindex': ['es'],
                 'pages': {'ja': 'legal.html', 'es': 'es/legal.html', 'ko': 'ko/legal.html'}}
        self.assertEqual(indexed(group, group['pages']), {'ja': 'legal.html', 'ko': 'ko/legal.html'})
        head = '<html><head><meta name="robots" content="max-snippet:-1"><title>t</title></head></html>'
        self.assertEqual(build.noindex_head(head).count('noindex'), 1)
        self.assertNotIn('max-snippet', build.noindex_head(head))
        self.assertIn('<head>\n  <meta name="robots" content="noindex, follow">', build.noindex_head('<html><head><title>t</title></head></html>'))

if __name__ == '__main__':
    unittest.main()

