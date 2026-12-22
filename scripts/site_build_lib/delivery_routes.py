"""Which pages get their shared CSS in which form. The generators read it here, not from each other.

A page gets the first form that applies:
  search profile   reviewed derivatives (search_css_profiles.py)
  first paint      reviewed first-screen rules, then the full files (critical_css.py)
  inline           the rules the page can use; pages already written that way (page_css_inline.py)
  ordinary links   everything else
"""
import json
from functools import lru_cache


@lru_cache(maxsize=4)
def search_profiles(root):
    """{route: its stylesheets} for pages with a search profile."""
    return json.loads((root / 'scripts/perf/search-css-profiles.json').read_text())


@lru_cache(maxsize=4)
def first_paint(root):
    """{route: its sheets and page digest} for pages with first-paint CSS."""
    path = root / 'scripts/perf/critical-css.json'
    return json.loads(path.read_text()) if path.exists() else {}
