"""HTML read as text, for tools that must keep every other byte."""
import re
from html.parser import HTMLParser

# Elements that never have a closing tag.
VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())

# A tag as almost every tag here is written: name="value" attributes without a character reference.
PLAIN_START = re.compile(r'<([a-zA-Z][-a-zA-Z0-9]*)((?:[\t\n\r\f ]+[-a-zA-Z0-9_:.@]+="[^"&]*")*)[\t\n\r\f ]*>')
PLAIN_ATTRIBUTE = re.compile(r'([-a-zA-Z0-9_:.@]+)="([^"]*)"')
PLAIN_END = re.compile(r'</([a-zA-Z][-a-zA-Z0-9]*)>')
# What follows these tags may not be markup. Which ones depends on the Python version, so HTMLParser reads them.
NOT_PLAIN = frozenset('script style xmp iframe noembed noframes noscript textarea title plaintext'.split())


class SourceParser(HTMLParser):
    """An HTMLParser that knows where in the source each tag is, so a tool can edit only that place.

    Plain tags are read here with one regular expression each, everything else by HTMLParser. The handlers
    get the same calls either way.
    """

    def __init__(self, source, convert_charrefs=False):
        super().__init__(convert_charrefs=convert_charrefs)
        self.source = source
        self.dropped = 0  # characters read and no longer in rawdata
        self.index = 0  # in rawdata
        self.plain_tag = None

    def goahead(self, end):
        size = len(self.rawdata)
        super().goahead(end)
        self.dropped += size - len(self.rawdata)
        self.index = 0

    def updatepos(self, i, j):
        self.index = j
        return j

    def position(self):
        """Index in the source of what is being handled now."""
        return self.dropped + self.index

    def getpos(self):
        position = self.position()
        return self.source.count('\n', 0, position) + 1, position - self.source.rfind('\n', 0, position) - 1

    def get_starttag_text(self):
        return self.plain_tag or super().get_starttag_text()

    def parse_starttag(self, i):
        match = PLAIN_START.match(self.rawdata, i)
        tag = match and match[1].lower()
        if not match or tag in NOT_PLAIN:
            self.plain_tag = None
            return super().parse_starttag(i)
        self.lasttag = tag
        self.plain_tag = match[0]
        self.handle_starttag(tag, [(name.lower(), value) for name, value in PLAIN_ATTRIBUTE.findall(match[2])])
        return match.end()

    def parse_endtag(self, i):
        match = PLAIN_END.match(self.rawdata, i)
        if not match or self.cdata_elem:
            return super().parse_endtag(i)
        self.handle_endtag(match[1].lower())
        return match.end()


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
