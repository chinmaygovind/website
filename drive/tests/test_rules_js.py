"""Small rules that live in game.js and are worth pinning.

Each one is lifted out of the file **by name** and run in QuickJS against a
stub, the same trick `test_touch.py` and `test_slipstream.py` use: there is no
browser in CI, and these are the kind of rule that is one character away from
being silently wrong.

Two groups are not fixed bugs but contracts between two files. The tow level
goes out over the wire as one number and comes back as the two things a rival's
slipstream is drawn and heard from, and the flag byte is what says which.
Getting that backwards is silent - every rival simply looks like it is
permanently boosting - so both ends are pinned here. The camera views are the
same shape of thing: two words leave the keyboard and are read in render.js, and
one of them being renamed is a key that quietly does nothing.

What the rest have in common is that they used to be bugs:

* R and T fired before the clock was running, which on a grid moved the car
  *forward* to the start gate - ahead of every grid slot - so a driver could
  walk themselves up the road while the lights counted down. A world record was
  set that way.
* the grid alternated which side pole started on, because nothing knew which
  way the first corner went, so half the time the fastest qualifier lined up on
  the outside of it.
* a ghost has no lamps of its own; it wears the flags of the lap it recorded.
* a lap driven in a room used to go on the leaderboard, tow and all.
"""

import math
import json
import os
import re

import pytest

import jsrt
import tracks as tracks_mod
import tuning as T

pytestmark = pytest.mark.skipif(not jsrt.HAVE_QUICKJS,
                                reason="needs the optional quickjs package")

GAME_JS = os.path.join(os.path.dirname(__file__), "..", "static", "js", "game.js")


def _fn(name):
    """One top-level function from game.js, exactly as it ships.

    `async` counts as plain: QuickJS runs one, and the two that matter here
    (`applyTrackChange`) await things this stub answers immediately.
    """
    src = open(GAME_JS).read()
    m = re.search(r"^(?:async )?function %s\(.*?^\}" % re.escape(name), src, re.S | re.M)
    assert m, "%s is gone from game.js, or is no longer a plain function" % name
    return m.group(0)


def _ctx(setup=""):
    ctx = jsrt.quickjs.Context()
    ctx.eval("var CFG = {mode: 'room'};")
    ctx.eval(setup or "var S = {};")
    return ctx


# --- R and T do nothing until you have set off ------------------------------

RESTART_STUB = """
var calls = [];
// Nothing in these tests is a finished race - that is `FINISHED_STUB` below -
// so the guard that keeps R and T off a car that is already home answers no.
function raceIsRun() { return false; }
var S = {started: false, car: {requestRespawn: () => calls.push('respawn')}};
function resetToStart() { calls.push('reset'); }
function toast(t) { calls.push('toast:' + t); }
function countsForTheBoard() { return !!S.board; }
function updatePracticeTag() { calls.push('tag'); }

// The arming half. No timers in QuickJS, so `setTimeout` records the callback
// instead of running it and `fire()` below is the clock running out - which is
// the only way to test an expiry at all without waiting 3.5 real seconds.
var ARM_MS = 3500, timers = [], restartArm = null;
function setTimeout(fn, ms) { timers.push(fn); return timers.length; }
function clearTimeout(t) { if (t) timers[t - 1] = null; }
function fire() { var t = timers.slice(); timers = []; t.forEach(f => f && f()); }
var els = {btnRestart: cls(), tRestart: cls()};
function cls() {
  var on = false;
  return {classList: {toggle: (n, v) => { on = v; }, has: () => on}};
}
function $(id) { return els[id]; }
function armedButtons() {
  return Object.keys(els).filter(k => els[k].classList.has()).sort();
}
"""


# `restartRun` is one of five now: the rule about when to ask, the two halves of
# the asking, and the button that shows it. Lifted together because they only
# make sense together.
RESTART_FNS = ("restartRun", "restartCostsARace", "showRestartArmed",
               "armRestart", "disarmRestart")


def _restart_ctx(phase=None, race=False, touch=False, mode="room"):
    """A room, mid-race or not, with every door into `restartRun` loaded."""
    ctx = _ctx(RESTART_STUB)
    for fn in RESTART_FNS:
        ctx.eval(_fn(fn))
    ctx.eval("CFG.mode = '%s';" % mode)
    ctx.eval("S.started = true; S.touch = %s; S.raceMode = %s; S.racePhase = %s;"
             % ("true" if touch else "false", "true" if race else "false",
                "null" if phase is None else "'%s'" % phase))
    return ctx


def _calls(ctx):
    import json
    out = json.loads(ctx.eval("JSON.stringify(calls)"))
    ctx.eval("calls = [];")
    return out


@pytest.mark.parametrize("started,want", [(False, []), (True, ["reset", "toast:Restart"])])
def test_restart_does_nothing_until_the_clock_is_running(started, want):
    ctx = _restart_ctx()
    ctx.eval("S.started = %s; restartRun();" % ("true" if started else "false"))
    assert _calls(ctx) == want


@pytest.mark.parametrize("started,want", [(False, []), (True, ["respawn"])])
def test_the_checkpoint_key_does_nothing_until_the_clock_is_running(started, want):
    """This is the half that was worth time: on a grid, a respawn puts you on the
    start gate, which is in front of every slot on it."""
    import json
    ctx = _ctx(RESTART_STUB)
    ctx.eval(_fn("backToCheckpoint"))
    ctx.eval("S.started = %s; backToCheckpoint();" % ("true" if started else "false"))
    assert json.loads(ctx.eval("JSON.stringify(calls)")) == want


def test_t_on_a_board_lap_means_the_lap_does_not_count():
    """A gap jump then T was 1.5s off daily-58 (Nov 2026); see runcheck._fell."""
    import json
    ctx = _ctx(RESTART_STUB)
    ctx.eval(_fn("backToCheckpoint"))
    ctx.eval("S.started = true; S.board = true; S.run = {tainted: false}; backToCheckpoint();")
    assert ctx.eval("S.run.tainted") == "teleport"
    assert json.loads(ctx.eval("JSON.stringify(calls)")) == ["tag", "respawn"]


def test_refusing_is_silent():
    """No toast, no sound, no flash. It is not an event that you have not set off
    yet - the whole point is that pressing them early does nothing at all."""
    ctx = _restart_ctx()
    ctx.eval(_fn("backToCheckpoint"))
    ctx.eval("S.started = false; restartRun(); backToCheckpoint();")
    assert _calls(ctx) == []


# --- and mid-race R has to be asked twice -----------------------------------

def test_mid_race_the_first_r_only_asks():
    """The whole point. R is next to T, T is the key you want when you have just
    fallen off, and in a race the lap you are on is the only one you get - so one
    stray press used to put you back on the grid with the field gone."""
    ctx = _restart_ctx(phase="racing", race=True)
    ctx.eval("restartRun();")
    assert _calls(ctx) == ["toast:Press R again to restart"], "asks, does not reset"
    ctx.eval("restartRun();")
    assert _calls(ctx) == ["reset", "toast:Restart"], "and the second press does it"


def test_the_question_expires_so_two_strays_are_not_a_restart():
    """Two accidents three seconds apart are two accidents, not a confirmation.
    Otherwise the guard only moves the problem: an R at the hairpin and another at
    the next lap's would restart between them."""
    ctx = _restart_ctx(phase="racing", race=True)
    ctx.eval("restartRun(); fire();")            # the arming ran out
    assert _calls(ctx) == ["toast:Press R again to restart"]
    ctx.eval("restartRun();")
    assert _calls(ctx) == ["toast:Press R again to restart"], "asks again, no reset"


def test_arming_lights_both_restart_buttons_and_then_stops():
    """R and the two buttons are three doors into one rule, so the state is not
    the button's - but the button still has to show it, because on a phone the
    pulse is the only thing that says the first tap landed."""
    import json
    ctx = _restart_ctx(phase="racing", race=True, touch=True)
    ctx.eval("restartRun();")
    assert json.loads(ctx.eval("JSON.stringify(armedButtons())")) \
        == ["btnRestart", "tRestart"]
    assert _calls(ctx) == ["toast:Tap again to restart"], "and it says tap, not press"
    ctx.eval("restartRun();")
    assert json.loads(ctx.eval("JSON.stringify(armedButtons())")) == [], \
        "the restart clears it, so the buttons do not keep pulsing"


def test_the_question_expiring_puts_the_buttons_back():
    import json
    ctx = _restart_ctx(phase="racing", race=True)
    ctx.eval("restartRun(); fire();")
    assert json.loads(ctx.eval("JSON.stringify(armedButtons())")) == []


def test_only_a_race_asks():
    ctx = _restart_ctx(phase="racing", race=True)
    assert ctx.eval("restartCostsARace()") is True


@pytest.mark.parametrize("mode,race,phase", [
    # Free practice in a room, and qualifying, and the countdown, and solo. R is
    # the most useful key on the board in all of them: practice is nothing but
    # restarting, and a qualifying lap thrown away is one of the two or three that
    # ninety seconds holds - so being asked would be in the way.
    ("room", False, "free"),
    ("room", False, "qualifying"),
    ("room", True, "countdown"),
    ("room", True, "results"),
    ("solo", False, None),
    ("replay", False, None),
])
def test_everywhere_else_r_is_still_one_press(mode, race, phase):
    ctx = _restart_ctx(phase=phase, race=race, mode=mode)
    assert ctx.eval("restartCostsARace()") is False
    ctx.eval("restartRun();")
    assert _calls(ctx) == ["reset", "toast:Restart"]


# --- the tail lamps a recorded flag byte asks for ---------------------------

def test_the_lamps_come_off_the_recorded_flags():
    """Red or dark, and nothing else. Drifting is in the byte and deliberately
    not on the lamps: the handbrake counts as braking, so an amber drift state
    changed the colour of lamps that were already lit rather than turning any
    on, and a car that goes yellow whenever it steps out looks broken.

    The shield rides in the same answer, because the bubble is drawn from the
    same byte on the same four paths - and a byte from before that bit existed
    is a car with no bubble rather than an error."""
    import json
    ctx = _ctx()
    ctx.eval("var FLAG = {DRIFT: 1, AIR: 2, RESPAWN: 4, BRAKE: 8, SLIP: 16,"
             " SHIELD: 32, STAR: 64};")
    ctx.eval(_fn("lampsOf"))
    out = json.loads(ctx.eval("JSON.stringify([lampsOf(0), lampsOf(8), lampsOf(1), "
                              "lampsOf(9), lampsOf(undefined), lampsOf(32), lampsOf(40),"
                              " lampsOf(64)])"))
    dark, braking, drifting, both, old, shielded, both2, starred = out
    assert dark == {"braking": False, "shield": False, "star": False}
    assert braking == {"braking": True, "shield": False, "star": False}
    assert drifting == {"braking": False, "shield": False, "star": False}
    assert both == {"braking": True, "shield": False, "star": False}
    # A lap recorded before flags existed has none, which is lamps off.
    assert old == {"braking": False, "shield": False, "star": False}
    assert shielded == {"braking": False, "shield": True, "star": False}
    assert both2 == {"braking": True, "shield": True, "star": False}
    assert starred == {"braking": False, "shield": False, "star": True}


