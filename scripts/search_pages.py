#!/usr/bin/env python3
"""Find the first literal match per hand-edited HTML page in the translation registry."""
import argparse
import sys
from localization_registry import ROOT, LOCALES, groups


def matches(root, topics, text, locale=None):
    """Yield a line number and a short excerpt, even for single-line HTML."""
    needle = text.encode('utf-8')
    for group in topics:
        for language, file in group['existing'].items():
            if locale and language != locale:
                continue
            path = root / file
            if path.resolve() != path:
                raise ValueError(f'Cannot search a linked page: {file}')
            data = path.read_bytes()
            start = data.find(needle)
            if start < 0:
                continue
            end = start + len(needle)
            left = max(data.rfind(b'\n', 0, start) + 1, start - 160)
            right = data.find(b'\n', end, end + 160)
            before = data[left:start].decode('utf-8', errors='ignore')[-40:]
            after = data[end:right if right >= 0 else end + 160].decode('utf-8', errors='ignore')[:40]
            line = data.count(b'\n', 0, start) + 1
            yield f'{file}:{line}: {before}{text}{after}'.rstrip('\r')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('text', help='case-sensitive, one-line literal')
    parser.add_argument('--locale', choices=LOCALES, help='only authored pages in this language')
    parser.add_argument('--limit', type=int, default=20, help='maximum pages to print (default: 20, 0: all)')
    args = parser.parse_args(argv)
    if not args.text or '\n' in args.text or '\r' in args.text or args.limit < 0:
        parser.error('provide a non-empty single line and a non-negative limit')
    try:
        topics = groups()
        if not topics:
            raise ValueError('Missing or empty translation registry')
        found = False
        for i, line in enumerate(matches(ROOT, topics, args.text, args.locale)):
            if args.limit and i >= args.limit:
                print('More authored pages match. Use --limit 0 to see all.', file=sys.stderr)
                break
            print(line)
            found = True
        return 0 if found else 1
    except (OSError, ValueError, KeyError) as error:
        print(f'Cannot search authored pages: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
