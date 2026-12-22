"""HTML read as text, for tools that must keep every other byte."""
import re
from html.parser import HTMLParser

# Elements that never have a closing tag.
VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())


class SourceParser(HTMLParser):
    """An HTMLParser that knows where in the source each tag is, so a tool can edit only that place."""

    def __init__(self, source, convert_charrefs=False):
        super().__init__(convert_charrefs=convert_charrefs)
        self.source = source
        # Only "\n" starts a new line for getpos(); str.splitlines() would count more.
        self.line_starts = [0, *(match.end() for match in re.finditer('\n', source))]

    def position(self):
        """Index in the source of what is being handled now."""
        line, column = self.getpos()
        return self.line_starts[line - 1] + column


HEAD_TAG = re.compile(r'<head(?![^\t\n\r\f />])', re.I)


class _HeadRead(Exception):
    """The head is over and no other one follows: the body cannot add anything."""


class HeadParser(SourceParser):
    """A SourceParser for what is in the head. A subclass calls head_closed() at </head>, and read() stops there."""

    def read(self):
        try:
            self.feed(self.source)
            self.close()
        except _HeadRead:
            pass

    def head_closed(self):
        if not HEAD_TAG.search(self.source, self.position()):  # a second head is not valid HTML, but it is read too
            raise _HeadRead


def active_stylesheets(source):
    """The stylesheet links and style blocks of the head that take effect, exactly as written."""
    return _ActiveHead(source).resources


class _ActiveHead(HeadParser):
    """Collect real active stylesheet spans, not matches in text or comments."""

    def __init__(self, source):
        super().__init__(source)
        self.in_head = False
        self.inert = []
        self.style = None
        self.resources = set()
        self.read()

    def handle_starttag(self, tag, attrs):
        if tag == 'head':
            self.in_head = True
        if not self.in_head:
            return
        if tag in ('noscript', 'template'):
            self.inert.append(tag)
        if self.inert:
            return
        if tag == 'link' and dict(attrs).get('rel') == 'stylesheet':
            self.resources.add(self.get_starttag_text())
        if tag == 'style':
            self.style = self.position()

    def handle_endtag(self, tag):
        if not self.in_head:
            return
        if self.inert and tag == self.inert[-1]:
            self.inert.pop()
            return
        if self.inert:
            return
        if tag == 'style' and self.style is not None:
            end = self.source.index('>', self.position()) + 1
            self.resources.add(self.source[self.style:end])
            self.style = None
        if tag == 'head':
            self.in_head = False
            self.head_closed()