# --- pole starts on the inside, every race, on every track ------------------

GRID_STUB = """
var placed = null;
var toasts = [];
var CFG = {mode: 'room', me: {pid: 'me'}};
var S = {
  track: {pole_side: POLE},
  course: {startGate: () => ({p: [0, 0, 0], f: [0, 0, -1], r: [1, 0, 0]})},
  car: {placeAt: (p, f) => { placed = p; }},
};
function toast(t) { toasts.push(t); }
function ordinal(n) { return String(n); }
"""


def _place(pole_side, slot, others=4):
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval(GRID_STUB.replace("POLE", str(pole_side)))
    ctx.eval(_fn("placeOnGrid"))
    grid = {"p%d" % i: i for i in range(others)}
    grid["me"] = slot
    ctx.eval("placeOnGrid({grid: %s});" % json.dumps(grid))
    return json.loads(ctx.eval("JSON.stringify(placed)"))


@pytest.mark.parametrize("pole_side", [-1, 1])
def test_pole_lines_up_on_the_inside_of_the_first_corner(pole_side):
    """`r` in the stub is world +X, so the lateral offset is the sign of x."""
    p = _place(pole_side, 0)
    assert p[0] * pole_side > 0, "pole started on the outside of turn one"


@pytest.mark.parametrize("pole_side", [-1, 1])
def test_second_lines_up_on_the_other_side_and_further_back(pole_side):
    """The stagger is the other half of it: side by side, the car on the inside
    of the corner simply gets there first whatever the order said."""
    pole, second = _place(pole_side, 0), _place(pole_side, 1)
    assert second[0] * pole_side < 0
    # `f` is -Z and the grid is laid out behind the gate, so further back is +Z.
    assert second[2] > pole[2]


def test_the_side_does_not_depend_on_the_race_number():
    """It used to alternate, which is what put the fastest qualifier on the
    outside every other race. Same track, same slot, same side, always."""
    assert _place(1, 0) == _place(1, 0)
    assert _place(-1, 2)[0] < 0 and _place(1, 2)[0] > 0


# --- a lap in a room never reaches the leaderboard --------------------------

@pytest.mark.parametrize("mode,want", [
    ("solo", True),      # alone against the clock, which is what a time is
    ("room", False),     # other cars on the road in every phase of one
    ("replay", False),   # not a lap of yours at all
])
def test_only_a_lap_driven_alone_counts_for_the_board(mode, want):
    """A record set with a tow is a record of the traffic. Both halves of a lap
    counting - the attempt and the time - read this one answer, so they cannot
    disagree and leave a track with more finishes than goes."""
    ctx = jsrt.quickjs.Context()
    ctx.eval("var CFG = {mode: '%s'};" % mode)
    ctx.eval(_fn("countsForTheBoard"))
    assert bool(ctx.eval("countsForTheBoard()")) is want


def test_an_attempt_in_a_room_is_not_counted_either():
    """`noteStart` is the other half, and it asks the same question."""
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval("var posted = [];")
    ctx.eval("function fetch(u) { posted.push(u); return {catch: () => {}}; }")
    ctx.eval(_fn("countsForTheBoard"))
    ctx.eval(_fn("noteStart"))
    for mode in ("room", "solo"):
        ctx.eval("var CFG = {mode: '%s', loggedIn: true};" % mode)
        ctx.eval("var S = {track: {slug: 'sunrise'}};")
        ctx.eval("noteStart();")
    assert json.loads(ctx.eval("JSON.stringify(posted)")) == ["/api/start"]


# --- Escape closes things before it opens one -------------------------------

# Keyed by the real element id rather than by "the board or everything else",
# because the chain is five deep now and a stub that could only tell two of them
# apart would answer the same for a panel it had never heard of - which is how a
# sixth one gets added and quietly tested against nothing.
ESC_STUB = """
var did = [];
var shut = {boardOv: true, tracksOv: true, savesOv: true, rateList: true};
var S = {watch: null, helpOpen: false};
function $(id) { return {style: {display: shut[id] === false ? '' : 'none'}}; }
function stopWatching() { did.push('stopWatching'); }
function toggleRates(v) { did.push('rates:' + v); }
function toggleBoard(v) { did.push('board:' + v); }
function toggleTracks(v) { did.push('tracks:' + v); }
function toggleSaves(v) { did.push('saves:' + v); }
function toggleHelp(v) { did.push('help:' + v); }
function toggleMenu() { did.push('menu'); }
"""


@pytest.mark.parametrize("open_what,want", [
    # Top of the screen down. The speed menu is inside the replay's own bar, the
    # four panels are over the road, and the replay is the road.
    ("S.watch = {}; shut.rateList = false", "rates:false"),
    ("shut.boardOv = false", "board:false"),
    ("shut.tracksOv = false", "tracks:false"),
    ("shut.savesOv = false", "saves:false"),
    ("S.helpOpen = true", "help:false"),
    ("S.watch = {}", "stopWatching"),
    ("", "menu"),
])
def test_escape_closes_what_is_in_front_of_you_before_opening_settings(open_what, want):
    """Help was missing from the chain, so Escape put the settings sheet on top
    of the controls instead of closing them."""
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval(ESC_STUB)
    ctx.eval(_fn("onEscape"))
    if open_what:
        ctx.eval(open_what + ";")
    ctx.eval("onEscape();")
    assert json.loads(ctx.eval("JSON.stringify(did)")) == [want]


@pytest.mark.parametrize("panel,want", [
    ("shut.rateList = false", "rates:false"),
    ("shut.boardOv = false", "board:false"),
    ("shut.tracksOv = false", "tracks:false"),
    ("shut.savesOv = false", "saves:false"),
    ("S.helpOpen = true", "help:false"),
])
def test_a_panel_over_a_replay_closes_before_the_replay_does(panel, want):
    """The replay used to be first in that chain, and it was right until it
    stopped being: while watching took the whole HUD away there was nothing that
    *could* be over a replay, so "innermost" and "only" were the same sentence.

    Now the corner buttons are back and C, J, L and P all work while watching, so
    Escape over the save-state panel was ending the lap you were watching instead
    of closing the panel - which is the one thing in that chain a keypress cannot
    undo.
    """
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval(ESC_STUB)
    ctx.eval(_fn("onEscape"))
    ctx.eval("S.watch = {}; " + panel + ";")
    ctx.eval("onEscape();")
    assert json.loads(ctx.eval("JSON.stringify(did)")) == [want]


# --- the tow, over the wire and back ----------------------------------------

FLAGS = "var FLAG = {DRIFT: 1, AIR: 2, RESPAWN: 4, BRAKE: 8, SLIP: 16};"

POSE_STUB = FLAGS + """
var POSE_HZ = 30;
var T = {SLIP_BOOST: 1.6};
var sent = null;
var S = {
  socket: {connected: true, emit: (ev, d) => { sent = d; }},
  lastPose: 0,
  run: {bestS: 12.5, nextCp: 2},
  car: {
    pos: {x: 0, y: 0, z: 0}, quat: {x: 0, y: 0, z: 0, w: 1}, vel: {x: 0, y: 0, z: 0},
    slipCharge: 0, slipBoost: 0,
    flags: function () { return this.slipBoost > 0 ? FLAG.SLIP : 0; },
  },
};
"""


def _pose(charge=0.0, boost=0.0):
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval(POSE_STUB)
    ctx.eval(_fn("sendPose"))
    ctx.eval("S.car.slipCharge = %s; S.car.slipBoost = %s; sendPose(100000);"
             % (charge, boost))
    return json.loads(ctx.eval("JSON.stringify(sent)"))


def test_the_tow_goes_out_as_one_number_the_flag_disambiguates():
    """`sl` is 0..1 either way and `FLAG.SLIP` says which of the two it is - the
    charge while it fills, what is left of the boost while it pays. Two fields
    would have been the obvious thing and the flag was already on the wire for
    the tail lamps, so there is one."""
    filling = _pose(charge=0.62)
    assert filling["sl"] == pytest.approx(0.62)
    assert not filling["flags"] & 16

    paying = _pose(boost=0.8)                       # half of SLIP_BOOST left
    assert paying["sl"] == pytest.approx(0.5)
    assert paying["flags"] & 16


def test_no_pose_is_queued_behind_the_join():
    """socket.io holds what it is given until it connects, then sends the lot in
    one request with `join_room_` - and the server refused that request whole."""
    ctx = jsrt.quickjs.Context()
    ctx.eval(POSE_STUB)
    ctx.eval(_fn("sendPose"))
    ctx.eval("S.socket.connected = false; sendPose(100000);")
    assert ctx.eval("sent === null")
    ctx.eval("S.socket.connected = true; sendPose(100001);")
    assert not ctx.eval("sent === null")


def test_a_boost_beats_a_stale_charge_on_the_wire():
    """The charge is zeroed when the boost fires, but nothing about `sl` should
    depend on that: the boost is the answer whenever there is one."""
    assert _pose(charge=0.9, boost=1.6)["sl"] == pytest.approx(1.0)


RIVAL_STUB = FLAGS + """
var CFG = {mode: 'room'};
var T = {MAX_SPEED: 44, SLIP_BOOST: 1.6};
var S = {
  racePhase: 'free', raceMode: false,
  renderer: {camera: {position: {x: 0, y: 0, z: 0}}},
  remotes: new Map(),
};
function car(pid, z, opts) {
  const o = opts || {};
  S.remotes.set(pid, {
    pid, pos: {x: 0, y: 0, z: z},
    speed: o.speed == null ? 40 : o.speed, flags: o.flags || 0,
    slipCharge: o.charge || 0, slipBoost: o.boost || 0,
  });
}
"""


def _rivals(setup="", phase="free", race="false", mode="room"):
    import json
    ctx = jsrt.quickjs.Context()
    ctx.eval(RIVAL_STUB)
    ctx.eval(_fn("contactOn"))
    ctx.eval(_fn("rivalSound"))
    ctx.eval("CFG.mode = '%s'; S.racePhase = '%s'; S.raceMode = %s;"
             % (mode, phase, race))
    if setup:
        ctx.eval(setup)
    return json.loads(ctx.eval("JSON.stringify(rivalSound())"))


