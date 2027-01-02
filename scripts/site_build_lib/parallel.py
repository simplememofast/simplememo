"""Work shared by several processes, with the results in the order of the input."""
import os
import sys
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from itertools import islice
from multiprocessing import get_context
from .one_pool import one_pool


def _run_batch(work, batch):
    return [work(*arguments) for arguments in batch]


def in_order(work, items, *more, jobs, least=1):
    """map(work, items, *more) in up to `jobs` processes. Results always come in the order of the items.

    least: how many items make it worth starting a process. Without enough for two, all stay in this process.
    """
    jobs = min(jobs, len(items) // least)
    if jobs < 2:
        # Not `yield from map(...)`: a page whose work raises StopIteration (a bare next()) would then read
        # as the end of the list, and every page after it would be skipped without an error.
        for arguments in zip(items, *more):
            yield work(*arguments)
        return
    # Executor.map eagerly submits the entire site on Python < 3.14. Keep a
    # running batch and a spare per worker, even if the first page is slow.
    rows = zip(items, *more)
    size = min(least, 8)
    pending = deque()
    # spawn: a child starts clean and reads the tree itself, on macOS and in CI alike.
    with one_pool(), ProcessPoolExecutor(jobs, mp_context=get_context('spawn')) as pool:
        try:
            while True:
                while len(pending) < 2 * jobs:
                    batch = list(islice(rows, size))
                    if not batch:
                        break
                    pending.append(pool.submit(_run_batch, work, batch))
                if not pending:
                    return
                yield from pending.popleft().result()
        except BaseException:
            pool.shutdown(cancel_futures=True)  # show the error now, not after the remaining pages
            raise


def default_jobs():
    """One process per processor, at most 8: one that translates holds about 300 MB of catalogs.

    The publish job of the Autopilot starts its script with python3 -E -s. It keeps
    its one process there: more than one has not been tried in that job.
    """
    return 1 if sys.flags.ignore_environment else min(os.cpu_count() or 1, 8)


def add_jobs_option(parser):
    parser.add_argument('--jobs', type=int, default=default_jobs(), metavar='N',
                        help='processes to use (default here: %(default)s). The result does not depend on it')
