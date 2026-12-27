"""The room's race machine: qualifying, the grid, ending a race, and rating it.

These are the parts that used to strand a room. A race only ever ended because
somebody finished one - the grace clock was armed by the first finisher and
nothing else - so a race nobody finished never ended at all, which left the
room in `racing` with the host unable to start another or change track. Every
test below is one of the ways that happened, plus the two rules that decide
who starts where and whose number moves.

The live room state is plain dicts, so it is built here directly rather than
driven through a socket: what is under test is the bookkeeping, not the wire.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from conftest import boot_app, close_app        # noqa: E402


@pytest.fixture()
def env():
    A, path = boot_app()
    yield A
    A._rooms.clear()
    close_app(path)


def _room(A, code="TEST", phase="racing"):
    """A live room with the pump left alone."""
    r = A._room(code)
    r["phase"] = phase
    return r


def _add_car(A, r, pid, name=None, ms=None, dnf=False, gone=False,
             qual=None, fresh=True, on_grid=True):
    c = A._car(r, pid)
    c["name"] = name or pid
    c["color"] = "#fff"
    c["ts"] = A._now_ms() if fresh else 0
    c["ms"], c["dnf"], c["gone"] = ms, dnf, gone
    if ms is not None:
        r["finish"].append({"pid": pid, "name": c["name"], "ms": ms,
                            "color": c["color"]})
        r["finish"].sort(key=lambda e: e["ms"])
    if qual is not None:
        r["qual"][pid] = qual
    if on_grid:
        r["grid"][pid] = len(r["grid"])
    return c


# ---------------------------------------------------------------------------
# The grid
# ---------------------------------------------------------------------------

def test_the_grid_is_qualifying_order(env):
    A = env
    r = _room(A, phase="qualifying")
    r["grid"] = {}
    _add_car(A, r, "slow", qual=50000, on_grid=False)
    _add_car(A, r, "fast", qual=42000, on_grid=False)
    _add_car(A, r, "mid", qual=45000, on_grid=False)
    grid = A._start_grid(r)
    assert [p for p, _ in sorted(grid.items(), key=lambda kv: kv[1])] == \
        ["fast", "mid", "slow"]


def test_a_driver_with_no_lap_starts_at_the_back(env):
    """A lap is the price of a good slot, however fast you might have been."""
    A = env
    r = _room(A, phase="qualifying")
    r["grid"] = {}
    _add_car(A, r, "nolap", on_grid=False)
    _add_car(A, r, "slow", qual=90000, on_grid=False)
    grid = A._start_grid(r)
    assert grid["slow"] == 0 and grid["nolap"] == 1


def test_the_grid_is_never_ordered_by_name(env):
    """The old order was alphabetical, so the same person had pole every race.

    Arbitrary would have been survivable; arbitrary *and stable* was not.
    """
    A = env
    poles = set()
    for _ in range(40):
        r = _room(A, "N" + str(len(poles)), phase="qualifying")
        r["cars"], r["grid"], r["qual"] = {}, {}, {}
        for pid in ("aaa", "bbb", "ccc", "ddd"):
            _add_car(A, r, pid, on_grid=False)
        grid = A._start_grid(r)
        poles.add(next(p for p, i in grid.items() if i == 0))
    assert len(poles) > 1, "an unqualified field must not always line up the same way"


def test_the_grid_knows_which_side_the_inside_line_is(env):
    """Pole always starts on the inside of the first corner, so the client has
    to be told which side that is - and it comes with the track, because it is a
    fact about the track rather than about the race.

    It used to alternate instead, on the grounds that nobody knew which side was
    the good one. Half the time that put the car which had just qualified
    fastest on the outside of turn one.
    """
    A = env
    with A.app.app_context():
        for slug in ("sunrise", "spiral"):
            assert A._track_payload(slug)["pole_side"] in (-1, 1)


def test_without_qualifying_the_grid_reverses_the_last_result(env):
    """No session to earn a slot in, so the room's own last answer is used:
    whoever was beaten starts ahead of whoever beat them."""
    A = env
    r = _room(A, phase="free")
    for pid in ("won", "second", "last"):
        _add_car(A, r, pid, on_grid=False)
    r["last_order"] = ["won", "second", "last"]
    grid = A._reverse_grid(r)
    assert [p for p, _ in sorted(grid.items(), key=lambda kv: kv[1])] == \
        ["last", "second", "won"]


def test_somebody_who_was_not_in_the_last_race_lines_up_behind_it(env):
    """A grid slot is something the room has watched you earn or lose. Turning
    up is neither, so a newcomer starts behind the field."""
    A = env
    r = _room(A, phase="free")
    for pid in ("won", "lost", "newcomer"):
        _add_car(A, r, pid, on_grid=False)
    r["last_order"] = ["won", "lost"]
    grid = A._reverse_grid(r)
    assert grid["lost"] == 0 and grid["won"] == 1 and grid["newcomer"] == 2


def test_the_first_race_of_a_room_is_not_lined_up_the_same_way_twice(env):
    """With no last result there is nothing to reverse, and the one thing the
    order must not be is stable - that is the bug the name sort was."""
    A = env
    poles = set()
    for n in range(40):
        r = _room(A, "R" + str(n), phase="free")
        r["cars"], r["grid"], r["last_order"] = {}, {}, []
        for pid in ("aaa", "bbb", "ccc", "ddd"):
            _add_car(A, r, pid, on_grid=False)
        grid = A._reverse_grid(r)
        poles.add(next(p for p, i in grid.items() if i == 0))
    assert len(poles) > 1


def test_a_room_races_unless_the_host_asks_for_qualifying(env):
    """So a new room's first grid is the shuffle `_reverse_grid` falls back to,
    not the order a session it never ran would have produced."""
    A = env
    assert A._room("NEW")["settings"]["qualifying"] is False


def test_the_settings_and_the_last_result_survive_a_race(env):
    """`_reset_race` clears the race. These two are not the race: one is the
    host's setting and the other is the next grid."""
    A = env
    r = _room(A)
    r["settings"]["qualifying"] = False
    r["last_order"] = ["a", "b"]
    A._reset_race(r)
    assert r["phase"] == "free"
    assert r["settings"]["qualifying"] is False and r["last_order"] == ["a", "b"]


def test_the_qualifying_countdown_is_a_phase_a_race_can_be_called_off_in(env):
    """It is one of the live phases, so the track cannot be changed underneath
    it and the host calling it off has something to call off."""
    A = env
    assert "qual_countdown" in A.LIVE_PHASES
    r = _room(A, phase="qual_countdown")
    _add_car(A, r, "a", on_grid=False)
    A._abort_race("TEST", "testing")
    assert r["phase"] == "free"


# ---------------------------------------------------------------------------
# The room's settings
# ---------------------------------------------------------------------------

def test_qualifying_is_off_unless_the_host_turns_it_on(env):
    """A new room races. Ninety seconds of session plus five of lights is
    longer than some of the races it sets the grid for."""
    A = env
    assert A._room("SET1")["settings"]["qualifying"] is False


def test_a_room_owns_its_settings(env):
    """A copy of the defaults, not the defaults - one host must not set every
    other room's rules along with their own."""
    A = env
    A._room("SET2")["settings"]["qualifying"] = True
    assert A._room("SET3")["settings"]["qualifying"] is False
    assert A.ROOM_DEFAULTS["qualifying"] is False


def test_opening_a_race_lights_the_session(env):
    """Both answers end in five seconds of lights. With qualifying on, what
    they are counting down to is the session; the clock on it is not started
    until they have run out, so the ninety seconds are ninety seconds of
    driving rather than eighty-five."""
    A = env
    r = _room(A, phase="free")
    r["settings"]["qualifying"] = True
    assert A._open_race(r) is True
    assert r["phase"] == "qual_countdown"
    assert r["qual_end"] is None and r["t0"] is not None


def test_opening_a_race_without_qualifying_goes_straight_to_the_grid(env):
    """With it off - which is how a room starts - the room never enters the
    session at all: the same five seconds of lights, counting down to the race
    itself."""
    A = env
    r = _room(A, phase="free")
    assert r["settings"]["qualifying"] is False
    assert A._open_race(r) is False
    assert r["phase"] == "countdown"
    assert r["qual"] == {} and r["qual_end"] is None


# ---------------------------------------------------------------------------
# Ending a race
# ---------------------------------------------------------------------------

def test_a_race_nobody_finished_still_ends(env):
    """The case that stranded rooms: no finisher, so nothing armed the clock."""
    A = env
    r = _room(A)
    _add_car(A, r, "a", dnf=True)
    _add_car(A, r, "b", dnf=True)
    assert A._pending(r) == []
    A._close_race("TEST", "all in", r["race_seq"])
    assert r["phase"] == "results"