@pytest.mark.parametrize("mode,phase,race,heard", [
    ("room", "free", "false", True),        # cars you are driving among
    ("room", "racing", "true", True),
    ("room", "qualifying", "false", False), # everybody alone on their own lap
    ("room", "countdown", "true", True),    # solid on the grid, so audible on it
    ("room", "results", "false", False),
    ("solo", "free", "false", False),       # nobody out there at all
])
def test_you_only_hear_the_cars_you_are_driving_among(mode, phase, race, heard):
    """The same gate contact and the tow read. In qualifying a car howling past
    your ear is somebody a corner behind you on an out lap - a rival you are not
    racing, arriving as though you were."""
    out = _rivals("car('a', -10);", phase, race, mode)
    assert (out is not None and len(out) == 1) is heard


def test_a_respawning_car_is_not_out_there_to_be_heard():
    """It is not drawn and cannot be hit either: it is off the track."""
    out = _rivals("car('a', -10, {flags: FLAG.RESPAWN}); car('b', -20);")
    assert [c["id"] for c in out] == ["b"]


def test_the_closest_cars_get_the_voices():
    """Only the nearest few are given one, so a full grid seen from the back
    spends them on the cars close enough to be worth hearing."""
    out = _rivals("car('far', -90); car('near', -8); car('mid', -30);")
    assert [c["id"] for c in out] == ["near", "mid", "far"]


def test_a_rival_on_the_power_is_one_that_is_not_braking():
    """There is no throttle on the wire and there does not need to be: an engine
    note only has to know whether the car is on it."""
    out = _rivals("car('drive', -10); car('slowing', -20, {flags: FLAG.BRAKE}); "
                  "car('parked', -30, {speed: 0});")
    by = {c["id"]: c for c in out}
    assert by["drive"]["throttle"] and not by["slowing"]["throttle"]
    assert not by["parked"]["throttle"]


def test_the_tow_comes_back_as_the_two_numbers_it_is_drawn_from():
    """`updateRemotes` has already split `sl` on the flag by the time this reads
    it, so the boost is a fraction of SLIP_BOOST exactly as your own car's is."""
    out = _rivals("car('filling', -10, {charge: 0.4}); "
                  "car('paying', -20, {boost: 0.8});")
    by = {c["id"]: c for c in out}
    assert by["filling"]["charge"] == pytest.approx(0.4) and by["filling"]["boost"] == 0
    assert by["paying"]["boost"] == pytest.approx(0.5) and by["paying"]["charge"] == 0


# --- the two views you hold a key for ---------------------------------------
#
# A stuck camera is a silent failure at both ends. The views are held rather than
# toggled, so a keyup is the only thing that ends one; and the two words travel
# from KEYMAP through `viewKeys` into `Renderer.follow` in another file, where a
# name that stopped matching would leave a key that does nothing at all.

def _view(*held, touch=()):
    """`viewKeys` with exactly these actions held on the keyboard, and these on
    the glass."""
    import json
    ctx = _ctx("var keys = new Set(%s); var touchKeys = new Set(%s);"
               % (json.dumps(list(held)), json.dumps(list(touch))))
    ctx.eval(_fn("viewKeys"))
    return json.loads(ctx.eval("JSON.stringify(viewKeys())"))


def test_no_key_held_is_the_chase_camera():
    assert _view() == {"rear": False, "first": False}


@pytest.mark.parametrize("held,want", [
    ("rear", {"rear": True, "first": False}),
    ("first", {"rear": False, "first": True}),
])
def test_each_key_asks_for_its_own_view(held, want):
    assert _view(held) == want


def test_the_phones_mirror_button_asks_for_the_same_view():
    """`tRear` writes `touchKeys`, and a phone has no Q. If `viewKeys` stopped
    reading that set the button would be a button that does nothing at all -
    which is exactly how it failed before it read it."""
    assert _view(touch=("rear",)) == {"rear": True, "first": False}


def test_both_at_once_is_a_look_over_the_shoulder():
    """They are two questions, not three cameras - where the eye sits, and which
    way it looks - so both at once composes instead of one of them winning."""
    assert _view("rear", "first") == {"rear": True, "first": True}


def test_the_car_never_sees_the_camera_keys():
    """They are held in the same set as the throttle, which is what gets emptied
    on blur and on opening the chat box. `readInput` takes the five it wants by
    name, so being in there costs the physics nothing."""
    import json
    ctx = _ctx("var keys = new Set(['rear', 'first']); var touchKeys = new Set();"
               "var input = {}; var upright = () => false;")
    ctx.eval(_fn("readInput"))
    assert json.loads(ctx.eval("JSON.stringify(readInput())")) == {
        "throttle": 0, "brake": 0, "steer": 0, "handbrake": False}


def test_the_keys_are_bound_where_holding_one_can_be_let_go_of():
    """In KEYMAP, which blur and the chat box clear. Bound beside R and T instead,
    a keyup swallowed by the message box would leave the camera looking backwards
    for the rest of the lap."""
    src = open(GAME_JS).read()
    keymap = re.search(r"const KEYMAP = \{(.*?)\};", src, re.S).group(1)
    assert "KeyQ: 'rear'" in keymap and "KeyF: 'first'" in keymap


def test_the_renderer_reads_the_same_two_words():
    """The far end of the contract, in the other file."""
    render_js = os.path.join(os.path.dirname(GAME_JS), "render.js")
    follow = re.search(r"^  follow\(car, dt, opts = \{\}\) \{.*?^  \}$",
                       open(render_js).read(), re.S | re.M)
    assert follow, "Renderer.follow is gone, or no longer takes opts"
    assert "opts.first" in follow.group(0) and "opts.rear" in follow.group(0)


# --- the splits and the ghost car are two switches --------------------------

GHOST_STUB = """
var toasts = [];
var els = {};
function El() { this.cls = {}; this.attrs = {}; this.textContent = ''; }
El.prototype.classList = null;
function $(id) {
  if (!els[id]) {
    var e = new El();
    e.classList = {on: false,
                   toggle: function (c, v) { e.cls[c] = v; }};
    e.setAttribute = function (k, v) { e.attrs[k] = v; };
    els[id] = e;
  }
  return els[id];
}
function toast(t) { toasts.push(t); }
function rememberFlag() {}
var S = {showGhost: true, ghostMode: 'wr', ghost: [1], ghostTimes: [{s: 0, ms: 0}]};
"""


def test_hiding_the_ghost_car_leaves_the_lap_it_was_driving():
    """The whole point of splitting the two: the reference lap is what the
    split deltas are measured against, and turning off a translucent car used
    to throw it away with them."""
    ctx = _ctx(GHOST_STUB)
    ctx.eval(_fn("setGhostCar"))
    ctx.eval("setGhostCar(false);")
    assert ctx.eval("S.showGhost") is False
    assert ctx.eval("S.ghostMode") == "wr"
    assert ctx.eval("S.ghostTimes !== null && S.ghostTimes.length > 0")


def test_the_ghost_car_is_the_only_thing_that_switch_decides():
    """`ghostOn` is what the drawing asks, and it reads that flag and the lap.
    Neither one on its own is a car on the road."""
    ctx = _ctx(GHOST_STUB)
    ctx.eval("CFG = {mode: 'solo'};")
    ctx.eval(_fn("ghostOn"))
    assert ctx.eval("ghostOn()") is True
    ctx.eval("S.showGhost = false;")
    assert ctx.eval("ghostOn()") is False
    # And a lap that never loaded is no car either, however the switch is set.
    ctx.eval("S.showGhost = true; S.ghost = null;")
    assert ctx.eval("ghostOn()") is False


def test_picking_a_lap_does_not_turn_the_ghost_car_back_on():
    """It used to be the same assignment - `showGhost = mode !== 'off'` - so
    every press on the splits row overrode a switch one button to the right."""
    src = open(GAME_JS).read()
    body = re.search(r"^function setGhostMode\(.*?^\}", src, re.S | re.M).group(0)
    assert "S.showGhost" not in body


# --- your splits choice is yours, and nothing else may write it --------------

def _game_src():
    return open(GAME_JS).read()


def _body(name):
    m = re.search(r"^(?:async )?function " + name + r"\(.*?^\}", _game_src(),
                  re.S | re.M)
    assert m, f"{name} is gone or no longer a top-level function"
    return m.group(0)


def test_a_new_personal_best_does_not_move_the_lap_you_chose():
    """The bug this pins: after a PB, `/api/run`'s handler called
    `loadGhost('me')` unconditionally. It never touched `S.ghostMode`, so the
    settings row still said *World Record* while the car on the road had quietly
    become your own lap - the setting told the truth about your choice and a lie
    about what you were chasing, which is the worst of both.

    Read out of the source rather than driven, because reaching this line needs a
    finished lap, a server and a stored PB row; what is worth pinning is that the
    reload is *conditional on the mode*, and that is right there in the text.
    """
    src = _game_src()
    reload_site = re.search(r"if \(d\.improved && CFG\.mode !== 'room'\) \{(.*?)\n      \}",
                            src, re.S)
    assert reload_site, "the post-run ghost reload moved; re-check this rule"
    block = reload_site.group(1)
    assert "S.ghostMode === 'me'" in block, \
        "a PB reloads the ghost without asking which lap you chose"
    # Taking the record is the one case where a `wr` ghost is genuinely stale.
    assert "S.ghostMode === 'wr'" in block and "d.is_record" in block


def test_a_lap_chased_off_the_board_is_never_saved_as_your_setting():
    """`run` is a specific lap on a specific track, and `storedGhostMode` cannot
    restore it - so it used to be filed under `me`. That meant opening one lap
    from the leaderboard permanently rewrote a `wr` preference to `me`, which is
    the same complaint as the PB bug arriving by a different door.

    Asserted against the **guard on the write itself**, not against `mode !== 'run'`
    appearing somewhere in the function. The looser version of this test passed with
    the fix reverted, because that same comparison also appears three lines up
    clearing `S.ghostRun` - a source-reading test that cannot fail is worse than no
    test, and this one proved it by not failing.

    The write is `rememberPref` rather than a bare `localStorage.setItem` since the
    setting started following the account as well as the browser; the guard on it is
    the thing this test is about and is unchanged.
    """
    body = _body("setGhostMode")
    m = re.search(r"if \(([^)]*)\)\s*\{\s*rememberPref\("
                  r"ghostKey\([^)]*\), ([^)]+)\)", body)
    assert m, "the drive.ghost write is no longer a guarded one-liner; re-read this"
    cond, value = m.group(1), m.group(2)
    assert "mode !== 'run'" in cond, \
        f"`run` is still written to storage; guard is: {cond}"
    assert "'me'" not in value, \
        f"`run` is still being filed as `me`, which overwrites a real choice: {value}"


