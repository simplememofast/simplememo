#!/usr/bin/env python3
"""Fast dependency-free guard, also called by the existing SEO CSS check."""
from __future__ import annotations
import gzip
import hashlib
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path
from build_home import (ROOT, OUT, PAGES, DESIGN, characters, digest, page_tokens, purge_unused,
                        is_editorial_home, editorial_contract_errors, build_editorial_home)


# Lighthouse 12.8.2 (simulate) over scripts/perf/server.py (gzip-6, 190-byte HTTP/1.0 headers)
# receives 14,600 + 29,200 bytes in two round trips; one byte more costs a third round trip,
# +150 ms on FCP and LCP. Measured 2026-11-13: body 43,560 B -> FCP 902 / LCP 1,502 ms;
# 43,700 B -> 1,052 / 1,652 ms. The Japanese page keeps 200 B of headroom below the edge.
TWO_ROUND_TRIP_BODY = 14_600 + 29_200 - 190
HOME_BODY_BUDGET = TWO_ROUND_TRIP_BODY - 200


def glyph_signature(codes: set[int]) -> str:
    return digest(','.join(map(str, sorted(codes))).encode())


def validate(root: Path = ROOT) -> list[str]:
    errors: list[str] = []
    manifest = json.loads((root / OUT / 'manifest.json').read_text())
    for name, expected in manifest['inputs'].items():
        path = root / name
        if not path.is_file() or digest(path.read_bytes()) != expected:
            errors.append(f'Changed source: {name}')
    for name, expected in manifest['assets'].items():
        path = root / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected['sha256']:
            errors.append(f'Missing or changed asset: {name}')
    shared = (root / 'assets/css/style.min.css').read_text()
    hero = (root / 'assets/css/home-hero.css').read_text()
    strip_faces = lambda css: re.sub(r'@font-face\s*\{[^{}]*\}', lambda m: '' if "font-family:'Noto Sans JP';" in m[0] else m[0], css)
    for page in PAGES:
        html = (root / page).read_text()
        if glyph_signature(characters(html, shared + hero)) != manifest['pages'][page]['glyphs_sha256']:
            errors.append(f'Changed glyph inventory: {page}')
        editorial = is_editorial_home(html, page)
        if editorial != (manifest['pages'][page].get('profile') == 'editorial'):
            errors.append(f'Homepage profile differs from manifest: {page}')
        if editorial:
            errors.extend(f'{page}: {error}' for error in editorial_contract_errors(html))
            css_name = 'assets/css/home-editorial.css'
            expected_hash = hashlib.sha256((root / css_name).read_bytes()).hexdigest()[:10]
            # A late-loaded stylesheet (scripts/critical_css.py) is delivered by its placeholder.
            if not re.search(r'<(?:link\b[^>]*href|script type="text/plain" data-critical-css-late-href)="/'
                             + re.escape(css_name) + r'\?v=' + expected_hash + r'"',
                             # the <noscript> copy of a deferred first-paint link is not the delivered link
                             re.sub(r'<noscript>.*?</noscript>', '', html, flags=re.S)):
                errors.append(f'Stale editorial CSS link: {page}')
            # Re-apply the same deterministic native hints without Pillow/font
            # dependencies: a changed preload, sizes or source must fail here.
            source = re.search(r'<source data-home-perf="image"[^>]*srcset="([^"]+)"', html)
            if not source:
                errors.append(f'Missing editorial generated image source: {page}')
            else:
                try:
                    if build_editorial_home(html, source[1]) != html:
                        errors.append(f'Stale editorial image hints: {page}')
                except (AssertionError, ValueError) as exc:
                    errors.append(f'Invalid editorial image hints: {page}: {exc}')
        else:
            # Legacy layouts retain the same inline CSS contracts. The new
            # editorial family has its own source-hashed stylesheet above.
            base = purge_unused(strip_faces(shared), page_tokens(html, root)) if page == 'index.html' else strip_faces(shared)
            for kind, expected in [('base', base), ('hero', hero)]:
                match = re.search(rf'<style data-home-perf="{kind}">\n(.*?)\n</style>', html, re.S)
                if not match or (strip_faces(match[1]) if kind == 'base' else match[1]) != expected:
                    errors.append(f'Stale inline {kind} CSS: {page}')
            if page == 'index.html':
                design = re.search(rf'<style data-perf-source="/{re.escape(DESIGN)}">\n(.*?)\n</style>', html, re.S)
                if not design or design[1] != purge_unused((root / DESIGN).read_text(encoding='utf-8'), page_tokens(html, root)):
                    errors.append(f'Stale inline site-design CSS: {page}')
                if re.search(rf'<link rel="stylesheet" href="/{re.escape(DESIGN)}', html):
                    errors.append(f'site-design.css is both linked and inlined: {page}')
        if page == 'index.html':
            body = len(gzip.compress(html.encode(), compresslevel=6, mtime=0))
            if body > HOME_BODY_BUDGET:
                errors.append(f'index.html is {body} B after gzip-6; keep it at or below {HOME_BODY_BUDGET} B '
                              f'(above {TWO_ROUND_TRIP_BODY} B the lab document needs a third round trip: +150 ms FCP and LCP)')
        for asset in set(re.findall(r'/assets/home-perf/[^\s\'"<>),]+', html)):
            if asset.lstrip('/') not in manifest['assets']:
                errors.append(f'Untracked asset URL: {asset}')
    return errors


