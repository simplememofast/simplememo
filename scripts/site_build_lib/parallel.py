"""Work shared by several processes, with the results in the order of the input."""
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context


def in_order(work, *inputs, jobs, chunksize=1):
    """map() in this many processes; one job stays in this process. Results always come in the order of the input."""
    if jobs < 2:
        yield from map(work, *inputs)
        return
    # spawn: a child starts clean and reads the tree itself, on macOS and in CI alike.
    with ProcessPoolExecutor(jobs, mp_context=get_context('spawn')) as pool:
        try:
            yield from pool.map(work, *inputs, chunksize=chunksize)
        except BaseException:
            pool.shutdown(cancel_futures=True)  # show the error now, not after the remaining pages
            raise


def default_jobs():
    """One process per processor, at most 8: one that translates holds about 300 MB of catalogs.

    The publish job of the Autopilot starts its script with python3 -E -s. It keeps
    its one process there: more than one has not been tried in that job.
    """
    return 1 if sys.flags.ignore_environment else min(os.cpu_count() or 1, 8)