def test_the_defaults_are_your_best_lap_and_no_car():
    """What somebody who has never opened the settings sheet gets: the splits
    measured against their own best lap, and **no ghost car**.

    The car used to default on. A first lap of a track is one you are reading,
    and a translucent car driving the racing line through it is in front of the
    road rather than beside it - while the deltas, which are the half of a
    reference lap you can actually read at 200km/h, cost nothing to leave on.
    """
    assert "return ok.includes(v) ? v : 'me'" in _body("storedGhostMode")
    assert "storedFlag('drive.ghostcar', false)" in _game_src()


# --- two settings follow the account, the rest stay in the browser ----------

PREF_STUB = """
var store = {};
var posted = [];
var localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
};
function fetch(u, o) { posted.push([u, JSON.parse(o.body)]); return {catch: () => {}}; }
"""


def _pref_ctx(cfg):
    ctx = jsrt.quickjs.Context()
    ctx.eval(PREF_STUB)
    ctx.eval("var CFG = %s;" % json.dumps(cfg))
    ctx.eval("var trackCard = (slug) => (CFG.cards || []).find((c) => c.slug === slug);")
    for fn in ("accountPref", "lsGet", "rememberPref", "postPrefs", "ghostKey",
               "adoptLocalPrefs", "storedGhostMode", "storedFlag", "rememberFlag"):
        ctx.eval(_fn(fn))
    ctx.eval("var ACCOUNT_PREFS = " + re.search(
        r"const ACCOUNT_PREFS = (\{[^}]*\});", _game_src()).group(1) + ";")
    return ctx


def test_the_account_answers_before_the_browser_does():
    """The whole point of storing these two against a user: a machine that has
    never been driven on, or one somebody else set up, must not be the answer."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True,
                     "prefs": {"ghost": "wr", "ghostcar": True}})
    ctx.eval("store['drive.ghost'] = 'off'; store['drive.ghostcar'] = '0';")
    assert ctx.eval("storedGhostMode()") == "wr"
    assert ctx.eval("storedFlag('drive.ghostcar', false)") is True


def test_a_guest_still_has_every_setting_they_ever_had():
    """No account is not a reason to lose your settings - Drive is playable
    without one, which is why `localStorage` stayed the primary store."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": False, "prefs": None})
    ctx.eval("store['drive.ghost'] = 'wr'; store['drive.ghostcar'] = '1';")
    assert ctx.eval("storedGhostMode()") == "wr"
    assert ctx.eval("storedFlag('drive.ghostcar', false)") is True
    # And nothing is sent anywhere on their behalf.
    ctx.eval("rememberFlag('drive.ghostcar', false); adoptLocalPrefs();")
    assert ctx.eval("posted.length") == 0


def test_changing_a_setting_writes_it_both_places():
    """Locally as well as to the account, so the value is there on the next load
    before any request comes back - and so logging out does not read as every
    setting being forgotten."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True, "prefs": {}})
    ctx.eval("rememberPref('drive.ghost', 'wr'); rememberFlag('drive.ghostcar', true);")
    assert ctx.eval("store['drive.ghost']") == "wr"
    assert ctx.eval("store['drive.ghostcar']") == "1"
    assert json.loads(ctx.eval("JSON.stringify(posted)")) == [
        ["/api/prefs", {"ghost": "wr"}], ["/api/prefs", {"ghostcar": True}]]


def test_a_setting_that_is_not_account_shaped_never_leaves_the_browser():
    """Muting the game is about the room you are sitting in, not about you. The
    allow-list is what says so, and it is the same list the server checks."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True, "prefs": {}})
    ctx.eval("rememberFlag('drive.sound', false); rememberFlag('drive.fps', true);")
    assert ctx.eval("store['drive.sound']") == "0"
    assert ctx.eval("posted.length") == 0


def test_logging_in_carries_the_settings_this_browser_was_holding():
    """`prefs: null` means the account has never chosen, which is the one case
    where the local copy is that person's answer rather than noise."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True, "prefs": None})
    ctx.eval("store['drive.ghost'] = 'wr'; store['drive.ghostcar'] = '1';")
    ctx.eval("adoptLocalPrefs();")
    assert json.loads(ctx.eval("JSON.stringify(posted)")) == [
        ["/api/prefs", {"ghost": "wr", "ghostcar": True}]]


def test_an_account_that_has_chosen_is_not_overwritten_by_the_machine():
    """The adoption is once, on the way in. An account with a row is the answer
    from then on, or driving on a friend's laptop would rewrite your settings."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True, "prefs": {"ghost": "off"}})
    ctx.eval("store['drive.ghost'] = 'wr';")
    ctx.eval("adoptLocalPrefs();")
    assert ctx.eval("posted.length") == 0
    assert ctx.eval("storedGhostMode()") == "off"


def test_a_fresh_account_on_a_fresh_browser_makes_no_row():
    """Nothing chosen anywhere is nothing to save: the defaults are code, not a
    row full of them, so changing a default later moves everybody who never
    touched the sheet."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": True, "prefs": None})
    ctx.eval("adoptLocalPrefs();")
    assert ctx.eval("posted.length") == 0
    assert ctx.eval("storedGhostMode()") == "me"
    assert ctx.eval("storedFlag('drive.ghostcar', false)") is False


def test_arriving_somewhere_does_not_count_as_choosing_anything():
    """`loadTrack` re-applies the mode you already have, and arriving and
    switching track both land there - so a write would post to `/api/prefs` on
    every page load, file the `run` fallback of `me` as a standing choice, and
    rewrite a room's `pole` to `me` the first time you opened a time trial."""
    body = _body("loadTrack")
    m = re.search(r"setGhostMode\(S\.ghostMode, \{([^}]*)\}\)", body)
    assert m, "loadTrack no longer re-applies the mode; re-read this rule"
    assert "remember: false" in m.group(1)


def test_switching_track_leaves_the_ghost_car_alone():
    """It used to turn the car off on arrival with `remember: false`, so the
    stored preference said *on* while the road had no car - a setting disagreeing
    with the game, which is the shape of every bug in this group. The car is a
    remembered switch with its own key now, and a setting that turns itself off
    when you go somewhere is not a setting."""
    body = _body("loadTrack")
    assert "setGhostCar(false" not in body


def test_the_two_switches_are_two_keys():
    """K is which lap, G is whether it is drawn. They shared G, which is why the
    car could only be turned off from the settings sheet. P is left alone - it has
    always changed track, and that is the more common thing to do."""
    src = _game_src()
    assert "if (e.code === 'KeyK') setGhostMode(nextGhostMode());" in src
    assert "if (e.code === 'KeyG') setGhostCar(!S.showGhost);" in src
    assert "if (e.code === 'KeyP') toggleTracks();" in src


# --- the nameplate is the car's business, not the roster's -------------------

def test_a_rival_is_labelled_in_its_own_cars_colour():
    """`CarView.setLabel(text, color)` lets a caller override the plate, and
    `game.js` used to pass the roster's colour at both call sites. That is
    indistinguishable for almost everybody - the plate colour *is* the body
    colour - and wrong for the one car it matters on: a record holder's plate is
    the record green, so the only driver who had earned a green nameplate was the
    only one who could never show it.

    Pinned by reading the calls out of the file rather than by running them,
    because building a remote needs a renderer, a socket and a track - and what
    is being checked is that nobody passes a second argument.
    """
    src = open(GAME_JS).read()
    calls = re.findall(r"\.view\.setLabel\(([^)]*)\)", src)
    assert calls, "the remote label calls are gone from game.js"
    for c in calls:
        assert "," not in c or "plateColor" in c, (
            "setLabel(%s) overrides the car's own plate colour" % c)


# --- somebody else's lap is driven in somebody else's car --------------------

def test_watching_one_lap_keeps_its_owners_whole_car():
    """`/api/ghost` answers with the driver's whole car, and this dropped all of
    it but the body colour - so a lap you *watched* came up on stock wheels with
    no stripe and a matte finish, while the same lap *chased* came up right. Two
    ways of looking at one lap, disagreeing about whose car it was.
    """
    import json
    ctx = _ctx()
    ctx.eval("var got = null; function startReplay(cars) { got = cars; }")
    ctx.eval(_fn("watchLaps"))
    ctx.eval(_fn("startWatching"))
    ctx.eval("""
      startWatching([1, 2], 15, {who: 'ghosty', color: '#f2c94c',
        livery: {body: '#f2c94c', rim_style: 'mesh', livery: 'twin'}});
    """)
    car = json.loads(ctx.eval("JSON.stringify(got[0])"))
    assert car["livery"] == {"body": "#f2c94c", "rim_style": "mesh",
                             "livery": "twin"}, "the whole car, not just a colour"
    assert car["color"] == "#f2c94c"
    assert car["name"] == "ghosty"


def test_a_lap_with_no_livery_still_gets_a_car():
    """A guest's lap, or one from before the garage. `startReplay` reads a bare
    colour as a complete livery, so there is no branch to get wrong - but only if
    the undefined actually arrives rather than being turned into an object."""
    import json
    ctx = _ctx()
    ctx.eval("var got = null; function startReplay(cars) { got = cars; }")
    ctx.eval(_fn("watchLaps"))
    ctx.eval(_fn("startWatching"))
    ctx.eval("startWatching([1, 2], 15, {who: '?', color: '#9aa7b8'});")
    car = json.loads(ctx.eval("JSON.stringify(got[0])"))
    assert "livery" not in car or car["livery"] is None
    assert car["color"] == "#9aa7b8"


def test_two_laps_are_two_cars_and_the_link_names_both():
    """Compare: a second lap off the board rides beside the first, and the
    share link opens the pair."""
    import json
    ctx = _ctx()
    ctx.eval("var got = null, opt = null;"
             "function startReplay(cars, o) { got = cars; opt = o; }"
             "function lapLink(id, ms) { return '?watch=' + id; }")
    ctx.eval(_fn("watchLaps"))
    ctx.eval("watchLaps([{id: 7, who: 'a', ghost: [1, 2], hz: 15},"
             "           {id: 9, who: 'b', ghost: [3, 4], hz: 15}]);")
    assert json.loads(ctx.eval("JSON.stringify(got.map(c => c.name))")) == ["a", "b"]
    assert ctx.eval("opt.share") == "?watch=7&vs=9"
    assert ctx.eval("opt.laps.length") == 2


# The ghost *car*, which is not the ghost *switch* two sections up - that one owns
# the plain `GHOST_STUB` name, and taking it twice silently re-stubbed its tests.
GHOST_CAR_STUB = """
var S = {ghostView: null, ghostViewColor: null, ghostColor: null,
         ghostLivery: null, renderer: {scene: 'scene'}};
var GHOST_GREY = '#9aa7b8', GHOST_RATE = 15;
var built = [], disposed = 0;
function Ghost(frames, hz) { this.frames = frames; this.hz = hz; }
function lapTimeline() { return []; }
function CarView(scene, spec, opts) {
  built.push({spec: spec, ghost: !!(opts && opts.ghost)});
  this.dispose = () => { disposed++; };
}
"""


