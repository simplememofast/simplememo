import unittest
from unittest.mock import patch

import editorial_titles as titles


class EditorialTitlesTest(unittest.TestCase):
    page = ('<html><head><title>Notes &amp; lists</title>'
            '<meta property="og:title" content="Notes &amp; lists"></head>'
            '<body><h1>Notes &amp; lists</h1><svg><title>Icon</title></svg></body></html>')

    def test_scope_and_escaping(self):
        data = {'sources': {'src': {'title': 'Notes & lists', 'catalogTitle': 'Notes'}},
                'generated': {'dst': 'A & B < C'}}
        with patch.object(titles, 'titles', return_value=data):
            source = titles.translation_source(self.page, 'src')
            self.assertEqual(source, self.page.replace('Notes &amp; lists', 'Notes', 1))
            self.assertEqual(titles.translation_source(self.page, 'other'), self.page)
            localized = titles.localized_title(source, 'dst')
            self.assertEqual(localized, self.page.replace('Notes &amp; lists', 'A &amp; B &lt; C', 1))
            self.assertEqual(titles.localized_title(localized, 'dst'), localized)
            self.assertEqual(titles.localized_title(self.page, 'other'), self.page)
            with self.assertRaisesRegex(ValueError, 'source title changed'):
                titles.translation_source(source, 'src')

    def test_missing_and_duplicate_titles_fail(self):
        for markup in ['', '<title>A</title><title>B</title>']:
            with self.assertRaises(ValueError):
                titles.replace_title('<html><head>' + markup + '</head></html>', 'src', 'New')
