"""Keep the content signatures of page versions between runs of generate_sitemap.py --cache on one machine.

A committed version of a page never changes, and most of the time goes into reading old versions.
Only a developer's run uses this (site_build.py, preflight.mjs). CI computes every signature each time.
When the file is missing, damaged or made by other rules, all signatures are computed again.
"""
import contextlib
import hashlib
import json
import os
import sys
from pathlib import Path


def place():
    """Outside the repository, so that every worktree shares it and Git never sees it.

    One file for each Python: site_build.py restarts itself with a newer one, preflight.mjs starts `python3`.
    Their rules() differ, so in a shared file each would throw away what the other had kept.
    """
    name = 'page-signatures-%d.%d.json' % sys.version_info[:2]
    return Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'simplememo-site' / name


def rules():
    """What a signature depends on besides the page: how content is counted, and the HTML parsers (ours and Python's)."""
    code = b''.join((Path(__file__).parent / name).read_bytes() for name in ('sitemap_lastmod.py', 'site_build_lib/html_text.py'))
    return hashlib.sha256(code + sys.version.encode()).hexdigest()


# Taken once, on import. What a run computes belongs to the code it started with, not to what an edit
# or another branch has put on disk by the time it saves.
RULES = rules()


def load(path):
    """{Git blob id: signature} from an earlier run, or {}."""
    try:
        saved = json.loads(path.read_text(encoding='utf-8'))
        signatures = saved['signatures']
        if saved['rules'] == RULES and all(len(blob) == 40 and len(signature) == 64 for blob, signature in signatures.items()):
            return signatures
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return {}


def save(path, signatures):
    """Write beside the file and rename, so that a run at the same time never reads half of it."""
    draft = path.with_name(f'{path.name}.{os.getpid()}')
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        draft.write_text(json.dumps({'rules': RULES, 'signatures': signatures}), encoding='utf-8')
        draft.replace(path)
    except OSError as error:
        with contextlib.suppress(OSError):
            draft.unlink()
        print(f'signatures not kept for the next run: {error.strerror}', file=sys.stderr)