def _ghost_ctx():
    ctx = _ctx(GHOST_CAR_STUB)
    ctx.eval(_fn("useGhost"))
    ctx.eval(_fn("ghostView"))
    return ctx


def test_the_ghost_you_chase_is_built_from_the_whole_livery():
    """The other half of the same rule as `startWatching` above, and the half that
    was already right - pinned because nothing covered it, and because the two
    ways of looking at one lap have to agree about whose car it is."""
    import json
    ctx = _ghost_ctx()
    ctx.eval("""
      useGhost([1, 2], 15, '#f2c94c',
               {body: '#f2c94c', rim_style: 'mesh', livery: 'twin'});
      ghostView();
    """)
    built = json.loads(ctx.eval("JSON.stringify(built)"))
    assert len(built) == 1
    assert built[0]["spec"] == {"body": "#f2c94c", "rim_style": "mesh",
                               "livery": "twin"}
    assert built[0]["ghost"] is True, "and it is see-through, being a ghost"


def test_a_ghost_with_only_a_colour_is_still_a_car():
    """A guest's lap, or one from before the garage: `CarView` reads a bare colour
    as a complete livery, so there is no branch downstream."""
    import json
    ctx = _ghost_ctx()
    ctx.eval("useGhost([1, 2], 15, '#f2c94c', null); ghostView();")
    assert json.loads(ctx.eval("JSON.stringify(built[0].spec)")) == "#f2c94c"
    # And a lap with nobody attached at all falls back to the grey.
    ctx.eval("useGhost([1, 2], 15, null, null); ghostView();")
    assert json.loads(ctx.eval("JSON.stringify(built[1].spec)")) == "#9aa7b8"


def test_two_drivers_on_one_colour_do_not_share_a_ghost_car():
    """The rebuild is keyed on the whole livery, not the body colour. Keyed on the
    colour, the second of two people on the same paint with different wheels was
    handed the first one's car - and the key was right about the only thing it was
    checking."""
    same = "{body: '#f2c94c', rim_style: '%s'}"
    ctx = _ghost_ctx()
    ctx.eval("useGhost([1, 2], 15, '#f2c94c', %s); ghostView();" % (same % "mesh"))
    ctx.eval("useGhost([1, 2], 15, '#f2c94c', %s); ghostView();" % (same % "dish"))
    assert ctx.eval("built.length") == 2, "different wheels, different car"
    assert ctx.eval("disposed") == 1, "and the old one is disposed of, not leaked"
    # The same car twice is not rebuilt: a CarView bakes its livery into half a
    # dozen materials and some geometry, so this happens per ghost and not per frame.
    ctx.eval("ghostView(); ghostView();")
    assert ctx.eval("built.length") == 2


# --- the colour picker's own arithmetic --------------------------------------
# `garage.js` has no test coverage at all: it is a page, and the way it is checked
# is by looking at it. These two functions are the exception, because they are
# arithmetic rather than appearance - a hue that comes back three degrees off, or a
# hex that loses its leading zero, is invisible in a screenshot and permanent in
# somebody's saved car.

GARAGE_JS = os.path.join(os.path.dirname(__file__), "..", "static", "js",
                         "garage.js")


def _gfn(name):
    src = open(GARAGE_JS).read()
    m = re.search(r"^function %s\(.*?^\}" % re.escape(name), src, re.S | re.M)
    assert m, "%s is gone from garage.js, or is no longer a plain function" % name
    return m.group(0)


def _pick_ctx():
    ctx = jsrt.quickjs.Context()
    ctx.eval(_gfn("hexToHsv"))
    ctx.eval(_gfn("hsvToHex"))
    return ctx


@pytest.mark.parametrize("hex_", [
    "#000000", "#ffffff", "#808080",           # the greys, where hue is undefined
    "#ff0000", "#00ff00", "#0000ff",           # the primaries
    "#e8453c", "#3d8bfd", "#17bfa8", "#f2c94c",  # real body colours
    "#010203", "#0f0f0f",                      # near-black, where rounding bites
])
def test_a_colour_survives_the_round_trip(hex_):
    """Every swatch in the garage is a hex, and opening the picker on one turns it
    into hue/saturation/value and back. A round trip that is off by a bit turns
    "open the picker and close it again" into an edit."""
    ctx = _pick_ctx()
    got = ctx.eval("(function () { const k = hexToHsv('%s');"
                   " return hsvToHex(k.h, k.s, k.v); })()" % hex_)
    assert got == hex_


def test_a_hex_is_always_six_digits():
    """`toString(16)` drops leading zeros, so a dark colour comes out as `#102`
    without the pad - which is a valid CSS colour meaning something else entirely,
    and would be stored and sent to the server as one."""
    ctx = _pick_ctx()
    for h in range(0, 360, 37):
        got = ctx.eval("hsvToHex(%d, 0.9, 0.04)" % h)
        assert re.fullmatch(r"#[0-9a-f]{6}", got), got


def test_the_greys_keep_their_hue_while_you_drag_off_the_edge():
    """The reason the panel stores h/s/v rather than a hex. Saturation zero has no
    hue to read back - `hexToHsv('#ffffff').h` is 0, i.e. red - so a drag along the
    top of the square, where everything is white, would silently reset the hue to
    red on every move if the state round-tripped through a colour."""
    ctx = _pick_ctx()
    assert ctx.eval("hexToHsv('#ffffff').s") == 0
    assert ctx.eval("hexToHsv('#ffffff').h") == 0
    # Which is exactly why `S.pick` holds the three numbers: the value the user
    # chose is kept, not re-derived from what it currently looks like.
    assert ctx.eval("hsvToHex(210, 0, 1)") == "#ffffff"
    assert ctx.eval("hsvToHex(210, 1, 1)") == "#0080ff"


def test_hue_wraps_rather_than_clipping():
    """The hue strip is a ring drawn straight, so both ends are red and dragging
    past either of them has to keep working."""
    ctx = _pick_ctx()
    assert ctx.eval("hsvToHex(360, 1, 1)") == ctx.eval("hsvToHex(0, 1, 1)")
    assert ctx.eval("hsvToHex(-30, 1, 1)") == ctx.eval("hsvToHex(330, 1, 1)")


# --- the garage has a word for everything it offers --------------------------

def test_every_value_in_the_vocabulary_has_a_word_for_it():
    """`label()` falls back to the raw slug, so a value with no entry in `TITLE`
    renders as `chequers` or `shield` in lowercase, in a row of properly capitalised
    chips. It is not an error and it is not a crash - it just looks like a mistake,
    which is exactly the sort of thing an eye skips over. Two of them shipped that
    way inside an hour of each other.

    Read out of the two files rather than run, because `garage.js` needs a DOM, a
    renderer and a payload before it will do anything at all.
    """
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
    import garage
    src = open(GARAGE_JS).read()
    block = src[src.index("const TITLE = {"):]
    block = block[:block.index("};")]
    words = set(re.findall(r"(\w+):", block))
    for group in ("FINISHES", "LIVERIES", "RIM_STYLES", "BADGES", "MODELS", "LIGHTS", "TRAILS", "HATS"):
        for value in getattr(garage, group):
            assert value in words, "%s has no word in TITLE (%s)" % (value, group)


def test_no_word_is_left_over_for_something_nobody_offers():
    """The other direction, which is how `Chequers` sat in the map after the value
    was renamed: harmless, and a lie about what the garage has in it."""
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
    import garage
    src = open(GARAGE_JS).read()
    block = src[src.index("const TITLE = {"):]
    block = block[:block.index("};")]
    words = set(re.findall(r"(\w+):", block))
    known = set(garage.FINISHES) | set(garage.LIVERIES) | set(garage.RIM_STYLES) \
        | set(garage.BADGES) | set(garage.MODELS) | set(garage.LIGHTS) | set(garage.TRAILS) \
        | set(garage.HATS)
    assert not (words - known), "TITLE has words for %s" % sorted(words - known)


# --- every run counts, and no run counts twice ------------------------------
#
# `drive_time` and `distance` were written only by `/api/run`, which is posted when a
# lap finishes - so 83% of attempts on the live board counted for nothing and a whole
# evening in a room counted for nothing at all. `reportActivity` is the funnel that
# fixes it, and these rules are what stop it counting anything twice.


def test_a_run_is_never_banked_twice():
    """`run.counted` is the whole correctness of this. `/api/run` adds a finished
    lap's own time and distance, so an abandon path reporting the same run would make
    every lap worth double - the two routes are additive on the server (see
    `test_activity_does_not_count_a_finished_lap_twice`) and the client is the only
    thing standing between them."""
    body = _body("reportActivity")
    assert "run.counted" in body, "reportActivity does not guard on the flag"
    assert re.search(r"if \([^)]*run\.counted\)[^\n]*return", body), \
        "the flag is read but does not stop the report"
    assert "run.counted = true" in body, "the report does not claim the run"
    # And the board path claims it too, because /api/run is what banks that one.
    src = _game_src()
    assert re.search(r"run\.counted = true;\s*\n\s*try \{\s*\n\s*const r = await fetch\("
                     r"'/api/run'", src), \
        "the /api/run path does not claim the run before posting it"


def test_the_flag_is_cleared_where_a_run_begins():
    """In `Run.start`, which is the one place a new run starts - and not in `reset`
    alone, because `start` is what zeroes the time and distance being counted."""
    course_js = os.path.join(os.path.dirname(GAME_JS), "course.js")
    src = open(course_js).read()
    start = re.search(r"^  start\(nowMs\) \{.*?^  \}$", src, re.S | re.M)
    assert start, "Run.start moved"
    assert "this.counted = false" in start.group(0)


def test_every_way_a_run_ends_reports_it():
    """The three that end a run for good. Each reads the run *before* the thing that
    destroys it: `resetToStart` zeroes it, `loadTrack` replaces it wholesale."""
    reset = _body("resetToStart")
    assert reset.index("reportActivity") < reset.index("S.run.reset()"), \
        "resetToStart reports after clearing the run, so it reports zero"
    load = _body("loadTrack")
    assert "reportActivity" in load and "opts.switched" in load
    assert load.index("reportActivity") < load.index("S.run = new Run("), \
        "loadTrack reports after replacing the run"
    assert "pagehide" in _game_src()


def test_a_room_lap_is_reported_even_though_it_is_not_a_record():
    """A room lap never reaches `/api/run` - `countsForTheBoard()` sends it back - so
    without this an evening of racing is nought minutes and nought kilometres. It is
    the one *finished* lap that reports through `/api/activity`."""
    src = _game_src()
    gate = re.search(r"if \(!countsForTheBoard\(\)\) \{(.*?)\n  \}", src, re.S)
    assert gate, "the room-lap branch in onFinish moved"
    assert "reportActivity" in gate.group(1)