def test_the_results_sheet_comes_down_by_itself(env, monkeypatch):
    """`_close_race` leaves the room on the results sheet and *schedules* the drop
    back to practice; `_clear_results` is that drop.

    The two used to be one function with an inline `eventlet.sleep(12)` between
    them, which meant this half could only be reached by waiting twelve real
    seconds - so it was never tested, and the two tests that called `_close_race`
    paid the twelve seconds each. That was 24s of a 56s suite.
    """
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    r = _room(A)
    _add_car(A, r, "a", ms=41000)
    A._close_race("TEST", "all in", r["race_seq"])
    assert r["phase"] == "results"
    A._clear_results("TEST", r["race_seq"])
    assert r["phase"] == "free"


def test_a_stale_results_timer_leaves_the_next_race_alone(env, monkeypatch):
    """The guard that matters here: Rematch can start a new race inside
    RESULTS_HOLD_S, so the timer armed for the *previous* one must not tidy up the
    one now running. Same rule every deferred close in this file carries."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    r = _room(A)
    _add_car(A, r, "a", ms=41000)
    stale = r["race_seq"]
    A._close_race("TEST", "all in", stale)
    r["phase"] = "racing"                 # Rematch, inside the hold
    r["race_seq"] = stale + 1
    A._clear_results("TEST", stale)
    assert r["phase"] == "racing"         # untouched
    assert r["race_seq"] == stale + 1


def test_the_last_car_leaving_ends_the_race(env):
    A = env
    r = _room(A)
    _add_car(A, r, "a", ms=41000)
    left = _add_car(A, r, "b")
    left["gone"] = True                     # closed the tab mid-race
    assert A._pending(r) == []


def test_somebody_who_walks_in_mid_race_cannot_hold_it_open(env):
    """The grid is the field. A latecomer is driving, but not racing."""
    A = env
    r = _room(A)
    _add_car(A, r, "racer", ms=41000)
    _add_car(A, r, "tourist", on_grid=False)
    assert A._pending(r) == []


def test_a_car_still_out_there_holds_the_race_open(env):
    A = env
    r = _room(A)
    _add_car(A, r, "home", ms=41000)
    _add_car(A, r, "out")
    assert A._pending(r) == ["out"]


def test_leaving_mid_race_is_a_dnf_not_an_escape(env, monkeypatch):
    """Quitting the tab used to delete the car, and with it the loss.

    So the cheapest way to protect a rating was to close the browser, which is
    the one thing a rating system must never make the smart move.
    """
    A = env
    sent = []
    monkeypatch.setattr(A.socketio, "emit",
                        lambda ev, *a, **k: sent.append((ev, a[0] if a else None)))
    r = _room(A)
    _add_car(A, r, "winner", ms=41000)
    _add_car(A, r, "quitter", gone=True)
    A._close_race("TEST", "all in", r["race_seq"])
    result = next(d for ev, d in sent if ev == "race_result")
    assert [e["pid"] for e in result["standings"]] == ["winner", "quitter"]
    assert result["standings"][1]["ms"] is None


def test_a_stale_timer_cannot_close_the_next_race(env):
    """Every close is stamped with the race it was armed for."""
    A = env
    r = _room(A)
    stale = r["race_seq"]
    r["race_seq"] += 1                      # a new race has since started
    A._close_race("TEST", "timeout", stale)
    assert r["phase"] == "racing"


def test_the_hard_limit_is_bounded_at_both_ends(env):
    A = env
    assert A._hard_race_ms("") >= A.HARD_RACE_MIN_MS
    for slug in ("sunrise", "twist"):
        ms = A._hard_race_ms(slug)
        assert A.HARD_RACE_MIN_MS <= ms <= A.HARD_RACE_MAX_MS


def test_aborting_hands_the_room_back_clean(env):
    A = env
    r = _room(A, phase="countdown")
    _add_car(A, r, "a", qual=42000)
    A._abort_race("TEST", "called off")
    assert r["phase"] == "free"
    assert r["qual"] == {} and r["grid"] == {} and r["finish"] == []
    assert r["t0"] is None and r["hard_end"] is None


def test_a_reset_forgets_the_cars_that_left_but_keeps_the_ones_here(env):
    A = env
    r = _room(A)
    _add_car(A, r, "here", ms=41000)
    _add_car(A, r, "gone", gone=True)
    A._reset_race(r)
    assert set(r["cars"]) == {"here"}
    assert r["cars"]["here"]["ms"] is None and r["cars"]["here"]["dnf"] is False


# ---------------------------------------------------------------------------
# The pose snapshot, which is the only thing a rival is drawn and heard from
# ---------------------------------------------------------------------------

def _pose(A, code, pid, sid="sid1", **fields):
    """Drive the real handler, which reads its player off the socket id."""
    A._sid_room[sid] = (code, pid)
    A.on_pose(sid, dict({"p": [1.0, 2.0, 3.0], "q": [0, 0, 0, 1], "v": [0, 0, -40],
                        "prog": 12.5, "cp": 2, "flags": 0}, **fields))


def test_a_pose_off_the_wire_reaches_the_car_without_a_flask_request(env, monkeypatch):
    """Thirty a second per car, and building a request for each one was 45% of
    the worker. Back on `@socketio.on` this still works, only half as many
    people can race - so the wrapper is what is refused here."""
    A = env
    r = _room(A)
    _add_car(A, r, "a")
    ws = A.socketio.test_client(A.app)
    sid = A.socketio.server.manager.sid_from_eio_sid(ws.eio_sid, "/")
    A._sid_room[sid] = ("TEST", "a")
    monkeypatch.setattr(A.socketio, "_handle_event", lambda *a, **k: pytest.fail("built a request"))
    ws.emit("pose", {"p": [1.0, 2.0, 3.0], "q": [0, 0, 0, 1], "v": [0, 0, -40],
                     "prog": 0.0, "cp": 0, "flags": 0})
    assert r["cars"]["a"]["p"] == [1.0, 2.0, 3.0]


def test_a_slow_connections_first_request_is_not_refused(env):
    """Everything a slow link has to say before its WebSocket is up arrives as
    one request, with the join in it. Over the limit the whole request goes."""
    from engineio import packet, payload
    sent = [packet.Packet(packet.MESSAGE, "2[%d]" % i) for i in range(100)]
    body = payload.Payload(packets=sent).encode()
    assert len(payload.Payload(encoded_payload=body).packets) == 100


def test_the_snapshot_carries_how_full_a_cars_tow_is(env):
    """A rival's slipstream is drawn and heard from this one number, with the
    flag byte saying whether it is the charge or the boost. Without it the only
    thing a rival's tow could be is on or off - and the half worth watching is
    the second and a half it spends filling behind you."""
    A = env
    r = _room(A)
    _add_car(A, r, "a")
    _pose(A, "TEST", "a", sl=0.4)
    row = A._snapshot(r)["cars"]["a"]
    assert row[12] == 0 and row[14] == pytest.approx(0.4)
    _pose(A, "TEST", "a", sl=0.75, flags=16)
    row = A._snapshot(r)["cars"]["a"]
    assert row[12] & 16 and row[14] == pytest.approx(0.75)


def test_the_trailing_fields_are_appended_not_inserted(env):
    """The age, the tow and the upstream leg all arrived after the format did,
    and the client guards on the array's length - so a page left open across a
    deploy loses the tow rather than reading a car's velocity as its position."""
    A = env
    r = _room(A)
    _add_car(A, r, "a")
    _pose(A, "TEST", "a")
    row = A._snapshot(r)["cars"]["a"]
    assert row[:3] == [1.0, 2.0, 3.0] and row[7:10] == [0, 0, -40.0]
    assert row[10] == 12.5 and row[11] == 2
    assert len(row) == 17 and row[16] == 0      # gates passed, for the order


def test_a_client_cannot_claim_a_tow_it_does_not_have(env):
    """It is fanned straight back out and it is the loudness of an effect on
    everybody else's screen, so it is clamped rather than trusted."""
    A = env
    r = _room(A)
    _add_car(A, r, "a")
    for sent, want in ((400, 1.0), (-3, 0.0), (None, 0.0)):
        _pose(A, "TEST", "a", sl=sent)
        assert A._snapshot(r)["cars"]["a"][14] == want


# ---------------------------------------------------------------------------
# Splits, which is how everyone gets a gap to the leader
# ---------------------------------------------------------------------------