def selftest() -> None:
    assert not validate(), 'Cannot test a stale build'
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        manifest = json.loads((ROOT / OUT / 'manifest.json').read_text())
        names = set(manifest['inputs']) | set(manifest['assets']) | set(PAGES) | {OUT + '/manifest.json'}
        # The purged inline copy also depends on the scripts each page loads.
        names |= {src.lstrip('/') for page in PAGES for src in re.findall(r'<script\b[^>]*\bsrc="(/[^"?#]+)', (ROOT / page).read_text())
                  if (ROOT / src.lstrip('/')).is_file()}
        for name in names:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, root / name)
        assert not validate(root)
        page = root / 'index.html'
        before = page.read_text()
        page.write_text(before.replace('</body>', '𠮷</body>'))
        assert any('glyph inventory' in e for e in validate(root)), 'New glyph was not detected'
        if is_editorial_home(before):
            page.write_text(before.replace('home-editorial.css?v=', 'missing-editorial.css?v=', 1))
            assert any('editorial CSS' in e for e in validate(root)), 'Missing editorial CSS was not detected'
            page.write_text(before.replace('imagesizes="', 'imagesizes="99vw, ', 1))
            assert any('editorial image' in e for e in validate(root)), 'Mismatched responsive preload was not detected'
            page.write_text(before.replace('class="hero__photograph"', 'class="missing-photograph"', 1))
            assert validate(root), 'Missing editorial portrait was not detected'
            page.write_text(before)
            css = root / 'assets/css/home-editorial.css'
            saved_css = css.read_text()
            css.write_text(saved_css + '\n/* changed */')
            assert any('Changed source' in e for e in validate(root)), 'Changed editorial CSS was not detected'
            css.write_text(saved_css)
        else:
            page.write_text(before.replace('data-home-perf="hero"', 'data-home-perf="broken"'))
            assert any('inline hero' in e for e in validate(root)), 'Missing CSS was not detected'
            shared_css = (root / 'assets/css/style.min.css').read_text()
            inline_base = re.search(r'<style data-home-perf="base">\n(.*?)\n</style>', before, re.S)[1]
            dropped = next(name for name in sorted(set(re.findall(r'\.([A-Za-z_][\w-]*)', shared_css)))
                           if name not in page_tokens(before, root) and f'.{name}' not in inline_base)
            page.write_text(before.replace('</main>', f'<p class="{dropped}"></p></main>', 1))
            assert any('inline base' in e for e in validate(root)), f'Newly used class .{dropped} was not detected'
            page.write_text(before.replace('<style data-perf-source="/assets/css/site-design.css">\n', '<style data-perf-source="/assets/css/site-design.css">\nbody{}', 1))
            assert any('site-design' in e for e in validate(root)), 'Edited inline site-design CSS was not detected'
        # Grow the filler until the page is just past the budget, so the case holds whatever the headroom is.
        filler, count = '', 0
        while len(gzip.compress(before.replace('</body>', filler + '</body>', 1).encode(), compresslevel=6, mtime=0)) <= HOME_BODY_BUDGET:
            filler += ''.join(f'<!-- {digest(str(i).encode())} -->' for i in range(count, count + 50))
            count += 50
        page.write_text(before.replace('</body>', filler + '</body>', 1))
        assert any('after gzip-6' in e for e in validate(root)), 'A document past the two-round-trip budget was not detected'
        page.write_text(before)
        asset = root / next(iter(manifest['assets']))
        saved = asset.read_bytes()
        asset.write_bytes(b'corrupt')
        assert any('changed asset' in e for e in validate(root)), 'Corrupt asset was not detected'
        asset.write_bytes(saved)
        source = root / 'assets/css/style.min.css'
        source.write_text(source.read_text() + '\n/* changed */')
        assert any('Changed source' in e for e in validate(root)), 'Changed shared CSS was not detected'
    purge_selftest()
    print('PASS: homepage guard accepts valid output and rejects CSS, glyph, image, budget and asset regressions; purge rules hold.')


