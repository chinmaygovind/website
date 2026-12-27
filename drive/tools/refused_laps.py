"""Laps `/api/run` refused: list them, judge them again, put one back.

    cd drive && set -a && . ./.env && set +a       # on the box, or it opens the wrong database
    venv/bin/python tools/refused_laps.py                 # list, with what today's check says
    venv/bin/python tools/refused_laps.py --restore 12    # queue it as if it had just been driven
    venv/bin/python tools/refused_laps.py --restore 12 --force    # your word over the check's

A restored lap goes into `drive_run_checks`. With evidence it is re-driven like any
fast lap; the next page that reads a board puts it up, on the day it was driven.
"""

import argparse
import json
import os
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import runcheck     # noqa: E402


def judge(track, lap):
    """What the check says now: (ok, reason)."""
    if not track:
        return False, "no such track"
    return runcheck.validate(track, lap.time_ms, json.loads(lap.splits_json),
                             runcheck.unpack_ghost(lap.ghost))


def restore(models, track, lap, force=False):
    """-> what happened, in words. Commits."""
    if lap.restored_at:
        return "already restored"
    if lap.user_id is None:
        return "a guest's lap has no board to go on"
    ok, why = judge(track, lap)
    if not (track and (ok or force)):
        return "still refused: " + why
    models.db.session.add(models.DriveRunCheck(
        user_id=lap.user_id, track=lap.track, time_ms=lap.time_ms, splits_json=lap.splits_json,
        ghost=lap.ghost, evidence=lap.evidence, livery_json=lap.livery_json, queued_at=lap.at,
        status="pending" if lap.evidence and not force else "pass"))
    lap.restored_at = datetime.utcnow()
    models.db.session.commit()
    return "queued"


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--restore", type=int, metavar="ID")
    p.add_argument("--force", action="store_true")
    a = p.parse_args()
    import tracks
    import verify
    app, models = verify._bind()
    with app.app_context():
        verify.install_user_tracks(models, tracks)
        if a.restore:
            lap = models.db.session.get(models.DriveRefusedLap, a.restore)
            print(restore(models, tracks.get(lap.track), lap, a.force) if lap else "no such lap")
            return
        for lap in models.DriveRefusedLap.query.order_by(models.DriveRefusedLap.id):
            ok, why = judge(tracks.get(lap.track), lap)
            print("#%d %s %s %.3f by %s: %s | now: %s%s" % (
                lap.id, lap.at.strftime("%m-%d %H:%M"), lap.track, lap.time_ms / 1000,
                lap.user.username if lap.user else "a guest", lap.reason, "fine" if ok else why,
                " | restored" if lap.restored_at else ""))


if __name__ == "__main__":
    main()
