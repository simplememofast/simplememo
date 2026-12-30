"""Remember one successful local translation check in this worktree's Git directory.

A page can refer to another page or to an asset by name. Compare the entire
checkout, including the generated files and the generator, not a hand-maintained
list of dependencies. A miss always runs the ordinary whole-site check.
"""
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root, stderr=subprocess.DEVNULL)


def inventory(root):
    """Return paths and change stamps. Unknown local inputs make the result ineligible."""
    # Include ignored files here: an ignored translation catalog can still be read.
    # Installed Node dependencies, Python bytecode and Finder metadata are not site inputs.
    extras = git(root, 'ls-files', '-z', '--others', '--directory').split(b'\0')
    for name in extras:
        if name in (b'', b'node_modules/', b'tools/node_modules/', b'__pycache__/'):
            continue
        if not name.endswith(b'/__pycache__/') and os.path.basename(name) != b'.DS_Store':
            return None
    files = {}
    directories = {root}
    for raw in git(root, 'ls-files', '-z', '--cached').split(b'\0')[:-1]:
        path = root / os.fsdecode(raw)
        if path.name.startswith(('.env', '.dev.vars')) and raw != b'tools/.env.example':
            return None
        # A replaced parent directory can redirect a regular file outside this checkout.
        parent = path.parent
        while parent not in directories:
            if not stat.S_ISDIR(parent.lstat().st_mode):
                return None
            directories.add(parent)
            parent = parent.parent
        info = path.lstat()
        if raw == b'AGENTS.md' and stat.S_ISLNK(info.st_mode) and os.readlink(path) == 'CLAUDE.md':
            # The target is itself tracked and hashed.
            continue
        if not stat.S_ISREG(info.st_mode) or path in files:
            return None
        files[path] = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
    return files


def fingerprint(files):
    runtime = (sys.executable, sys.version, sys.flags, sys.path, sys.getfilesystemencoding())
    result = hashlib.sha256(repr(runtime).encode())
    for path, stamp in files.items():
        result.update(os.fsencode(path) + b'\0')
        result.update(repr(stamp).encode() + b'\0')
        result.update(hashlib.sha256(path.read_bytes()).digest())
    return result.hexdigest() + '\n'


def recheck(root, jobs):
    """Return the check's status, or None to let the caller run normally."""
    overrides = {'CI', 'GITHUB_ACTIONS', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'PYTHONPATH'}
    if sys.flags.ignore_environment or overrides.intersection(os.environ):
        return None
    status = None
    try:
        folder = Path(os.fsdecode(git(root, 'rev-parse', '--absolute-git-dir').rstrip(b'\n')))
        receipt = folder / 'simplememo-translations.checked'
        before = inventory(root)
        if not before:
            return None
        key = fingerprint(before)
        if (not receipt.is_symlink() and receipt.is_file() and receipt.stat().st_size == len(key)
                and receipt.read_bytes() == key.encode()):
            if inventory(root) == before:
                print('Translations unchanged since the last successful full check (local cache).')
                return 0
            return None

        # Start after taking the snapshot. Reuse neither imports from before it
        # nor bytecode left by another branch with the same file sizes and mtimes.
        with tempfile.TemporaryDirectory(dir=folder) as scratch:
            status = subprocess.run([sys.executable, '-X', 'pycache_prefix=' + scratch,
                                     'scripts/build_site_translations.py', '--check', '--jobs', str(jobs)],
                                    cwd=root).returncode
            if (status == 0 and inventory(root) == before
                    and fingerprint(before) == key and inventory(root) == before):
                draft = Path(scratch) / 'checked'
                draft.write_bytes(key.encode())
                draft.replace(receipt)
    except (OSError, subprocess.CalledProcessError):
        pass  # Missing or unusable cache: keep the actual result, or let the caller check.
    return status