def test_holding_the_page_open_does_not_bank_a_running_lap():
    """Only `pagehide` may bank a run. `visibilitychange` and `blur` both fire on an
    ordinary alt-tab mid-lap, which people come back from - and a banked run that
    then finishes is banked again by `/api/run`. `pagehide` means the document is
    really going, and a back/forward-cache restore is caught by `pageshow`.

    This used to forbid a `visibilitychange` listener outright, which was the rule
    and the only use of the event in the same sentence. It has a second, unrelated
    use now: a hidden tab stops getting frames and goes on getting audio, so it is
    what tells the sound to fade (`Sound.sleep`). So the check is what it always
    meant - **neither handler reports a run** - rather than which events exist.
    """
    src = _game_src()
    assert re.search(r"addEventListener\('pageshow'", src), \
        "nothing catches a page restored from cache with a banked run"
    # Whatever these two are for, they are not for banking a lap that is still
    # being driven. Bodies, not mentions: `visibilitychange` is also *named* in the
    # comment above `pagehide` explaining why the run is not reported there.
    for ev in ("visibilitychange", "blur"):
        for h in re.finditer(r"addEventListener\(\s*'%s', \(\) => \{(.*?)\n  \}\);"
                             % ev, src, re.S):
            assert "reportActivity" not in h.group(1), \
                "%s banks runs that may still be running" % ev
    # And the one that does report is still the one that means the page is going.
    assert re.search(r"addEventListener\('pagehide', \(\) => reportActivity", src)


# --- a track switch that fails must not leave the page behind ---------------

SWITCH_STUB = """
var log = [];
var CFG = {mode: 'room'};
var S = {track: {slug: 'sunrise'}, switching: null};
// No timers in QuickJS: record the callbacks and `fire()` runs them, which is
// the clock running out - the whole point here is what happens *after* a
// failure, and every step of that is on a timer.
var timers = [];
function setTimeout(fn, ms) { timers.push(fn); return timers.length; }
function fire() { var t = timers.slice(); timers = []; t.forEach(f => f && f()); }
function say(text) { log.push('say:' + text); return text; }
// The give-up path talks in the ordinary grey toast now - the red pill is for
// being disconnected and a retried track switch is not that.
function toast(text) { log.push('toast:' + text); }
var location = { reload: () => log.push('reload') };
// The switch itself: fails as many times as the test says, then works. Plain
// rather than async, because the `await` is stripped when the function is
// lifted - what is under test is the recovery, not the promise.
var fails = 0;
function switchTrack(slug) {
  log.push('try:' + slug);
  if (fails > 0) { fails--; return false; }
  S.track = {slug: slug};
  return true;
}
"""


def _switch_ctx(fails):
    ctx = jsrt.quickjs.Context()
    ctx.eval(SWITCH_STUB)
    ctx.eval("fails = %d;" % fails)
    ctx.eval(_fn("applyTrackChange").replace("async function", "function")
             .replace("await ", ""))
    return ctx


def test_a_track_switch_that_blinks_is_tried_again():
    """One failed fetch is a blink, and the room has already moved."""
    ctx = _switch_ctx(1)
    ctx.eval("applyTrackChange('spa');")
    ctx.eval("fire();")                      # the retry's timer
    assert json.loads(ctx.eval("JSON.stringify(log)")) == ["try:spa", "try:spa"]
    assert ctx.eval("S.track.slug") == "spa"
    assert ctx.eval("S.switching") is None, "the poses are still held back"


def test_a_track_switch_that_will_not_come_reloads_the_page():
    """**The worst outcome is sitting on the old track and saying nothing.**
    That is what used to happen: the room races on a ribbon this page is not
    on, every pose is measured against the wrong one, and the only way out was
    somebody reloading by hand."""
    ctx = _switch_ctx(9)
    ctx.eval("applyTrackChange('spa');")
    ctx.eval("fire();")                      # the retry
    ctx.eval("fire();")                      # and the reload it gives up to
    log = json.loads(ctx.eval("JSON.stringify(log)"))
    assert log[:2] == ["try:spa", "try:spa"], log
    assert "reload" in log, "gave up and left the page behind"
    assert any(e.startswith("toast:") for e in log), "reloaded with no word why"
    assert not [e for e in log if e.startswith("say:")], \
        "used the disconnected pill to talk about a track"


def test_a_track_change_to_the_track_you_are_on_does_nothing():
    ctx = _switch_ctx(0)
    ctx.eval("applyTrackChange('sunrise');")
    assert json.loads(ctx.eval("JSON.stringify(log)")) == []
    assert ctx.eval("S.switching") is None


# --- the gap on the board is a time, not a distance -------------------------

def test_the_standings_gap_is_read_in_seconds():
    """Metres are the wrong unit for the question. Five hundred of them is
    nothing down Big Red and half a race on Shroom Street; a second is a second
    on every track, and it is what you are actually trying to know."""
    ctx = _ctx()
    ctx.eval("var GAP_FLOOR = 12;")
    ctx.eval(_fn("gapLabel"))
    leader = "{s: 1000, self: false, speed: 50}"
    # 50 units back at 50 u/s is one second.
    assert ctx.eval("gapLabel(%s, {s: 950, self: false, speed: 50})" % leader) == "-1.00"
    # Under ten seconds keeps its hundredths; over it does not need them.
    assert ctx.eval("gapLabel(%s, {s: 500, self: false, speed: 50})" % leader) == "-10.0"
    # A car that has stopped reads off the floor rather than off infinity.
    assert ctx.eval("gapLabel(%s, {s: 880, self: false, speed: 0})" % leader) == "-10.0"
    # Level with the leader says nothing at all, and neither does leading.
    assert ctx.eval("gapLabel(%s, {s: 1000, self: false, speed: 50})" % leader) == ""
    assert ctx.eval("gapLabel({s: 10, self: true, speed: 9}, {s: 10, self: true, speed: 9})") == ""


def test_a_finished_car_is_not_something_to_be_behind():
    """After the flag a finisher keeps rolling and its `prog` keeps climbing,
    so a gap measured to it grew a little every second - which is what made
    the board look broken once the first car was home. Gaps are to the leader
    still *on the road*, the leader on the road shows its time to the flag,
    and when nobody is driving there are none."""
    ctx = _ctx()
    ctx.eval("var GAP_FLOOR = 12;")
    ctx.eval("var S = {run: {_finS: 1500, laps: 1}, course: {total: 2000}};")
    ctx.eval("function fmt(ms) { return 'T' + ms; }")
    ctx.eval("function esc(s) { return s; }")
    ctx.eval("var rows = []; var el = {set innerHTML(v) { rows.push(v); }};")
    ctx.eval("function $(id) { return el; }")
    ctx.eval(_fn("gapLabel"))
    ctx.eval(_fn("renderStandings"))
    ctx.eval("""renderStandings([
      {name: 'done', color: '#fff', ms: 61000, s: 9999, speed: 0},
      {name: 'lead', color: '#fff', ms: null, s: 1000, speed: 50},
      {name: 'back', color: '#fff', ms: null, s: 900, speed: 50, self: true},
    ]);""")
    html = ctx.eval("rows[0]")
    assert "T61000" in html, "the finisher lost its time"
    assert "-2.00" in html, "the gap is not to the leader on the road"
    assert "-10.0" in html, "the leader on the road does not show its time to the flag"
    ctx.eval("rows.length = 0;")
    ctx.eval("""renderStandings([
      {name: 'a', color: '#fff', ms: 61000, s: 1, speed: 0},
      {name: 'b', color: '#fff', ms: 62000, s: 1, speed: 0},
    ]);""")
    assert "-" not in ctx.eval("rows[0]").replace("st-", ""), "gaps with nobody driving"


# --- once you are across the line, R and T are not for you ------------------

FINISHED_STUB = """
var calls = [];
var S = {started: true, watch: null, raceMode: true, raceDone: true,
         saveActive: -1, car: {requestRespawn: () => calls.push('respawn')}};
function resetToStart() { calls.push('reset'); }
function toast(t) { calls.push('toast:' + t); }
function countsForTheBoard() { return !!S.board; }
function updatePracticeTag() { calls.push('tag'); }
function restartCostsARace() { return false; }
function armRestart() { return true; }
function disarmRestart() {}
function watchSeek() {}
function watchLastCheckpoint() {}
function savesEnabled() { return false; }
"""


def test_r_and_t_do_nothing_once_your_race_is_run():
    """And say nothing: a refusal with a message is an instruction to try
    again, and the honest reply to "restart" from a driver who has already
    finished is that the key is not for this any more."""
    ctx = jsrt.quickjs.Context()
    ctx.eval(FINISHED_STUB)
    for fn in ("raceIsRun", "restartRun", "backToCheckpoint"):
        ctx.eval(_fn(fn))
    ctx.eval("restartRun(); backToCheckpoint();")
    assert json.loads(ctx.eval("JSON.stringify(calls)")) == []
    # Still driving, in the same race: both work exactly as before.
    ctx.eval("S.raceDone = false; restartRun(); backToCheckpoint();")
    assert json.loads(ctx.eval("JSON.stringify(calls)")) == \
        ["reset", "toast:Restart", "respawn"]
    # And practice is untouched, which is where R is how you go again.
    ctx.eval("calls.length = 0; S.raceMode = false; S.raceDone = true;")
    ctx.eval("restartRun(); backToCheckpoint();")
    assert json.loads(ctx.eval("JSON.stringify(calls)")) == \
        ["reset", "toast:Restart", "respawn"]


# --- being hit smokes the car for a moment ----------------------------------
#
# The hit itself is four lines with no logic in them. What can go wrong here is
# the trail that follows it: it has to stop on its own, and it has to stop early
# when the car is put back on the road, or a car that fell off comes back from
# its respawn still smoking.

SMOKE_STUB = """
var puffs = [];
Math.random = () => 0.9;              // every frame a puff, so it can be counted
var THREE = {Vector3: function (x, y, z) { this.x = x; this.y = y; this.z = z; }};
var v3 = () => ({addScaledVector: function () { return this; }, clone: function () { return this; }});
var S = {hitSmoke: 1.4,
         car: {respawnIn: 0, pos: v3(), fwd: v3(), up: v3()},
         renderer: {smoke: (p, v, kind) => puffs.push(kind)}};
"""


def _smoke_frames(n, setup=SMOKE_STUB, dt=0.1):
    ctx = _ctx(setup)
    ctx.eval(_fn("hitSmoke"))
    ctx.eval(_fn("soot"))
    ctx.eval("for (var i = 0; i < %d; i++) hitSmoke(%r);" % (n, dt))
    return (json.loads(ctx.eval("JSON.stringify(puffs)")),
            json.loads(ctx.eval("JSON.stringify(S.hitSmoke)")))