def _split(A, code, pid, cp, ms, sid="sid1"):
    """Drive the real handler, which reads its player off the socket id."""
    A._sid_room[sid] = (code, pid)
    with A.app.test_request_context():
        from flask import request
        request.sid = sid
        A.on_split({"cp": cp, "ms": ms})


def test_a_checkpoint_time_is_recorded_once(env, monkeypatch):
    """A second time for the same checkpoint is a replayed message, not a
    faster lap, and taking it would let a client rewrite its own gap."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    r = _room(A)
    _add_car(A, r, "a")
    _split(A, "TEST", "a", 1, 12000)
    _split(A, "TEST", "a", 1, 9000)
    assert r["splits"]["a"] == {1: 12000}


def test_only_cars_in_the_race_report_splits(env, monkeypatch):
    """Somebody practising alongside a race is not in it, and their times
    must not become anybody's reference."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    r = _room(A)
    _add_car(A, r, "tourist", on_grid=False)
    _split(A, "TEST", "tourist", 1, 5000)
    assert r["splits"] == {}


def test_splits_are_dropped_with_the_race_they_belong_to(env):
    A = env
    r = _room(A)
    _add_car(A, r, "a")
    r["splits"]["a"] = {1: 12000}
    A._reset_race(r)
    assert r["splits"] == {}


# ---------------------------------------------------------------------------
# Rating it
# ---------------------------------------------------------------------------

