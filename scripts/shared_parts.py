"""What sync_page_design.py and sync_shared_chrome.py do in the same way: renew one shared part of every page.

A page on disk carries its CSS in the delivered form (search_css_profiles.py), and the tools edit the form
its author wrote. So for every page: read it, undo the delivery, renew the part, deliver again, compare.
"""
import argparse
import subprocess
from functools import partial
from pathlib import Path

from search_css_profiles import apply, normalize
from site_build_lib.parallel import add_jobs_option, in_order

ROOT = Path(__file__).resolve().parent.parent


def options(description):
    parser = argparse.ArgumentParser(description=description)
    mode = parser.add_mutually_exclusive_group(required=True)
    for form in ('--write', '--check', '--selftest'):
        mode.add_argument(form, action='store_true')
    parser.add_argument('pages', nargs='*', metavar='PAGE.html')
    add_jobs_option(parser)
    return parser.parse_args()


def renewed(transform, page):
    """The page as it should be on disk, or None when it already is."""
    old = (ROOT / page).read_text()
    new = apply(transform(normalize(old, page), page), page)
    return None if new == old else new


def outdated(transform, args):
    """(page, its new text) for each page that has to change, in the order the pages were named or git lists them."""
    pages = args.pages or subprocess.check_output(['git', 'ls-files', '*.html'], cwd=ROOT, text=True).splitlines()
    for page, new in zip(pages, in_order(partial(renewed, transform), pages, jobs=args.jobs, least=50)):
        if new is not None:
            yield page, new


def report(title, changed, args):
    """Print the result; return the exit code."""
    print(f'{title}: {len(changed)} ' + ('updated' if args.write else 'stale') + ' pages')
    if changed and not args.write:
        print('\n'.join(changed))
        return 1
    return 0