def test_a_hit_car_smokes_and_then_stops():
    puffs, left = _smoke_frames(40)
    assert left == 0
    # 1.4s of it at 0.1 a frame, and it is `soot` rather than `smoke` - the
    # pale one is additive and a dark additive particle is nothing at all.
    assert len(puffs) == 14 and set(puffs) == {"soot"}


def test_a_rival_who_was_hit_smokes_too():
    """You see the smoke off the car your shell caught, not only your own."""
    setup = SMOKE_STUB.replace("var S = {hitSmoke: 1.4,", """var S = {hitSmoke: 0,
         remotes: new Map([["b", {hitSmoke: 0.45, pos: v3(), fwd: v3(), up: v3(),
                                  view: {group: {visible: true}}}]]),""")
    puffs, _ = _smoke_frames(10, setup)
    assert len(puffs) == 5 and set(puffs) == {"soot"}


def test_a_respawn_puts_a_clean_car_back():
    puffs, left = _smoke_frames(5, SMOKE_STUB.replace("respawnIn: 0", "respawnIn: 1.2"))
    assert puffs == [] and left == 0


def _hold(n, setup=SMOKE_STUB, dt=0.1):
    ctx = _ctx(setup.replace("var S = {hitSmoke: 1.4,", "var S = {hitSmoke: 1.4, hitHold: 1.0,"))
    ctx.eval(_fn("hitSmoke"))
    ctx.eval(_fn("soot"))
    ctx.eval("for (var i = 0; i < %d; i++) hitSmoke(%r);" % (n, dt))
    return json.loads(ctx.eval("JSON.stringify(S.hitHold)"))


def test_the_camera_is_handed_back_on_its_own():
    """The frame is held for the tumble and no longer. It runs off the same
    call the smoke does, so there is one clock for the whole of a hit - a hold
    that outlived its own timer would be a camera that never came back."""
    assert _hold(5) == pytest.approx(0.5)
    assert _hold(20) == 0


def test_a_respawn_hands_it_back_at_once():
    assert _hold(1, SMOKE_STUB.replace("respawnIn: 0", "respawnIn: 1.2")) == 0


# --- coming back to a race that is still running ----------------------------

RESUME_STUB = """
var S = {raceMode: false, raceDone: true, raceT0: null, cdT0: null,
         standings: null, clockOffset: 0, started: false, resumeAt: null};
function serverNow() { return 1000000; }
var performance = {now: () => 500};
"""


def _resume_ctx():
    ctx = _ctx(RESUME_STUB)
    ctx.eval(_fn("resumeRace"))
    return ctx


def test_a_reload_mid_race_comes_back_into_the_race():
    """The whole server side exists to make a reload cost nothing - `_drop`
    marks the car `gone` rather than deleting it, `LOST_GRACE_MS` holds its
    place, `on_join_room` clears the mark - and the browser then came back with
    `racePhase` 'racing' and `raceMode` false, which is the gap every rule that
    reads both together fell into: no contact, no items, no lap clock and so no
    finish, and `R` restarting on one press instead of asking twice."""
    ctx = _resume_ctx()
    assert ctx.eval(
        "resumeRace({in_race: true, race: {phase: 'racing', t0: 1000000, "
        "finish: [{pid: 'p1', ms: 60000}]}})") is True
    assert ctx.eval("S.raceMode") is True
    assert ctx.eval("S.raceDone") is False
    assert ctx.eval("S.raceT0") is not None
    assert ctx.eval("S.standings.length") == 1


def test_the_restored_clock_is_the_green_light_and_not_now():
    """The time this browser spent away belongs in the lap: what is lost is
    lost, and what is not lost is the race. `t0` thirty seconds behind
    `serverNow` has to land thirty seconds behind `performance.now`."""
    ctx = _resume_ctx()
    ctx.eval("resumeRace({in_race: true, race: {phase: 'racing', t0: 970000}})")
    assert ctx.eval("S.raceT0") == 500 - 30000


def test_a_reload_keeps_where_it_had_got_to():
    ctx = _resume_ctx()
    ctx.eval("resumeRace({in_race: true, lap_at: {lap: 1, cp: 3}, "
             "race: {phase: 'racing', t0: 1000000}})")
    assert ctx.eval("S.resumeAt && S.resumeAt.lap") == 1


def test_a_blip_mid_race_leaves_nothing_for_the_next_race():
    """A socket reconnect with the run already going used to park its lap here,
    and nothing applies it until the next green light - so the next race began
    a lap in and said Finished after two of three."""
    ctx = _resume_ctx()
    ctx.eval("S.started = true; resumeRace({in_race: true, lap_at: {lap: 1, cp: 3}, "
             "race: {phase: 'racing', t0: 1000000}})")
    assert ctx.eval("S.resumeAt") is None


@pytest.mark.parametrize("payload", [
    # Somebody who walked in after the lights: driving, but not in the race and
    # not in the standings, so a race clock and a set of items would be a race
    # they are not scored in.
    "{in_race: false, race: {phase: 'racing', t0: 1000000}}",
    # A room that is not racing at all.
    "{in_race: false, race: {phase: 'free', t0: null}}",
    # And a hello from a server too old to answer the question.
    "{race: {phase: 'racing', t0: 1000000}}",
])
def test_nobody_else_is_handed_a_race(payload):
    ctx = _resume_ctx()
    assert ctx.eval("resumeRace(%s)" % payload) is False
    assert ctx.eval("S.raceMode") is False


# --- the lap readout: when it is up, and what it says ------------------------
# Three rules, and the last two are what was asked for: it is the race's lap
# count or nothing, it is not up on a one-lap race (which is then the HUD every
# point-to-point track has always had), and it is not up outside the race
# itself - not the lights, not practice, not the results sheet.

HUD_STUB = """
var wrote = {}, els = {};
function $(id) {
  return els[id] || (els[id] = {id: id, style: {}, textContent: '', className: '',
                                classList: {toggle: function () {}},
                                innerHTML: ''});
}
function renderStandings() {}
function drawMinimap() {}
function ordinal(n) { return n + 'th'; }
function liveOrder() { return [{self: true}]; }
function raceIsRun() { return !!(S.raceMode && S.raceDone); }
var S = {run: {nextCp: 1, cps: [1, 2, 3], laps: 1, lap: 0, wrongWay: false},
         raceMode: true, racePhase: 'racing', remotes: {size: 0},
         previewOrder: null, previewPhase: null, standings: []};
"""


def _lap_readout(laps, lap=0, phase="racing"):
    ctx = jsrt.quickjs.Context()
    ctx.eval(HUD_STUB)
    ctx.eval(_fn("setText"))
    ctx.eval(_fn("hud"))
    ctx.eval(_fn("flashLap"))
    ctx.eval("function updateSpec() {}")
    ctx.eval("S.run.laps = %d; S.run.lap = %d; S.racePhase = %s; hud(0);"
             % (laps, lap, json.dumps(phase)))
    return (ctx.eval("$('lapNum').style.display"),
            ctx.eval("$('lapNum').textContent"))


def test_one_lap_is_the_hud_every_other_track_has():
    """Set the stepper to 1 and there is nothing extra on the screen at all.

    A `LAP 1/1` that never changes is a line to read for no reason, and the
    whole of what a one-lap race is is the race Drive has always had.
    """
    assert _lap_readout(1)[0] == "none"


def test_the_lap_readout_counts_from_one():
    """`Run.lap` is 0-based and the driver is on the one after it, which is what
    a lap board says."""
    assert _lap_readout(3, lap=0) == ("", "LAP 1/3")
    assert _lap_readout(3, lap=2) == ("", "LAP 3/3")


def test_the_lap_readout_is_only_up_during_the_race():
    """It is driven off `Run.laps`, which `applyPhase` sets to the race's count
    while the race is running and to one everywhere else - so the counter is not
    up over the lights, in practice, in qualifying or on the results sheet."""
    src = open(GAME_JS).read()
    m = re.search(r"S\.run\.laps = .*?;", src)
    assert m, "applyPhase no longer decides the run's lap count"
    line = m.group(0)
    assert "S.raceMode" in line and "S.racePhase === 'racing'" in line, line
    assert ": 1" in line, "it has to fall back to one lap, or practice counts laps"


def test_the_finish_banner_comes_down_when_the_car_is_yours_again():
    """FINISH! and "waiting for others" are up for exactly as long as the
    autopilot has the car. `hud` takes them down every frame that is not true,
    so no way out of a race - results, reset, abort, track change - can leave
    the banner standing over a car you are driving again."""
    ctx = jsrt.quickjs.Context()
    ctx.eval(HUD_STUB)
    ctx.eval(_fn("setText"))
    ctx.eval(_fn("hud"))
    ctx.eval(_fn("flashLap"))
    ctx.eval("function updateSpec() {}")
    ctx.eval("$('finishBanner').style.display = ''; S.raceDone = true; hud(0);")
    assert ctx.eval("$('finishBanner').style.display") == ""
    ctx.eval("S.raceMode = false; hud(0);")
    assert ctx.eval("$('finishBanner').style.display") == "none"


# --- after the flag: the autopilot -------------------------------------------
# Across the line in a race the car follows the road at a cruise, stopping only
# where a point-to-point road runs out, and nothing you press reaches it. The course here is a straight road down -Z, the
# way the car faces, so every answer is about sign and nothing else.

AUTO_STUB = """
function v(x, y, z) { return {x: x, y: y, z: z,
  dot: function (o) { return this.x * o.x + this.y * o.y + this.z * o.z; }}; }
var input = {throttle: 0, brake: 0, steer: 0, handbrake: false};
var T = {MAX_SPEED: 50};
var S = {track: {closed: false},
         car: {pos: v(0, 0, 0), fwd: v(0, 0, -1), right: v(1, 0, 0),
               vel: v(0, 0, 0), speed: 0},
         course: {total: 100, line: [0, 0],
                  locate: function (p) { return {s: Math.max(0, Math.min(100, -p.z))}; },
                  pointAtS: function (s) { return [S.bend || 0, 0, -s]; },
                  tangent: function () { return [0, 0, -1]; }}};
"""


def _autopilot(setup=""):
    src = open(GAME_JS).read()
    consts = re.findall(r"^const AUTO_\w+ = .*$", src, re.M)
    assert len(consts) == 3, "the autopilot's constants have moved"
    ctx = jsrt.quickjs.Context()
    ctx.eval(AUTO_STUB)
    ctx.eval("\n".join(consts))
    ctx.eval(_fn("autopilot"))
    ctx.eval(setup)
    return json.loads(ctx.eval("JSON.stringify(autopilot())"))


