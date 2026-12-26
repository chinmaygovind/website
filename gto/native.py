"""Running ``gtoprice``, the C++ half of the marking, without being hurt by it.

The box is two cores and a gigabyte or two shared by seven services, and this is
the only thing on it that would happily use all of both. So every run is niced,
single threaded, given a memory and a time budget it enforces itself, and killed
from outside if it ever outstays them; and only **one solve runs at a time
across all three workers**, by a lock on a file, because the lock has to be
seen by processes that share nothing else.

**No binary is a normal state, not an error.** ``available()`` runs it once and
believes what happens: missing, built for a processor this is not, or not
executable all come out as ``False``, and ``review.py`` then marks hands the way
it did before any of this existed. Nothing that calls this may raise because of
it, so ``run`` answers ``None`` for every kind of failure and logs which.
"""

import contextlib
import fcntl
import json
import logging
import os
import subprocess
import tempfile
import time

log = logging.getLogger("gto.native")

HERE = os.path.dirname(os.path.abspath(__file__))

#: One built on this machine, and the one that came with the checkout. **The newer
#: file wins**: a local build is what somebody working on it wants to run, until a
#: checkout brings a later one. It used to win at any age, and quietly priced hands
#: with code that had since been fixed.
PLACES = (
    os.path.join(HERE, "solver", "gtoprice"),
    os.path.join(HERE, "solver", "bin", "gtoprice-x86-64-v3"),
)

#: What one solve may spend. ``GTO_SOLVE_SECONDS=0`` switches solving off and
#: leaves the pricing against the bots, which costs a fraction of a second.
#: ``SOLVE_MB`` is a ceiling on the whole process, not on the solver's tables:
#: ``gtoprice`` counts everything first and has the kernel hold it to the number.
SOLVE_SECONDS = float(os.environ.get("GTO_SOLVE_SECONDS", 5))
SOLVE_MB = float(os.environ.get("GTO_SOLVE_MB", 150))
SOLVE_THREADS = int(os.environ.get("GTO_SOLVE_THREADS", 1))
#: How long a hand waits for somebody else's solve before going without.
LOCK_SECONDS = float(os.environ.get("GTO_SOLVE_WAIT", 40))

LOCK = os.path.join(tempfile.gettempdir(), "gtoprice.lock")

_checked = {}


def binary():
    """The path of a binary that runs here, or ``None``."""
    forced = os.environ.get("GTO_SOLVER_BIN")
    found = []
    for path in ((forced,) if forced else PLACES):
        try:
            found.append((os.stat(path).st_mtime_ns, path))
        except OSError:
            continue
    for stamp, path in sorted(found, reverse=True):
        key = (path, stamp)
        if key not in _checked:
            try:
                done = subprocess.run([path, "version"], capture_output=True,
                                      timeout=5)
                _checked[key] = (done.returncode == 0
                                 and done.stdout.startswith(b"gtoprice"))
            except (OSError, subprocess.SubprocessError):
                _checked[key] = False
            if not _checked[key]:
                log.warning("%s is there and does not run on this machine", path)
        if _checked[key]:
            return path
    return None


def available():
    return binary() is not None


def can_solve():
    return available() and SOLVE_SECONDS > 0


def run(command, request, timeout):
    """One request, one answer, or ``None`` and a line in the log."""
    path = binary()
    if path is None:
        return None
    try:
        done = subprocess.run(["nice", "-n", "10", path, command],
                              input=request.encode(), capture_output=True,
                              timeout=timeout)
    except (OSError, subprocess.SubprocessError) as e:
        log.warning("gtoprice %s: %s", command, type(e).__name__)
        return None
    if done.returncode != 0:
        log.warning("gtoprice %s failed (%s): %s", command, done.returncode,
                    done.stderr.decode(errors="replace").strip()[:400])
        return None
    try:
        return json.loads(done.stdout)
    except ValueError:
        log.warning("gtoprice %s printed something that is not JSON", command)
        return None


@contextlib.contextmanager
def one_at_a_time(wait=None):
    """``True`` once this process holds the only solving slot, ``False`` if not.

    A lock on an open file rather than a file's existence, so a worker killed
    mid-solve lets go of it by dying.
    """
    until = time.monotonic() + (LOCK_SECONDS if wait is None else wait)
    try:
        fh = open(LOCK, "a")
    except OSError:
        yield False
        return
    try:
        while True:
            try:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= until:
                    yield False
                    return
                time.sleep(0.05)
        yield True
    finally:
        fh.close()
