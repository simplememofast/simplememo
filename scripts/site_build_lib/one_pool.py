"""One process pool at a time on this machine."""
import fcntl
import os
import sys
import time
from contextlib import contextmanager

# Not $TMPDIR: the applications that run the sessions do not all set it to the same folder.
POOL_LOCK = f'/tmp/simplememo-page-pool-{os.getuid()}.lock'
LONGEST_WAIT = 15 * 60  # seconds


@contextmanager
def one_pool():
    """Wait for the other pools on this machine, so that several sessions take turns.

    One pool already uses every processor, and a translating one takes up to 3 GB of memory. The system releases
    the lock when its process ends, however it ends. Without a lock file, or after LONGEST_WAIT, the pool starts
    all the same.
    """
    try:
        lock = os.open(POOL_LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    except OSError:
        yield
        return
    try:
        began = time.monotonic()
        waiting = False
        while time.monotonic() - began < LONGEST_WAIT:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if not waiting:
                    print('Another command is processing all pages on this machine. Waiting for it.', file=sys.stderr, flush=True)
                waiting = True
                time.sleep(.2)
        yield
    finally:
        os.close(lock)