def test_the_autopilot_brakes_a_car_down_to_its_cruise():
    got = _autopilot("S.car.vel = v(0, 0, -45); S.car.speed = 45;")
    assert got["brake"] > 0 and got["throttle"] == 0 and not got["handbrake"]


def test_the_autopilot_drives_on_at_a_cruise():
    """It used to brake from the line and park, which reads as no autopilot."""
    got = _autopilot("S.car.vel = v(0, 0, -10); S.car.speed = 10;")
    assert got["throttle"] > 0 and got["brake"] == 0
    assert _autopilot()["throttle"] > 0, "would not pull away from a standstill"


def test_the_autopilot_stops_where_the_road_does_rather_than_reversing():
    """Holding the brake at a standstill is reverse, so a car stopped at the
    end of a point-to-point road gets nothing pressed at all."""
    got = _autopilot("S.car.pos = v(0, 0, -104);")
    assert got["brake"] == 0 and got["throttle"] == 0


def test_the_autopilot_holds_a_car_rolling_backwards():
    got = _autopilot("S.car.vel = v(0, 0, 5); S.car.speed = 5;")
    assert got["throttle"] > 0 and got["brake"] == 0


def test_the_autopilot_steers_towards_the_road():
    """Positive steer is right (`Car.step` spins by `-steer`)."""
    assert _autopilot("S.bend = 6; S.car.speed = 20;")["steer"] > 0
    assert _autopilot("S.bend = -6; S.car.speed = 20;")["steer"] < 0
    assert _autopilot("S.car.speed = 20;")["steer"] == 0


def test_the_autopilot_drives_on_past_the_end_of_a_point_to_point_road():
    """The centreline stops at the finish. Past it, the aim point has to carry
    on along the road rather than be the end of the line - which is behind the
    car, and would swing it round to drive back through the finish."""
    got = _autopilot("S.car.pos = v(0, 0, -104); S.car.speed = 20;"
                     "S.car.vel = v(0, 0, -20);")
    assert abs(got["steer"]) < 1e-9
    assert got["brake"] > 0


LAPS_STUB = """
var LAPS_MAX = 10;
var S = {track: {closed: true}, settings: {laps: 3}};
"""


def _race_laps(closed=True, laps=3):
    ctx = jsrt.quickjs.Context()
    ctx.eval(LAPS_STUB)
    ctx.eval(_fn("raceLaps"))
    ctx.eval("S.track.closed = %s; S.settings.laps = %s;"
             % (json.dumps(closed), json.dumps(laps)))
    return ctx.eval("raceLaps()")


def test_the_lap_count_is_one_on_a_track_that_is_not_a_circuit():
    """The same two questions in the same order as `_race_laps` on the server,
    which they have to agree about or the HUD counts to a number the finish
    never arrives at. A point-to-point track has no lap to do twice, and the
    host may well have left the stepper at three on the circuit they came from.
    """
    assert _race_laps(closed=False, laps=5) == 1
    assert _race_laps(closed=True, laps=5) == 5
    for bad in (0, -3, 999, "x", None):
        got = _race_laps(closed=True, laps=bad)
        assert 1 <= got <= 10, (bad, got)


# --- the grid has road under it ---------------------------------------------

#: The field this pool is built to line up. Matches `MAX_ROOM` (12) on
#: purpose: the room's ceiling is a decision about a room and the road is poured
#: once, so the cheap thing is to pour enough that raising the ceiling is a
#: one-line change rather than a re-survey of twenty-one tracks.
GRID_CARS = 12


def _grid_depth(cars=GRID_CARS):
    """How far behind the start gate the back of the field sits, per game.js.

    Asked of `placeOnGrid` rather than restated here, because the whole point is
    that the road and the layout cannot drift apart: the stagger is four numbers
    in one expression and the day one of them moves, this has to move with it.
    """
    return max(-_place(-1, slot, others=cars)[2] for slot in range(cars))


@pytest.mark.parametrize("slug", [t["slug"] for t in tracks_mod.TRACKS])
def test_the_grid_has_road_under_every_car(slug):
    """A full field lines up *behind* the line, so there has to be road there.

    `Builder.start` used to lay `STATION * 2` twice over - fourteen units -
    behind the start gate, and the fourth row of the grid is already past that:
    every car from row four back was placed in mid-air, fell, and respawned
    into the race it was supposed to be starting. A closed circuit has a whole
    lap behind its line and needs nothing; a point-to-point track has whatever
    `start` laid for it.
    """
    track = tracks_mod.get(slug)
    line = track["line"]
    gate = next(g for g in track["gates"] if g["kind"] == "start")
    have = sum(math.dist(line[i]["p"], line[i + 1]["p"])
               for i in range(gate["si"]))
    if track["closed"]:
        return                      # its grid is the road it finishes on
    # Plus the car itself: the slot is where the middle of it goes.
    want = _grid_depth() + T.CAR_LEN / 2
    assert have >= want, (
        "%s: %.1f units of road behind the start line, and a grid of %d cars "
        "needs %.1f. Lengthen `pre` in Builder.start." % (slug, have, GRID_CARS, want))


# --- across the line, the camera goes to somebody still racing ---------------

SPEC_STUB = """
var done = false, order = [];
function raceIsRun() { return done; }
function liveOrder() { return order; }
var els = {};
function $(id) { return els[id] || (els[id] = {style: {}, textContent: '', disabled: false}); }
var S = {spec: null, specLost: 0, run: {laps: 3}, course: {total: 1000},
         remotes: new Map([['a', {name: 'A', color: '#f00', prog: 1500}],
                           ['b', {name: 'B', color: '#0f0', prog: 900}]])};
"""


def _spec():
    ctx = _ctx(SPEC_STUB)
    ctx.eval("var SPEC_HOLD_MS = 2500;")
    for name in ("racersLeft", "cycleSpec", "updateSpec"):
        ctx.eval(_fn(name))
    ctx.eval("""order = [{pid: 'me', self: true, ms: 60000},
                         {pid: 'a', ms: null}, {pid: 'b', ms: null}];""")
    return ctx


def test_nobody_is_watched_until_you_are_across_the_line():
    ctx = _spec()
    ctx.eval("updateSpec(0)")
    assert ctx.eval("S.spec") is None
    assert ctx.eval("$('finWatch').style.visibility") == "hidden"


def test_across_the_line_the_camera_stays_on_you_until_you_switch():
    ctx = _spec()
    ctx.eval("order[0].name = 'Me'; order[0].color = '#00f'; done = true; updateSpec(0)")
    assert ctx.eval("S.spec") is None, "the camera left you without being asked"
    assert ctx.eval("$('finWatch').style.visibility") == "", "nothing to switch with"
    assert ctx.eval("$('specName').textContent") == "Me"
    assert ctx.eval("$('specInfo').textContent") == "P1 · Finished"
    ctx.eval("cycleSpec(1)")
    assert ctx.eval("S.spec") == "a"
    ctx.eval("updateSpec(1)")
    assert ctx.eval("$('specInfo').textContent") == "P2 · Lap 2/3"
    ctx.eval("cycleSpec(1)")
    assert ctx.eval("S.spec") == "b"
    ctx.eval("cycleSpec(1)")
    assert ctx.eval("S.spec") is None, "does not come back round to you"
    ctx.eval("cycleSpec(-1)")
    assert ctx.eval("S.spec") == "b"


def test_a_watched_car_that_finishes_is_held_for_the_line_then_the_next_is_picked():
    ctx = _spec()
    ctx.eval("done = true; updateSpec(0); cycleSpec(1); updateSpec(0)")
    ctx.eval("order[1].ms = 61000; updateSpec(100)")
    assert ctx.eval("S.spec") == "a", "cut away before it crossed the line"
    assert "Finished" in ctx.eval("$('specInfo').textContent")
    ctx.eval("updateSpec(100 + SPEC_HOLD_MS)")
    assert ctx.eval("S.spec") == "b"
    ctx.eval("order[2].ms = 62000; updateSpec(10000); updateSpec(20000)")
    assert ctx.eval("S.spec") is None, "nobody left, and still not your own car"
    assert ctx.eval("$('finWatch').style.visibility") == "hidden"


def test_the_unlock_popup_names_things_what_the_garage_calls_them():
    """The pop-up's words are a copy on the server of `TITLE`, so a car renamed
    in the garage and not here would be announced under its old name."""
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
    import garage
    src = open(GARAGE_JS).read()
    block = src[src.index("const TITLE = {"):]
    block = block[:block.index("};")]
    title = dict(re.findall(r"(\w+): '([^']*)'", block))
    for gate, g in garage.GATES.items():
        assert garage.UNLOCK_NAME[gate] == title[g["value"]], gate
        assert g["slot"] in garage.UNLOCK_KIND, gate


def test_todays_daily_keeps_its_own_ghost_setting():
    """Other ghosts are sealed on today's daily, so a `wr` chosen everywhere else
    means no ghost there - it has its own setting, defaulting to your best lap,
    and choosing on it leaves the everywhere-else one alone."""
    ctx = _pref_ctx({"mode": "solo", "loggedIn": False, "prefs": None,
                     "cards": [{"slug": "daily-9", "today": True},
                               {"slug": "daily-8", "today": False}]})
    ctx.eval("store['drive.ghost'] = 'wr';")
    assert ctx.eval("storedGhostMode('daily-9')") == "me"
    assert ctx.eval("storedGhostMode('daily-8')") == "wr"
    assert ctx.eval("storedGhostMode('sunrise')") == "wr"
    ctx.eval("rememberPref(ghostKey('daily-9'), 'off');")
    assert ctx.eval("storedGhostMode('daily-9')") == "off"
    assert ctx.eval("storedGhostMode('sunrise')") == "wr"


def test_a_ghost_never_blends_across_a_respawn():
    """A sample landing on the frame a fall puts the car back was a pose halfway
    to the gate, and the server refused the lap as a teleport."""
    import json
    import quickjs
    src = open(os.path.join(os.path.dirname(GAME_JS), "course.js")).read()
    at = src.index("  _recordGhost(")
    body = src[at:src.index("\n  }\n", at) + 4]
    ctx = quickjs.Context()
    ctx.eval("const GHOST_HZ = 15, RESPAWN_BIT = 4; class R { %s }" % body)
    out = json.loads(ctx.eval("""
      const r = new R(), q = {x: 0, y: 0, z: 0, w: 1};
      Object.assign(r, {ghost: [], _ghostN: 1, time: 60, _prevPose: null});
      r._recordGhost({x: 0, y: -40, z: 0}, q, 4, 0); r.time = 76;
      r._recordGhost({x: 90, y: 0, z: 0}, q, 0, 0); JSON.stringify(r.ghost)"""))
    assert [f[:3] + [f[7]] for f in out] == [[0, -40, 0, 4]]
