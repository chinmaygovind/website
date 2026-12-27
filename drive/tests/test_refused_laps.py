"""A lap `/api/run` refuses is kept whole, and can be put back."""

import importlib.util
import json
import os
import sys
from datetime import datetime, timedelta

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from conftest import boot_app, close_app                      # noqa: E402
from test_runcheck import splits_for, synth_run               # noqa: E402
import runcheck                                               # noqa: E402
import tracks as tracks_mod                                   # noqa: E402

_spec = importlib.util.spec_from_file_location(
    "refused_laps", os.path.join(os.path.dirname(__file__), "..", "tools", "refused_laps.py"))
tool = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tool)
TRACK = tracks_mod.get("sunrise")


@pytest.fixture()
def env():
    A, path = boot_app(verify="0")
    with A.app.app_context():
        A.db.session.add(A.User(username="ada", email="ada@example.com"))
        A.db.session.commit()
    yield A
    close_app(path, verify="0")


def _lap(bad=True):
    frames = synth_run(TRACK)
    ms = int(sum(runcheck.time_window(len(frames))) / 2)
    splits = splits_for(TRACK, ms, frames)
    return {"track": "sunrise", "time_ms": ms, "ghost": frames, "splits": splits[:-1] if bad else splits}


def _post(A, lap, uid=None):
    c = A.app.test_client()
    if uid:
        with c.session_transaction() as s:
            s["user_id"] = uid
    return c.post("/api/run", json=lap)


def test_a_refused_lap_is_kept_with_its_reason(env):
    assert _post(env, _lap(), 1).status_code == 400 and _post(env, _lap()).status_code == 400
    with env.app.app_context():
        rows = env.DriveRefusedLap.query.order_by(env.DriveRefusedLap.id).all()
        assert [(r.user_id, r.reason) for r in rows] == [(1, "missed a checkpoint"), (None, "missed a checkpoint")]
        assert len(env.runcheck.unpack_ghost(rows[0].ghost)) == len(_lap()["ghost"])


def test_a_good_lap_and_rubbish_are_not(env):
    assert _post(env, _lap(bad=False), 1).get_json()["ok"]
    for junk in ({"ghost": "x"}, {"time_ms": "soon"}, {"ghost": None}, {"splits": ["a"]}, {"splits": {"a": 1}}):
        assert _post(env, dict(_lap(), **junk), 1).status_code == 400
    with env.app.app_context():
        assert env.DriveRefusedLap.query.count() == 0


def test_there_is_a_ceiling_and_they_are_dropped_in_the_end(env, monkeypatch):
    _post(env, _lap(), 1)
    monkeypatch.setattr(env, "REFUSED_DAY_BYTES", 1)
    _post(env, _lap(), 1)
    with env.app.app_context():
        row = env.DriveRefusedLap.query.one()
        row.at = datetime.utcnow() - timedelta(days=env.REFUSED_DAYS + 1)
        env.db.session.commit()
        env._drop_unfinished()
        assert env.DriveRefusedLap.query.count() == 0


def test_one_the_check_was_wrong_about_goes_back_on_the_board(env):
    _post(env, _lap(), 1)
    with env.app.app_context():
        import models
        lap = env.DriveRefusedLap.query.one()
        assert tool.restore(models, TRACK, lap).startswith("still refused")
        lap.splits_json = json.dumps(_lap(bad=False)["splits"])       # as if the check had been put right
        assert tool.restore(models, TRACK, lap) == "queued"
        assert tool.restore(models, TRACK, lap) == "already restored"
        env._settle_checks(1)
        assert env.DriveTime.query.one().time_ms == lap.time_ms


def test_a_guest_s_lap_cannot_be_put_on_a_board(env):
    _post(env, _lap())
    with env.app.app_context():
        import models
        assert "guest" in tool.restore(models, TRACK, env.DriveRefusedLap.query.one(), force=True)