def purge_selftest() -> None:
    present = {'a', 'b', 'nav'}
    cases = [
        ('.a{x:1}', '.a{x:1}'),                                  # present class kept verbatim
        ('.zz{x:1}', ''),                                        # absent class dropped
        ('.a,.zz,.b{x:1}', '.a,.b{x:1}'),                        # selector list narrowed
        ('.a:not(.zz){x:1}', '.a:not(.zz){x:1}'),                # negation never requires a name
        (':is(.zz,.a) p{x:1}', ':is(.zz,.a) p{x:1}'),            # alternatives never require a name
        ('a[href$=".zz"]{x:1}', 'a[href$=".zz"]{x:1}'),          # attribute values are not classes
        ('p::before{content:"}{.zz"}', 'p::before{content:"}{.zz"}'),  # braces inside strings
        ('/* .zz{} */.a{x:1}', '.a{x:1}'),                       # comments dropped, never parsed as rules
        ('/* a, b */.a{x:1}/* c */', '.a{x:1}'),                 # commas inside comments do not split
        ('@media (min-width:1px){/* x */.a{x:2}}', '@media (min-width:1px){.a{x:2}}'),
        ('.a /* .zz */ p{x:1}', '.a /* .zz */ p{x:1}'),          # names inside comments are not required
        ('@media (min-width:1px){.zz{x:1}}', ''),                # emptied grouping rule dropped
        ('@media (min-width:1px){.zz{x:1}.a{x:2}}', '@media (min-width:1px){.a{x:2}}'),
        ('@keyframes zz{from{x:0}}', '@keyframes zz{from{x:0}}'),  # other at-rules kept
        ('@font-face{font-family:x}', '@font-face{font-family:x}'),
        ('#zz{x:1}#nav{x:2}', '#nav{x:2}'),                      # ids follow the same rule
        ('body{margin:0}', 'body{margin:0}'),                    # element rules always kept
    ]
    for css, expected in cases:
        actual = purge_unused(css, present)
        assert actual == expected, f'purge({css!r}) = {actual!r}, expected {expected!r}'


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        selftest()
    else:
        errors = validate()
        if errors:
            raise SystemExit('FAIL: regenerate with python scripts/perf/build_home.py --write\n' + '\n'.join(errors))
        print('PASS: homepage source hashes, glyphs, inline CSS and asset integrity.')