def _game_with(A, players):
    """A DriveGame whose players are (name, logged_in) pairs. Returns pids."""
    with A.app.app_context():
        game = A.DriveGame(code="RATE", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        pids = {}
        for i, (name, logged_in) in enumerate(players):
            uid = None
            if logged_in:
                u = A.User(username=name, email=name + "@example.com")
                u.set_password("password123")
                A.db.session.add(u)
                A.db.session.commit()
                uid = u.id
            p = A.DrivePlayer(game_id=game.id, user_id=uid, session_key=name,
                              name=name, color="#fff", seat_order=i)
            A.db.session.add(p)
            A.db.session.commit()
            pids[name] = p.pid
        return game.id, pids


def _standings(pids, *rows):
    """rows are (name, ms) with ms None for a DNF, in finishing order."""
    return [{"pid": pids[n], "name": n, "ms": ms, "color": "#fff"}
            for n, ms in rows]


def test_a_guest_beating_you_costs_you_nothing(env):
    """Guests are in the race and on the screen, but not in the rating.

    Otherwise the number is one anybody can move with a second browser tab.
    """
    A = env
    gid, pids = _game_with(A, [("alice", True), ("bob", True), ("ghost", False)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        out = A._rate_race(game, _standings(
            pids, ("ghost", 40000), ("alice", 41000), ("bob", 42000)))
        assert out[pids["alice"]]["delta"] > 0, "alice beat every rated rival"
        assert out[pids["bob"]]["delta"] < 0
        assert pids["ghost"] not in out


def test_the_win_goes_to_the_best_account_not_the_best_car(env):
    """A guest winning used to mean nobody was recorded as having won."""
    A = env
    gid, pids = _game_with(A, [("alice", True), ("bob", True), ("ghost", False)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        A._rate_race(game, _standings(
            pids, ("ghost", 40000), ("alice", 41000), ("bob", 42000)))
        alice = A.User.query.filter_by(username="alice").first()
        assert alice.drive.wins == 1
        assert alice.drive.podiums == 1


def test_one_account_among_guests_is_not_rated(env):
    """There is nobody to rate them against, so nothing happens - including
    the race count, which would otherwise climb on races that never counted."""
    A = env
    gid, pids = _game_with(A, [("alice", True), ("g1", False), ("g2", False)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        out = A._rate_race(game, _standings(
            pids, ("g1", 40000), ("alice", 41000), ("g2", 42000)))
        assert out == {}
        alice = A.User.query.filter_by(username="alice").first()
        # Not even a stats row: nothing about her was touched, so the race
        # count cannot creep up on races that were never rated.
        assert alice.drive is None or (alice.drive.races or 0) == 0


def test_two_dnfs_draw_with_each_other(env):
    """Their order is the order they happened to give up in. Rating it is
    rating noise, and at equal ratings a draw has to move nobody."""
    A = env
    gid, pids = _game_with(A, [("alice", True), ("bob", True)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        out = A._rate_race(game, _standings(
            pids, ("alice", None), ("bob", None)))
        assert out[pids["alice"]]["delta"] == 0
        assert out[pids["bob"]]["delta"] == 0


def test_retiring_is_never_a_win(env):
    A = env
    gid, pids = _game_with(A, [("alice", True), ("bob", True)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        A._rate_race(game, _standings(pids, ("alice", None), ("bob", None)))
        alice = A.User.query.filter_by(username="alice").first()
        assert alice.drive.wins == 0
        assert alice.drive.races == 1, "it was still a race you took part in"


def test_finishing_beats_retiring(env):
    A = env
    gid, pids = _game_with(A, [("alice", True), ("bob", True)])
    with A.app.app_context():
        game = A.DriveGame.query.get(gid)
        out = A._rate_race(game, _standings(pids, ("alice", 41000), ("bob", None)))
        assert out[pids["alice"]]["delta"] > 0
        assert out[pids["bob"]]["delta"] < 0


# ---------------------------------------------------------------------------
# The room's championship
# ---------------------------------------------------------------------------
# Points are the other thing a result pays out, and they are the opposite of the
# rating in every way that matters: they never leave the room, so guests and
# bots score, nothing is gated on the anti-cheat, and the whole table is
# forgotten when the room is. What they need protecting from is the two ways a
# running total goes wrong - being reset by a race, and being paid out on the
# part of a result that is noise.

def _sheet(pids, *rows):
    """Standings the way `_close_race` builds them: finishers, then the DNFs."""
    return [{"pid": p, "name": p, "ms": ms, "color": "#fff"}
            for p, ms in zip(pids, rows)]


def test_the_winner_scores_the_size_of_the_field(env):
    """N down to 1, so a win in a full room is worth more than a win in a duel."""
    A = env
    r = _room(A)
    got = A._score_race(r, _sheet("abcd", 41000, 42000, 43000, 44000))
    assert [got[p]["got"] for p in "abcd"] == [4, 3, 2, 1]


def test_a_dnf_scores_nothing_and_costs_the_finishers_nothing(env):
    """Their order is the order they happened to give up in - the same noise
    `_rate_race` refuses to rank - so it pays nothing. The places behind the
    finishers simply go unawarded, and the winner is still worth the full field:
    retiring costs you your own points, not everybody else's."""
    A = env
    r = _room(A)
    got = A._score_race(r, _sheet("abc", 41000, None, None))
    assert got["a"]["got"] == 3, "the field was three cars, whatever they did"
    assert got["b"]["got"] == 0
    assert got["c"]["got"] == 0


def test_points_add_up_across_a_session(env):
    """A race is not the unit here, the room is - so the tally has to survive
    `_reset_race`, which is what puts the room back to practice between races."""
    A = env
    r = _room(A)
    A._score_race(r, _sheet("ab", 41000, 42000))
    A._reset_race(r)
    out = A._score_race(r, _sheet("ba", 40000, 43000))
    assert r["points"] == {"a": 2 + 1, "b": 1 + 2}
    assert out["b"] == {"got": 2, "total": 3}, "the sheet says both numbers"


def test_the_roster_carries_the_session_points(env):
    """The sidebar is drawn from the roster and nothing else, so the roster is
    where the tally has to be - including for somebody who walked in after the
    last race and has to see the room's table rather than an empty column."""
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="PTS", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        seats = [A.DrivePlayer(game_id=game.id, session_key="sk-" + n, name=n,
                               color="#fff", seat_order=i)
                 for i, n in enumerate(("alice", "bob"))]
        A.db.session.add_all(seats)
        A.db.session.commit()
        r = _room(A, "PTS", phase="free")
        A._score_race(r, _sheet([s.pid for s in seats], 41000, 42000))
        assert [p["points"] for p in A._roster(game)] == [2, 1]


def test_a_room_with_no_live_state_reports_no_points(env):
    """A room whose state has been swept has forgotten the session, so every
    tally is zero - which is what makes the sidebar hide the column entirely
    rather than draw an empty one."""
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="COLD", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        A.db.session.add(A.DrivePlayer(game_id=game.id, session_key="sk-a",
                                       name="alice", color="#fff", seat_order=0))
        A.db.session.commit()
        assert "COLD" not in A._rooms
        assert [p["points"] for p in A._roster(game)] == [0]


def test_the_result_sheet_is_told_what_the_race_paid(env, monkeypatch):
    """Both numbers on the wire, because the sheet covers the drawer: after a
    race the interesting question is who is winning the evening, and the answer
    would otherwise be behind the thing telling you the result."""
    A = env
    sent = []
    monkeypatch.setattr(A.socketio, "emit",
                        lambda ev, *a, **k: sent.append((ev, a[0] if a else None)))
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    monkeypatch.setattr(A.eventlet, "spawn_after", lambda *a, **k: None)
    r = _room(A)
    _add_car(A, r, "a", ms=41000)
    _add_car(A, r, "b", ms=42000)
    A._close_race("TEST", "all in", r["race_seq"])
    result = dict(sent)["race_result"]
    assert result["points"]["a"] == {"got": 2, "total": 2}
    assert result["points"]["b"] == {"got": 1, "total": 1}


# ---------------------------------------------------------------------------
# The replay
# ---------------------------------------------------------------------------
# Recorded off the poses the server already has, on the ghost's clock, so that
# frame `n` of every car in a race is the same instant. The rows therefore have
# to stay the same length whatever the cars do - a car that finishes, drops out
# or simply goes quiet must not leave a hole, because a hole slides everything
# after it and slews that car's replay against everybody else's.

def _recording(A, code="REC", cars=("a", "b")):
    r = _room(A, code, phase="racing")
    for pid in cars:
        _add_car(A, r, pid)
    r["rec"] = {"t0": A._now_ms() - 1000, "track": "sunrise", "n": 0,
                "cars": {pid: [] for pid in cars}}
    return r


def test_a_race_is_recorded_on_the_ghosts_clock(env):
    A = env
    r = _recording(A)
    A._record_race(r)
    # A second of race at the ghost rate, and every car has all of it.
    lens = {pid: len(f) for pid, f in r["rec"]["cars"].items()}
    assert set(lens.values()) == {A.REPLAY_HZ + 1}


def test_a_car_that_stops_reporting_still_fills_its_row(env):
    """It has finished, or left, or its connection went. Either way the replay
    has to stay rectangular or every car after it plays back out of step."""
    A = env
    r = _recording(A)
    A._record_race(r)
    del r["cars"]["b"]
    r["rec"]["t0"] -= 1000
    A._record_race(r)
    a, b = (r["rec"]["cars"][k] for k in ("a", "b"))
    assert len(a) == len(b)
    assert b[-1] == b[len(b) - A.REPLAY_HZ - 1], "a gone car should hold its last pose"


def test_nothing_is_recorded_outside_a_race(env):
    A = env
    r = _recording(A)
    r["phase"] = "results"
    A._record_race(r)
    assert all(not f for f in r["rec"]["cars"].values())


def test_a_finished_race_is_stored_as_one_replay_per_car(env):
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="REC", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        r = _recording(A)
        A._record_race(r)
        standings = [{"pid": "b", "name": "b", "ms": 41000, "color": "#fff"},
                     {"pid": "a", "name": "a", "ms": None, "color": "#fff"}]
        rid = A._store_replay(r, game, standings, "all in")
        race = A.DriveRace.query.get(rid)
        assert race.track == "sunrise" and race.hz == A.REPLAY_HZ
        cars = race.cars
        assert [c["pid"] for c in cars] == ["b", "a"], "opens on the winner"
        for c in cars:
            frames = A.runcheck.unpack_ghost(c["ghost"])
            assert len(frames) == A.REPLAY_HZ + 1 and len(frames[0]) == 8


def test_each_frame_is_the_car_at_that_frame_s_instant(env, monkeypatch):
    """Taking whatever pose had landed last made a car stop and jump; each
    frame is carried along the velocity to its own moment instead."""
    A = env
    r = _recording(A, cars=("a",))
    c = r["cars"]["a"]
    now = 1_700_000_000_000
    monkeypatch.setattr(A, "_now_ms", lambda: now)
    r["rec"]["t0"] = now - 1000                    # so the last frame is `now`
    c["p"], c["v"], c["ts"], c["up"] = [0.0, 0.0, 0.0], [30.0, 0.0, 0.0], now - 100, 0.0
    A._record_race(r)
    assert abs(r["rec"]["cars"]["a"][-1][0] - 3.0) < 0.01, "not carried to its instant"


def test_the_items_ride_into_the_stored_replay(env):
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="REC", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        r = _recording(A)
        r["shots"] = [{"id": 7, "item": "banana", "p": [1.0, 2.0, 3.0], "owner": "a"}]
        A._record_race(r)
        A._rec_event(r, "hit", "green", "b")
        rid = A._store_replay(r, game, [], "all in")
        items = A.app.test_client().get("/api/race/%d" % rid).get_json()["items"]
        assert items["shots"][0] == [[7, "banana", 1.0, 2.0, 3.0]]
        assert items["events"][0][1:] == ["hit", "green", "b"]


def test_a_race_with_nothing_recorded_stores_no_replay(env):
    """Everybody vanished before the first frame. An empty replay offered from
    the results sheet is worse than no replay at all."""
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="REC", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        r = _recording(A)
        assert A._store_replay(r, game, [], "all in") is None
        assert A.DriveRace.query.count() == 0


# ---------------------------------------------------------------------------
# The whole way in: free -> qualifying -> the grid
# ---------------------------------------------------------------------------
# The phase machine grew a fourth live phase (the five seconds before
# qualifying) and a way to skip two of them, so the transitions are driven here
# through the real handlers rather than by setting `phase` by hand. Timers are
# fired immediately: what is under test is the order things happen in, not
# eventlet.

@pytest.fixture()
def live(env, monkeypatch):
    """A room with a host, a guest, and every emit and timer captured."""
    A = env
    sent = []
    monkeypatch.setattr(A.socketio, "emit",
                        lambda ev, *a, **k: sent.append((ev, a[0] if a else None)))
    monkeypatch.setattr(A, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    fired = []
    monkeypatch.setattr(A.eventlet, "spawn_after",
                        lambda delay, fn, *a: fired.append((fn, a)))
    with A.app.app_context():
        game = A.DriveGame(code="LIVE", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        host = A.DrivePlayer(game_id=game.id, session_key="sk-host", name="host",
                             color="#fff", seat_order=0, is_host=True)
        other = A.DrivePlayer(game_id=game.id, session_key="sk-other", name="other",
                              color="#0f0", seat_order=1)
        A.db.session.add_all([host, other])
        A.db.session.commit()
        r = A._room("LIVE")
        for p in (host, other):
            c = A._car(r, p.pid)
            c["name"], c["color"], c["ts"] = p.name, p.color, A._now_ms()
        yield A, r, {"host": host.pid, "other": other.pid}, sent, fired


def _as_host(A, fn, *args):
    """Run a host-only handler as the host of the LIVE room."""
    with A.app.test_request_context():
        from flask import session
        session["session_key"] = "sk-host"
        fn(*args)


def _qual_on(r):
    """A room defaults to racing, so a test about the session has to ask for it.

    Set straight into the state rather than through `on_set_setting`: its fan-out
    lands in `sent`, which is the list several of these tests read the room's
    events off.
    """
    r["settings"]["qualifying"] = True


def _run(fired):
    """Fire every timer armed so far, in order, and clear the queue."""
    todo, fired[:] = list(fired), []
    for fn, args in todo:
        fn(*args)


def test_starting_runs_the_lights_before_qualifying_not_after(live):
    """The session used to simply begin, so the first anyone knew of it was a
    toast saying they were already in it and a lap that no longer counted."""
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    assert r["phase"] == "qual_countdown"
    assert [e for e, _ in sent] == ["qual_countdown"]
    _run(fired)
    assert r["phase"] == "qualifying"
    assert "qual_start" in [e for e, _ in sent]


def test_with_qualifying_off_the_lights_are_the_races_own(live):
    """Nobody wants ninety seconds of driving alone before every race, which is
    why it is off unless asked for - and then Start race means start the race."""
    A, r, pids, sent, fired = live
    assert r["settings"]["qualifying"] is False
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    assert r["phase"] == "countdown"
    assert "race_start" in [e for e, _ in sent]
    assert set(r["grid"]) == set(pids.values())
    _run(fired)
    assert r["phase"] == "racing"


def test_the_qualifying_switch_is_the_hosts_and_only_between_races(live):
    A, r, pids, sent, fired = live
    with A.app.test_request_context():
        from flask import session
        session["session_key"] = "sk-other"
        A.on_set_setting({"code": "LIVE", "key": "qualifying", "value": True})
    assert r["settings"]["qualifying"] is False, "anybody could turn it on"
    _as_host(A, A.on_set_setting,
             {"code": "LIVE", "key": "qualifying", "value": True})
    assert r["settings"]["qualifying"] is True, "the host could not turn it on"
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _as_host(A, A.on_set_setting,
             {"code": "LIVE", "key": "qualifying", "value": False})
    assert r["settings"]["qualifying"] is True, "changed under a live session"


# ---------------------------------------------------------------------------
# Laps
# ---------------------------------------------------------------------------
# A room on a closed circuit races several laps of it. The setting is one
# number in the room state like the two switches beside it, but unlike them it
# means nothing on twenty-one of the twenty-six tracks - so `_race_laps` is the
# one place the setting becomes an answer, and everything that has to agree
# about how long the race is (the finish check, the backstop, the bots) asks it.


def test_the_lap_count_is_the_setting_on_a_circuit_and_one_anywhere_else(env):
    A = env
    r = A._room("LAPS")
    circuit = A.tracks_mod.get("silverstone")
    sprint = A.tracks_mod.get("sunrise")
    assert circuit["closed"] and not sprint.get("closed")
    assert A._race_laps(r, circuit) == A.ROOM_DEFAULTS["laps"] == 3
    # The host may well have left it at three on the circuit they came from.
    assert A._race_laps(r, sprint) == 1
    r["settings"]["laps"] = 7
    assert A._race_laps(r, circuit) == 7
    # Whatever is in there, the answer is one the - and + could have produced.
    for bad, want in ((0, 1), (-4, 1), (999, A.LAPS_MAX), ("x", 1), (None, 1)):
        r["settings"]["laps"] = bad
        assert A._race_laps(r, circuit) == want, bad


def test_the_lap_count_is_the_hosts_and_only_between_races(live):
    """The same rule the two switches follow, through the same handler - which
    has to take a number where they take a bool."""
    A, r, pids, sent, fired = live
    with A.app.test_request_context():
        from flask import session
        session["session_key"] = "sk-other"
        A.on_set_setting({"code": "LIVE", "key": "laps", "value": 5})
    assert r["settings"]["laps"] == 3, "anybody could change it"
    _as_host(A, A.on_set_setting, {"code": "LIVE", "key": "laps", "value": 5})
    assert r["settings"]["laps"] == 5
    # Clamped rather than refused: nothing the buttons can send is out of range.
    _as_host(A, A.on_set_setting, {"code": "LIVE", "key": "laps", "value": 400})
    assert r["settings"]["laps"] == A.LAPS_MAX
    _as_host(A, A.on_set_setting, {"code": "LIVE", "key": "laps", "value": 0})
    assert r["settings"]["laps"] == 1
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _as_host(A, A.on_set_setting, {"code": "LIVE", "key": "laps", "value": 6})
    assert r["settings"]["laps"] == 1, "changed under a live session"


def test_a_lap_two_checkpoint_is_recorded(env, monkeypatch):
    """`cp` counts over the race, so lap two's gates are past one lap's count.
    Dropping them is what sent a reload on lap two back to lap one."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    r = _room(A)
    r["settings"]["laps"] = 3
    ring = A.tracks_mod.get("silverstone")
    monkeypatch.setattr(A, "_hot_track", lambda room: ring)
    _add_car(A, r, "a")
    r["t0"] = A._now_ms() - 60000
    stride = ring["checkpoints"] + 1
    A._watch(r, "a").lap = 1
    _split(A, "TEST", "a", stride + 2, 40000)
    assert A._lap_progress(r, "a") == {"lap": 1, "cp": 2}
    _split(A, "TEST", "a", 3 * stride + 2, 41000)     # two laps further on
    assert 3 * stride + 2 not in r["splits"]["a"]


def test_the_order_goes_by_checkpoints_before_distance(env):
    """Through more gates is ahead, whatever the distance says."""
    A = env
    r = _room(A)
    _add_car(A, r, "behind")
    _add_car(A, r, "ahead")
    r["cars"]["behind"]["prog"] = 900.0
    r["cars"]["ahead"]["prog"] = 850.0
    r["splits"] = {"behind": {1: 1, 2: 2, 3: 3, 4: 4}, "ahead": {k: k for k in range(1, 6)}}
    assert A._race_state(r)["order"][:2] == ["ahead", "behind"]
    assert A._race_place(r, "ahead") == 0.0


def test_a_reload_comes_back_on_the_lap_it_left(env, monkeypatch):
    """`_lap_progress` is rebuilt from the splits the room already keeps.

    Nothing is stored for it, so what has to hold is the arithmetic: the index
    a gate is reported by (`Run.cpIndex`, stride `checkpoints + 1`) divides back
    into the lap and the checkpoint it came from. The spare slot per lap is the
    whole reason the stride is not the checkpoint count - without it the line
    crossing that opens lap two and the last checkpoint of lap one are the same
    number, and this cannot tell a car that has just come round from one sitting
    on the gate before the line.
    """
    A = env
    r = _room(A, code="RLD", phase="racing")
    ring = A.tracks_mod.get("silverstone")
    monkeypatch.setattr(A, "_hot_track", lambda room: ring)
    n = ring["checkpoints"]
    stride = n + 1
    assert A._lap_progress(r, "p1") is None, "a car that has taken no gate"
    cases = [
        (1, 0, 1),                      # first checkpoint of the first lap
        (n, 0, n),                      # its last one: the line is next
        (stride, 1, 0),                 # over the line, lap two, nothing taken
        (stride + 1, 1, 1),
        (2 * stride + n, 2, n),         # last gate of the third lap
    ]
    for idx, lap, cp in cases:
        r["splits"]["p1"] = {k: 1000 * k for k in range(1, idx + 1)}
        assert A._lap_progress(r, "p1") == {"lap": lap, "cp": cp}, idx
    # And it is the furthest gate, not the count of them: a car that went back
    # for one it skipped has not lost the lap it is on.
    r["splits"]["p1"] = {1: 1000, 2 * stride + 2: 9000}
    assert A._lap_progress(r, "p1") == {"lap": 2, "cp": 2}


def test_a_multi_lap_race_gets_a_multi_lap_time_limit(env):
    """`_hard_race_ms` is the backstop that rescues a stranded room, and on a
    three-lap race it would otherwise fall a third of the way in."""
    A = env
    one = A._hard_race_ms("silverstone", 1)
    assert A._hard_race_ms("silverstone", 3) == min(A.HARD_RACE_MAX_MS, one * 3)


def test_a_finish_claim_is_measured_over_the_whole_race(env, monkeypatch):
    """The floor under a finish is the road that had to be covered, so three
    laps of it is three times as much - otherwise one lap of a three-lap race
    is a quick enough time to claim the win with."""
    A = env
    r = _room(A, code="FIN", phase="racing")
    r["t0"] = A._now_ms() - 600000
    c = _add_car(A, r, "p1")
    ring = A.tracks_mod.get("silverstone")
    monkeypatch.setattr(A, "_room_track", lambda code: ring)
    monkeypatch.setattr(A, "_hot_track", lambda room: ring)

    class W:
        prog = 10 ** 9          # the server saw it go round, and round again

    one_lap_ms = int(A.laptime.line_length(ring)
                     / (A.tuning.MAX_SPEED * 1.7) * 1000.0) + 50
    r["settings"]["laps"] = 1
    assert A._finish_is_possible(r, c, one_lap_ms, W())
    r["settings"]["laps"] = 3
    assert not A._finish_is_possible(r, c, one_lap_ms, W())
    assert A._finish_is_possible(r, c, one_lap_ms * 3, W())


def test_a_qualifying_lap_puts_its_replay_on_pole(live):
    """The lap that is provisionally on pole is the one ghost worth having in a
    session that exists to set it, so it comes up with the time."""
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _run(fired)
    frames = [[0, 0, 0, 0, 0, 0, 1, 0]] * 40
    A._sid_room["s1"] = ("LIVE", pids["other"])
    with A.app.test_request_context():
        from flask import request
        request.sid = "s1"
        A.on_qual_time({"ms": 44000, "ghost": frames})
    assert r["pole"]["pid"] == pids["other"] and r["pole"]["ms"] == 44000
    # Only who is on pole is broadcast; the lap is fetched by whoever wants it.
    pole = [d for e, d in sent if e == "qual_pole"][-1]
    assert "ghost" not in pole and pole["name"] == "other"


def test_a_slower_lap_does_not_take_pole(live):
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _run(fired)
    frames = [[0, 0, 0, 0, 0, 0, 1, 0]] * 40

    def lap(sid, pid, ms):
        A._sid_room[sid] = ("LIVE", pid)
        with A.app.test_request_context():
            from flask import request
            request.sid = sid
            A.on_qual_time({"ms": ms, "ghost": frames})

    lap("s1", pids["other"], 42000)
    lap("s2", pids["host"], 47000)
    assert r["pole"]["pid"] == pids["other"]
    lap("s2", pids["host"], 41000)
    assert r["pole"]["pid"] == pids["host"]


def test_the_session_ends_on_the_grid_it_set(live):
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _run(fired)                       # the lights -> qualifying
    r["qual"] = {pids["other"]: 42000, pids["host"]: 44000}
    _run(fired)                       # the session clock -> the grid
    assert r["phase"] == "countdown"
    assert r["grid"][pids["other"]] == 0
    _run(fired)                       # the countdown -> green
    assert r["phase"] == "racing" and r["rec"] is not None


def test_the_host_can_skip_the_rest_of_the_session(live):
    """Ninety seconds is the right length for a session nobody wants cut short
    and the wrong length for two people who are ready."""
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _run(fired)
    r["qual"] = {pids["host"]: 43000}
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    assert r["phase"] == "countdown"


def test_somebody_leaving_between_the_flag_and_the_grid_is_not_lined_up(live):
    """The grid is worked out at the end of qualifying and used a moment later,
    under a second hold of the room lock. During qualifying a leaver's car is
    dropped outright - there is no race for them to be a DNF in - so the list
    can name somebody who is no longer there, and the slots have to close up
    rather than start the race with a hole in the field."""
    A, r, pids, sent, fired = live
    _qual_on(r)
    _as_host(A, A.on_start_race, {"code": "LIVE"})
    _run(fired)
    r["qual"] = {pids["other"]: 42000, pids["host"]: 44000}
    grid = A._start_grid(r)
    r["cars"].pop(pids["other"])          # they close the tab on their in-lap
    A._light_grid("LIVE", r["race_seq"], "sunrise", grid)
    assert r["grid"] == {pids["host"]: 0}
    assert r["phase"] == "countdown"


# ---------------------------------------------------------------------------
# Leaving
# ---------------------------------------------------------------------------

def test_leaving_takes_your_name_with_you(env, monkeypatch):
    """Every button that leaves a room emits `leave` with no payload at all, so
    the handler has to be callable with no arguments - it was not, and it threw
    before deleting anything. You left the room and your name stayed in it.

    The same default is on every handler here now, so a client that emits
    without a payload is a non-event rather than a line in the log.
    """
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    with A.app.app_context():
        game = A.DriveGame(code="BYE", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        stay = A.DrivePlayer(game_id=game.id, session_key="sk-stay", name="stay",
                             color="#fff", seat_order=0, is_host=True)
        go = A.DrivePlayer(game_id=game.id, session_key="sk-go", name="go",
                           color="#0f0", seat_order=1)
        A.db.session.add_all([stay, go])
        A.db.session.commit()
        gid, gone_pid = game.id, go.pid
        r = _room(A, "BYE", phase="free")
        _add_car(A, r, gone_pid, on_grid=False)
        A._sid_room["sid-go"] = ("BYE", gone_pid)
        with A.app.test_request_context():
            from flask import request, session
            request.sid = "sid-go"
            session["session_key"] = "sk-go"
            A.on_leave()                      # exactly how the client calls it
        left = [p.name for p in A.DriveGame.query.get(gid).players]
        assert left == ["stay"]
        assert gone_pid not in r["cars"]
        # The counterpart to the rule below: only the *host* leaving ends a
        # room. Anybody else leaving is one fewer car.
        assert A.DriveGame.query.filter_by(code="BYE").first() is not None


def _host_and_guest(A, code="OWNED"):
    """A room with a host and somebody else in it. Returns `(game_id, room)`."""
    game = A.DriveGame(code=code, track="sunrise")
    A.db.session.add(game)
    A.db.session.commit()
    host = A.DrivePlayer(game_id=game.id, session_key="sk-host", name="host",
                         color="#fff", seat_order=0, is_host=True)
    other = A.DrivePlayer(game_id=game.id, session_key="sk-other", name="other",
                          color="#0f0", seat_order=1)
    A.db.session.add_all([host, other])
    A.db.session.commit()
    r = _room(A, code, phase="free")
    _add_car(A, r, host.pid, on_grid=False)
    _add_car(A, r, other.pid, on_grid=False)
    A._sid_room["sid-host"] = (code, host.pid)
    return game.id, r


def test_the_host_leaving_closes_the_room(env, monkeypatch):
    """The seat used to pass to whoever was next in seat order, which hands a
    room to somebody who did not ask for it - the track, the settings, the grid
    and every button the room was waiting on were the host's. So it closes, and
    everybody is told why rather than being moved without a word.
    """
    A = env
    sent = []
    monkeypatch.setattr(A.socketio, "emit",
                        lambda ev, *a, **k: sent.append((ev, a[0] if a else None)))
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    with A.app.app_context():
        _host_and_guest(A)
        with A.app.test_request_context():
            from flask import request, session
            request.sid = "sid-host"
            session["session_key"] = "sk-host"
            A.on_leave()
        assert A.DriveGame.query.filter_by(code="OWNED").first() is None
        assert A.DrivePlayer.query.count() == 0, "the other seat went with it"
        assert "OWNED" not in A._rooms, "and the session it was running"
        closed = dict(sent).get("room_closed")
        assert closed and "host" in closed["reason"].lower()


def test_the_host_losing_their_connection_does_not(env, monkeypatch):
    """A disconnect is the soft kind - the seat stays, the car comes off the
    road - so a tab closing or a phone going through a tunnel must not take
    everybody's race with it. Only a deliberate leave ends the room."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    with A.app.app_context():
        _host_and_guest(A)
        with A.app.test_request_context():
            from flask import request, session
            request.sid = "sid-host"
            session["session_key"] = "sk-host"
            A.on_disconnect()
        assert A.DriveGame.query.filter_by(code="OWNED").first() is not None
        assert A.DrivePlayer.query.filter_by(name="host").first() is not None


def test_hosting_somewhere_else_closes_the_room_you_left(env, monkeypatch):
    """Creating or joining another room is leaving this one, and it reaches a
    different function (`_leave_other_rooms`) than the Leave button does. Two
    doors, one rule - or the way to keep a room you have walked out of is to
    walk out of it sideways."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    with A.app.app_context():
        _host_and_guest(A)
        A._leave_other_rooms("sk-host")
        assert A.DriveGame.query.filter_by(code="OWNED").first() is None


# ---------------------------------------------------------------------------
# Two people, one colour
# ---------------------------------------------------------------------------

def test_two_people_choosing_one_colour_both_keep_it(env):
    """The deleted first-free rule, asserted from the other side.

    A seat used to take your colour only if nobody in the room had it already,
    and fall back to the first colour going otherwise. That was the right trade
    while nobody had chosen anything - a hashed colour is not yours in any sense
    worth protecting, and two identical cars on a grid is worse than being the
    wrong red for one race. It is exactly the wrong trade now: being handed a
    stranger's colour without being told is far worse than sharing one, and the
    cars have names over them precisely so colour is not the only way to tell
    them apart.

    So the rule is gone, and this is what says it stays gone.
    """
    import garage
    with env.app.app_context():
        game = env.DriveGame(code="SAME", track="sunrise")
        env.db.session.add(game)
        env.db.session.commit()
        seats = []
        for i, name in enumerate(("alice", "bob")):
            u = env.User(username=name, email=name + "@example.com")
            u.set_password("password123")
            env.db.session.add(u)
            env.db.session.commit()
            env.db.session.add(env.DriveGarage(
                user_id=u.id, livery_json=garage.dumps({"body": "#7b6cf6"}),
                earned_json="[]"))
            seats.append(env.DrivePlayer(game_id=game.id, user_id=u.id,
                                         session_key="sk-" + name, name=name,
                                         color=garage.color_for(name),
                                         seat_order=i))
        env.db.session.add_all(seats)
        env.db.session.commit()

        roster = env._roster(game)
        assert [p["livery"]["body"] for p in roster] == ["#7b6cf6", "#7b6cf6"]
        # And the dot, the standings row and the nameplate agree with the car -
        # `color` is answered off the livery, so nothing points at somebody in a
        # colour they are not driving.
        assert [p["color"] for p in roster] == ["#7b6cf6", "#7b6cf6"]
        # The names are what tell them apart, so they had better be there.
        assert [p["name"] for p in roster] == ["alice", "bob"]


def test_a_seat_takes_the_colour_you_chose_and_not_the_one_you_were_given(env):
    """`_add_player` writes the hashed colour into the column as a seed, and
    every path that reports a seat answers off the livery instead - so opening
    the garage changes the car you turn up in, which is the entire point."""
    import garage
    with env.app.app_context():
        game = env.DriveGame(code="MINE", track="sunrise")
        u = env.User(username="alice", email="a@example.com")
        u.set_password("password123")
        env.db.session.add_all([game, u])
        env.db.session.commit()
        seat = env.DrivePlayer(game_id=game.id, user_id=u.id, session_key="sk-a",
                               name="alice", color=garage.color_for("alice"),
                               seat_order=0)
        env.db.session.add(seat)
        env.db.session.commit()

        hashed = garage.color_for("alice")
        assert env._roster(game)[0]["color"] == hashed

        env.db.session.add(env.DriveGarage(
            user_id=u.id, livery_json=garage.dumps({"body": "#17bfa8"}),
            earned_json="[]"))
        env.db.session.commit()
        assert env._roster(game)[0]["color"] == "#17bfa8"
        assert seat.color == hashed, "the column is the seed, not the answer"


def test_a_guest_seat_is_still_hashed_off_the_name_it_typed(env):
    """Guests spread out for free, which is what let the first-free rule go
    entirely: they have no account to store a livery against, so the hash is
    still the whole answer - and `GUEST_COLOR` for all of them would have put
    every guest in a room in the same car."""
    import garage
    assert garage.color_for("dave") != garage.color_for("erin")
    with env.app.app_context():
        game = env.DriveGame(code="GST", track="sunrise")
        env.db.session.add(game)
        env.db.session.commit()
        for i, n in enumerate(("dave", "erin")):
            env.db.session.add(env.DrivePlayer(
                game_id=game.id, session_key="sk-" + n, name=n,
                color=garage.color_for(n), seat_order=i))
        env.db.session.commit()
        roster = env._roster(game)
        assert roster[0]["color"] != roster[1]["color"]
        assert all(p["livery"]["body"] == p["color"] for p in roster)


def test_a_replay_keeps_the_cars_as_they_were_on_the_day(env):
    """The livery goes into `drive_races.cars_json` beside the colour rather than
    being looked up when the replay is watched. A race is a record of an evening,
    so somebody repainting next week must not repaint themselves in it - which is
    the opposite of the ghost rule, and deliberately: a ghost is a lap you are
    chasing *now*, and a replay is a thing that happened.
    """
    import garage
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="REC", track="sunrise")
        u = A.User(username="alice", email="a@example.com")
        u.set_password("password123")
        A.db.session.add_all([game, u])
        A.db.session.commit()
        alice = A.DrivePlayer(game_id=game.id, user_id=u.id, session_key="sk-a",
                              name="alice", color="#fff", seat_order=0)
        bob = A.DrivePlayer(game_id=game.id, session_key="sk-b", name="bob",
                            color="#0f0", seat_order=1)
        A.db.session.add_all([alice, bob])
        A.db.session.commit()
        A.db.session.add(A.DriveGarage(
            user_id=u.id, earned_json="[]",
            livery_json=garage.dumps({"body": "#17bfa8", "rim_style": "mesh"})))
        A.db.session.commit()

        r = _recording(A, cars=(alice.pid, bob.pid))
        A._record_race(r)
        standings = [{"pid": alice.pid, "name": "alice", "ms": 41000,
                      "color": "#fff"},
                     {"pid": bob.pid, "name": "bob", "ms": 42000, "color": "#0f0"}]
        race = A.DriveRace.query.get(A._store_replay(r, game, standings, "all in"))
        by = {c["pid"]: c for c in race.cars}
        assert by[alice.pid]["livery"]["body"] == "#17bfa8"
        assert by[alice.pid]["livery"]["rim_style"] == "mesh"
        # A guest has no garage row and still gets a car rather than a hole -
        # hashed off the name they typed, the same as their seat.
        assert by[bob.pid]["livery"]["body"] == garage.color_for("bob")

        # And it survives the repaint, because it was written down.
        A.DriveGarage.query.filter_by(user_id=u.id).first().livery_json = \
            garage.dumps({"body": "#f2c94c"})
        A.db.session.commit()
        again = A.DriveRace.query.get(race.id)
        assert {c["pid"]: c for c in again.cars}[alice.pid]["livery"]["body"] \
            == "#17bfa8"


# ---------------------------------------------------------------------------
# Losing your socket mid-race is not losing the race
# ---------------------------------------------------------------------------

def test_a_reload_mid_race_keeps_your_place(env, monkeypatch):
    """**The state this was written for**: start a race, reload the page, and
    come back to a race you are no longer in, on a track full of cars you
    cannot affect, with the results sheet up. A socket ends the same way
    whether somebody quit or their page reloaded - and this game asks people to
    reload, `DEAD_MS` does one by itself - so the DNF waits."""
    A = env
    r = _room(A)                                 # code TEST, phase racing
    _add_car(A, r, "p1")
    _add_car(A, r, "p2")
    A._sid_room["sid-1"] = ("TEST", "p1")
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    A._drop("sid-1", hard=False)
    car = r["cars"]["p1"]
    assert car["gone"] and not car["dnf"], "retired on the spot"
    assert car["left_at"], "nothing says when it went"
    # Back inside the grace: still racing.
    A._tick_lost(r, A._now_ms() + A.LOST_GRACE_MS - 1000)
    assert not car["dnf"]
    car["gone"] = False
    car.pop("left_at", None)
    A._tick_lost(r, A._now_ms() + A.LOST_GRACE_MS + 5000)
    assert not car["dnf"], "retired a car that came back"


def test_a_car_that_never_comes_back_is_still_a_dnf(env, monkeypatch):
    """Closing the tab still costs the race - it just costs it later, which is
    what stops the cheapest way out of a bad result being a reload."""
    A = env
    r = _room(A)                                 # code TEST, phase racing
    _add_car(A, r, "p1")
    _add_car(A, r, "p2")
    A._sid_room["sid-1"] = ("TEST", "p1")
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    A._drop("sid-1", hard=False)
    A._tick_lost(r, A._now_ms() + A.LOST_GRACE_MS + 1)
    assert r["cars"]["p1"]["dnf"], "a car that walked away stayed in the race"


# ---------------------------------------------------------------------------
# The janitor
# ---------------------------------------------------------------------------

def _aged(A, game, minutes):
    from datetime import datetime, timedelta
    game.last_activity_at = datetime.utcnow() - timedelta(minutes=minutes)
    A.db.session.commit()


def test_a_room_nobody_is_connected_to_goes_in_five_minutes(env, monkeypatch):
    A = env
    """A closed tab keeps its seat, which is what makes a reload survivable -
    and what left rooms in the lobby list looking occupied for forty-five
    minutes with nobody in them. The next person along joined one and was alone
    with four names."""
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    with A.app.app_context():
        game = A.DriveGame(code="GONE01", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        A.db.session.add(A.DrivePlayer(game_id=game.id, session_key="sk",
                                       name="Dave", color="#fff", is_host=True))
        A.db.session.commit()
        _aged(A, game, 6)
        A._sweep_once()
        assert A.DriveGame.query.filter_by(code="GONE01").first() is None


def test_a_room_somebody_still_holds_a_socket_on_is_left_alone(env, monkeypatch):
    A = env
    """The line is the socket, not the pose. `_humans` is a pose inside six
    seconds, and a backgrounded phone stops sending those within a frame or two
    of being put in a pocket - so sweeping on that would take the room out from
    under a lobby that had merely gone quiet."""
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    with A.app.app_context():
        game = A.DriveGame(code="HELD01", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        A.db.session.add(A.DrivePlayer(game_id=game.id, session_key="sk",
                                       name="Dave", color="#fff", is_host=True))
        A.db.session.commit()
        _aged(A, game, 6)
        A._sid_room["sid-1"] = ("HELD01", "p1")
        try:
            A._sweep_once()
            assert A.DriveGame.query.filter_by(code="HELD01").first() is not None
        finally:
            A._sid_room.pop("sid-1", None)


def _room_of(A, code, *names):
    """A room whose first name is the host; returns the game and its players."""
    game = A.DriveGame(code=code, track="sunrise")
    A.db.session.add(game)
    A.db.session.commit()
    players = [A.DrivePlayer(game_id=game.id, session_key="sk-" + n, name=n,
                             color="#fff", is_host=(i == 0))
               for i, n in enumerate(names)]
    A.db.session.add_all(players)
    A.db.session.commit()
    return game, players


def test_a_seat_nobody_comes_back_for_is_let_go(env, monkeypatch):
    """A closed tab kept its seat until the whole room expired, so a busy room
    filled up with people who had gone and turned real ones away at the door."""
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    clock = [1000.0]
    monkeypatch.setattr(A.time, "time", lambda: clock[0])
    with A.app.app_context():
        game, (host, gone, back) = _room_of(A, "SEAT01", "Host", "Gone", "Back")
        A._sid_room["sid-h"] = ("SEAT01", host.pid)
        try:
            A._sweep_once()                          # the clock starts for two
            clock[0] += A.SEAT_GRACE_S - 1
            A._sid_room["sid-b"] = ("SEAT01", back.pid)   # one reloads in time
            A._sweep_once()
            assert len(A.DriveGame.query.filter_by(code="SEAT01").first().players) == 3
            del A._sid_room["sid-b"]                  # and leaves again: a new clock
            clock[0] += 2
            A._sweep_once()
            A.db.session.expire_all()
            names = {p.name for p in A.DriveGame.query.filter_by(code="SEAT01").first().players}
            assert names == {"Host", "Back"}, names
        finally:
            A._sid_room.pop("sid-h", None)
            A._sid_room.pop("sid-b", None)


def test_a_host_nobody_comes_back_for_closes_the_room(env, monkeypatch):
    A = env
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    clock = [1000.0]
    monkeypatch.setattr(A.time, "time", lambda: clock[0])
    with A.app.app_context():
        game, (host, guest) = _room_of(A, "SEAT02", "Host", "Guest")
        A._sid_room["sid-g"] = ("SEAT02", guest.pid)
        try:
            A._sweep_once()
            clock[0] += A.SEAT_GRACE_S
            A._sweep_once()
            assert A.DriveGame.query.filter_by(code="SEAT02").first() is None
        finally:
            A._sid_room.pop("sid-g", None)


def test_a_pose_gap_is_not_leaving_the_race(env):
    """The unfair DNF.

    `_pending` used to filter on `_live`, which is a pose inside six seconds. A
    car whose browser is still sitting there but whose last pose landed seven
    seconds ago is not a car that has left the race - it is a car on a bad
    connection, which at a venue is most of them. It dropped out of `_pending`,
    `_maybe_close` read the road as empty and closed the race as "all in", and
    `_close_race` wrote them down as a DNF while they were still driving, forty
    five seconds before the grace they were owed.
    """
    A = env
    r = _room(A, code="BLIP01", phase="racing")
    now = A._now_ms()
    for pid in ("winner", "blipped"):
        c = A._car(r, pid)
        c["ts"] = now
    r["grid"] = {"winner": 0, "blipped": 1}
    r["cars"]["winner"]["ms"] = 60000
    r["cars"]["blipped"]["ts"] = now - (A.POSE_STALE_MS + 1000)

    assert r["cars"]["blipped"]["gone"] is False, "the socket never went"
    assert A._pending(r) == ["blipped"], "dropped from a race it was still in"


def test_a_car_whose_socket_went_does_not_hold_the_race_open(env):
    """The other half of the same rule: `gone` is what empties the road, and it
    has to, or a closed tab would keep everybody on the results sheet until the
    hard limit."""
    A = env
    r = _room(A, code="BLIP02", phase="racing")
    now = A._now_ms()
    for pid in ("winner", "left"):
        A._car(r, pid)["ts"] = now
    r["grid"] = {"winner": 0, "left": 1}
    r["cars"]["winner"]["ms"] = 60000
    r["cars"]["left"]["gone"] = True

    assert A._pending(r) == []


def test_the_lights_do_not_go_out_over_an_empty_road(env, monkeypatch):
    """Resign or close the tab during the countdown and there was no race left,
    but the room ran one anyway.

    `_maybe_close` only acts while the phase is `racing`, which is correct - it
    is asked from finish, resign, disconnect and kick, and none of those ends a
    race that has not started. But the last two can both happen during the five
    seconds of lights, so the call they made did nothing and the phase change
    that followed had nobody left to notice. The room then sat in `racing` until
    `hard_end` - 150s on the short tracks, 596s on Playground - with the host
    unable to change track or start another, since `set_track` and `start_race`
    both refuse mid-race.
    """
    A = env
    closed = []
    monkeypatch.setattr(A.socketio, "emit", lambda *a, **k: None)
    monkeypatch.setattr(A, "_broadcast_lobbies", lambda *a, **k: None)
    monkeypatch.setattr(A, "_close_race",
                        lambda code, why, seq=None: closed.append((code, why)))
    monkeypatch.setattr(A.eventlet, "spawn_after",
                        lambda delay, fn, *a, **k: fn(*a, **k))
    r = _room(A, code="LGHT01", phase="countdown")
    A._car(r, "solo")["ts"] = A._now_ms()
    r["grid"] = {"solo": 0}
    r["t0"] = A._now_ms()
    r["cars"]["solo"]["gone"] = True          # closed the tab during the lights

    A._go_green("LGHT01", r["race_seq"])
    assert closed, "the race ran with nobody in it"


def test_the_race_grace_outlasts_the_clients_own_reload(env):
    """`game.js` reloads the page at `DEAD_MS` when the socket is still dead,
    so the grace has to cover that *plus* a page load, a track build and a
    rejoin. At 25s against a 20s reload it covered five seconds of it, on the
    two tracks with the biggest colliders, on venue wifi, with the un-tokened
    modules cold because a deploy had just landed."""
    A = env
    import re
    js = open(os.path.join(os.path.dirname(__file__), "..",
                           "static", "js", "game.js")).read()
    m = re.search(r"const DEAD_MS = (\d+)", js)
    assert m, "DEAD_MS is not in game.js under that name any more"
    dead = int(m.group(1))
    assert A.LOST_GRACE_MS >= dead * 2, (
        "a car is retired %dms after its socket went, and its own browser does "
        "not even begin reloading until %dms" % (A.LOST_GRACE_MS, dead))


def test_recent_races_are_listed_without_their_frames(env):
    """What the race reels pick from, off a URL: who finished when, no ghosts."""
    A = env
    with A.app.app_context():
        game = A.DriveGame(code="REC", track="sunrise")
        A.db.session.add(game)
        A.db.session.commit()
        r = _recording(A)
        r["cars"]["b"]["ms"], r["cars"]["a"]["ms"] = 41000, 41050
        A._record_race(r)
        standings = [{"pid": "b", "name": "b", "ms": 41000, "color": "#fff"},
                     {"pid": "a", "name": "a", "ms": 41050, "color": "#fff"}]
        rid = A._store_replay(r, game, standings, "all in")
        races = A.app.test_client().get("/api/races").get_json()["races"]
        assert races[0]["id"] == rid
        assert [c["ms"] for c in races[0]["cars"]] == [41000, 41050]
        assert "ghost" not in races[0]["cars"][0]


def test_a_car_s_item_slots_are_recorded_when_they_change(env):
    """What the replay shows in the camera car's item slots: a pickup and a
    use each change the slots, and an unchanged tick records nothing."""
    A = env
    r = _recording(A)
    r["items"] = {"a": ["banana"]}
    A._record_race(r)
    A._record_race(r)
    r["items"]["a"] = []
    A._record_race(r)
    slots = [e[2:] for e in r["rec"]["events"] if e[1] == "slots"]
    assert slots == [["a", ["banana"]], ["a", []]]


def test_a_new_record_asks_for_its_reel_once(env, monkeypatch):
    """A lap that is now the track's best starts the world-record reel; a
    slower one does not, nor a second record inside a minute, nor anything
    at all without a token."""
    A = env
    asked = []
    monkeypatch.setattr(A.eventlet, "spawn_n", lambda f: asked.append(f))
    with A.app.app_context():
        u = A.User(username="alice", email="a@example.com")
        A.db.session.add(u)
        A.db.session.flush()
        A.db.session.add(A.DriveTime(user_id=u.id, track="sunrise", time_ms=17000))
        A.db.session.commit()
        A._maybe_wr_reel("sunrise", 17000)
        assert asked == [], "no token, no reel"
        monkeypatch.setattr(A, "REEL_TOKEN", "t")
        monkeypatch.setattr(A, "_reel_asked", [0.0])
        A._maybe_wr_reel("sunrise", 18000)
        assert asked == [], "not the record"
        A._maybe_wr_reel("sunrise", 17000)
        A._maybe_wr_reel("sunrise", 17000)
        assert len(asked) == 1
        A._maybe_wr_reel("daily-1", 17000)
        assert len(asked) == 1, "not a pool track"
