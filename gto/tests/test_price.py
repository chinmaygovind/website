"""The native pricer against the Python it was written from, and its answers
against sums that can be done by hand.

``solver/src/price.h`` plays the engine's rules and the bots' strategies in C++.
Both exist in Python already and the Python is what is actually dealt, so a
drift between them would price a game nobody is playing, silently and to two
decimal places. Every rule it has is therefore checked against the original
here, by asking it (``gtoprice probe``) and by replaying whole hands it dealt
itself (``gtoprice deal``) through ``engine.Hand``.
"""

import json
import os
import random
import shutil
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))

import bots                                                    # noqa: E402
import engine                                                  # noqa: E402
import equity as eq                                            # noqa: E402
import native                                                  # noqa: E402
import price                                                   # noqa: E402
import priced_share                                            # noqa: E402
import review                                                  # noqa: E402
import rollout                                                 # noqa: E402
import spots                                                   # noqa: E402
import table as table_module                                   # noqa: E402
from cards import card_str, hole_class, parse                  # noqa: E402

pytestmark = pytest.mark.skipif(not native.available(),
                                reason="no gtoprice for this machine")


def text(cards):
    return "".join(card_str(c) for c in cards)


def a_table(seed=5, seats=6):
    """A table with one hand folded through, so there is a deal to describe."""
    t = priced_share.new_table(random.Random(seed), seats=seats)
    t.new_hand()
    while not t.hand.complete:
        t.hero_act({"action": "fold"} if t.hand.call_amount(0) > 0
                   else {"action": "check"})
    for name, bot in t.bots.items():     # as they were at the deal
        bot.tilt = t.opened["tilt"].get(name, 0.0)
    return t


def ask(command, request):
    done = subprocess.run([native.binary(), command], input=request.encode(),
                          capture_output=True, timeout=120)
    assert done.returncode == 0, done.stderr.decode()
    return done.stdout.decode().splitlines()


def hands_with(want, n=60, seed=3):
    """Finished hands whose decisions satisfy ``want``. Copies, because the
    dealing goes on with the table they came from."""
    return [table_module.Table.from_dict(t.to_dict())
            for t, _ in priced_share.play(n, seed) if want(t)]


def priced(t):
    """Every price, roughly: enough to look at, a tenth of the work."""
    return price.price_hand(t, boards=60, walk=0.05)


# ------------------------------------------------- the same bots


def test_the_bots_answer_a_bet_the_same_way():
    t, rng = a_table(), random.Random(11)
    head, asks, want = spots.table_request(t), [], []
    for _ in range(400):
        i = rng.randrange(1, 6)
        deck = rng.sample(range(52), 7)
        n = rng.choice([3, 4, 5])
        street = {3: "flop", 4: "turn", 5: "river"}[n]
        pot = rng.randrange(50, 3000)
        call = rng.randrange(5, pot)
        opps, pos = rng.randrange(1, 4), rng.random() < 0.5
        asks.append("ask post %d %d %d %d %d %d 0 %s %s" % (
            i, call, pot, opps, n - 2, pos, text(deck[:n]), text(deck[5:])))
        want.append(rollout.response(t.bots[t.seat_names[i]], deck[5:], deck[:n],
                                     call, pot, opps, pos, street)[:3])
    got = [[float(x) for x in line.split()] for line in
           ask("probe", head + "\n".join(asks) + "\n")]
    for a, g, w in zip(asks, got, want):
        assert (g[0], g[1], g[2] + g[3]) == pytest.approx(w, abs=2e-5), a


def test_the_bots_bet_as_often_when_checked_to():
    t, rng = a_table(), random.Random(12)
    head, asks, want, n = spots.table_request(t), [], [], 3000
    for _ in range(25):
        i = rng.randrange(1, 6)
        deck = rng.sample(range(52), 7)
        k = rng.choice([3, 4, 5])
        street = {3: "flop", 4: "turn", 5: "river"}[k]
        pot, opps = rng.randrange(50, 900), rng.randrange(1, 4)
        pos, ag = rng.random() < 0.5, rng.random() < 0.5
        asks.append("ask post %d 0 %d %d %d %d %d %s %s" % (
            i, pot, opps, k - 2, pos, ag, text(deck[:k]), text(deck[5:])))
        bot = t.bots[t.seat_names[i]]
        want.append(sum(bot.postflop_action(deck[5:], deck[:k], 0, pot, 4000, opps,
                                            pos, ag, street)[0] == "bet"
                        for _ in range(n)) / n)
    got = [[float(x) for x in line.split()] for line in
           ask("probe", head + "\n".join(asks) + "\n")]
    for a, g, w in zip(asks, got, want):
        assert g[2] + g[3] == pytest.approx(w, abs=0.045), a


def test_the_bots_enter_and_raise_the_same_hands():
    t, rng = a_table(), random.Random(13)
    depth = {n: t.opened["stacks"][n] / t.bb for n in t.seat_names}
    head, asks, want = spots.table_request(t), [], []
    streaks = t.opened["streaks"]
    for _ in range(300):
        i = rng.randrange(1, 6)
        name = t.seat_names[i]
        bot, pos = t.bots[name], t.positions[i]
        other = rng.choice([p for p in t.positions.values() if p != pos])
        node = rng.choice([("rfi",), ("vs_rfi", other), ("vs_3bet", other)])
        limpers = rng.randrange(0, 3) if node == ("rfi",) else 0
        if limpers:
            node = ("limped",)
        entrants = rng.randrange(0, 4)
        hole = rng.sample(range(52), 2)
        cls = hole_class(hole)
        played = bot.preflop_range(node if not limpers else ("rfi",), pos, 6, depth[name], limpers, entrants)
        asks.append("ask pre %d %s %d %d %s" % (i, ":".join(node), limpers,
                                                entrants, text(hole)))
        enter = played.weight(cls)
        streak = streaks.get(name, 0)
        if streak >= 2:
            enter = min(1.0, enter * (1.0 + 0.10 * min(streak, 4)))
        want.append((enter, bot._raise_share(node, played, cls,
                                             node[0] in ("rfi", "limped"))))
    got = [[float(x) for x in line.split()] for line in
           ask("probe", head + "\n".join(asks) + "\n")]
    for a, g, w in zip(asks, got, want):
        assert g[0] == pytest.approx(w[0], abs=2e-4), a
        if w[0] > 0:
            assert g[1] == pytest.approx(w[1], abs=2e-4), a


@pytest.mark.parametrize("depths", [None, [900, 260, 5000, 700, 1300, 400],
                                    [5000, 333, 1001, 90, 615, 47]])
def test_hands_it_deals_are_legal_and_pay_the_same_in_the_real_engine(depths):
    """Short stacks as well as deep ones, because side pots, bets nobody could
    match and the odd cent of a split only happen there."""
    t = a_table()
    for name, chips in zip(t.seat_names, depths or []):
        t.opened["stacks"][name] = chips
    t.opened["streaks"] = {n: 0 for n in t.names}
    head = "\n".join(x for x in spots.table_request(t).splitlines()
                     if not x.startswith(("act", "hole", "board")))
    h, win, lose = t.hand, *spots.stakes(t)
    stacks = [t.opened["stacks"][n] for n in t.seat_names]
    blind = [0] * 6
    blind[(h.button + 1) % 6], blind[(h.button + 2) % 6] = h.sb, h.bb
    for line in ask("deal", head + "\nset hands 700\nset seed 4\n"):
        r = json.loads(line)
        seq = [c for x in r["holes"] for c in parse(x)] + parse(r["board"])
        rest = [c for c in range(52) if c not in seq]
        e = engine.Hand.deal(list(zip(t.seat_names, stacks)), h.button, h.sb, h.bb,
                             deck=rest + seq[::-1])
        for seat, kind, to in r["acts"]:
            assert e.to_act == seat
            assert kind in {a["action"] for a in e.legal_actions()}
            e.apply({"action": kind, "to": to})
        assert e.complete
        top = max(e.payouts.values())
        sole = [n for n in e.payouts if top - e.payouts[n] < len(e.seats)]
        bonus = 0 if len(sole) > 1 else win if sole[0] == t.hero else -lose[sole[0]]
        net = e.seats[0].stack - stacks[0] + blind[0]
        assert net + bonus == pytest.approx(r["won"], abs=0.02)


# ------------------------------------------------- the prices


def test_every_decision_gets_a_number_and_a_label():
    hands = hands_with(lambda t: any(d.action for d in t.decisions), n=25)
    assert hands
    for t in hands:
        marks = review.review_hand(t, hand=priced(t))
        for m in marks:
            assert m.ev_bb is not None and m.best_bb is not None, m
            assert m.verdict != "unpriced"
            assert m.priced_by in ("model", "chart")
            assert m.best_bb >= m.ev_bb - 1e-9
            assert {x.confidence for x in m.lines} <= set(review.CONFIDENCE_TEXT)
            assert "\u00b7" not in json.dumps(m.to_dict(), ensure_ascii=False)


def test_folding_is_zero():
    for t in hands_with(lambda t: any(d.action == "fold" for d in t.decisions), 20):
        for m in priced(t).models:
            for x in m.moves:
                if x.kind == "fold":
                    assert x.ev == 0 and x.se == 0


def test_a_river_call_is_the_sum_you_can_do_by_hand():
    """Nothing follows a river call that closes the action, so its worth is the
    showdown and nothing else."""
    hands = hands_with(lambda t: any(
        d.street == "river" and d.to_call > 0 and d.opponents == 1
        and d.to_call < d.stack for d in t.decisions), n=250)
    seen = 0
    for t in hands:
        hand = priced(t)
        win, lose = spots.stakes(t)
        ds = [d for d in t.decisions if d.action is not None]
        for d, m in zip(ds, hand.models):
            if d.street != "river" or d.to_call <= 0 or d.opponents != 1:
                continue
            foe = t.seat_names[m.foes[0]["seat"]]
            e = m.foes[0]["equity"]
            call = next(x for x in m.moves if x.kind == "call")
            # Folding costs the other seat's bounty for certain, so against
            # folding that part is won back whenever the hero wins.
            want = e * (d.pot + win + lose[foe]) - (1 - e) * d.to_call
            assert call.ev * t.bb == pytest.approx(want, abs=1.5)
            seen += 1
    assert seen >= 3


def test_the_best_line_beats_the_stated_policy():
    """The same spot by both methods: the walk that maximises may not come out
    behind the deal-it-out one that follows a rule."""
    checked = 0
    for t in hands_with(lambda t: any(d.street == "turn" and d.opponents == 1
                                      for d in t.decisions), n=80)[:4]:
        req = spots.table_request(t)
        walked = native.run("table", req, 60)["decisions"]
        dealt = native.run("table", req + "set best 0\nset time 3\n", 60)["decisions"]
        for a, b in zip(walked, dealt):
            if a["street"] != 2 or a["method"] != "best":
                continue
            assert b["method"] == "play"
            top = lambda r: max(m[3] for m in r["moves"])
            err = max(m[4] for m in b["moves"])
            assert top(a) >= top(b) - 4 * err - 0.02 * a["pot"]
            checked += 1
    assert checked


def test_calling_an_all_in_is_the_sum_you_can_do_by_hand():
    """One player left, all in, cards to come: a call is worth the equity printed
    beside it and nothing else. Hands of his that a later card made impossible used to
    be counted as coin flips, which pulled every such price towards an even chance."""
    seen, off, enough = {"preflop": 0, "later": 0}, [], 12
    for seed in range(3000):
        if min(seen.values()) >= enough:
            break
        t = priced_share.new_table(random.Random(seed), seats=6)
        for name in t.names:
            if name != t.hero:
                t.stacks[name] = 200 if seed % 2 else 300
        t.new_hand()
        while not t.hand.complete:
            legal = {a["action"]: a for a in t.hand.legal_actions()}
            if seed % 2 and "raise" in legal and t.hand.current_bet <= 63:
                t.hero_act({"action": "raise", "to": max(100, legal["raise"]["min"])})
            else:
                t.hero_act({"action": "check" if "check" in legal else "call"})
        spot = [(i, d) for i, d in enumerate(x for x in t.decisions if x.action)
                if d.street != "river" and 25 < d.to_call < d.stack and d.opponents == 1
                and all(s["stack"] == 0 for s in d.seats_at
                        if s["in_hand"] and s["name"] != t.hero)
                and seen["preflop" if d.street == "preflop" else "later"] < enough]
        if not spot:
            continue
        win, lose = spots.stakes(t)
        got = native.run("table", spots.table_request(t) + "set best 0\n", 60)
        for i, d in spot:
            one = got["decisions"][i]
            foe, = one["foes"]
            call = next(m for m in one["moves"] if m[0] == "call")
            e, extra = foe["equity"], win + lose[t.seat_names[foe["seat"]]]
            want = e * (d.pot + extra) - (1 - e) * d.to_call
            off.append(((call[3] - want) / (d.pot + d.to_call), e))
            assert abs(call[3] - want) <= 4 * call[4] + 0.01 * (d.pot + d.to_call), (seed, d)
            seen["preflop" if d.street == "preflop" else "later"] += 1
    assert min(seen.values()) >= enough, seen
    # Together they would show a lean that hides inside the error of each: `lean` is
    # the share of the way every price was moved towards an even chance.
    lean = sum(x * (0.5 - e) for x, e in off) / sum((0.5 - e) ** 2 for _x, e in off)
    assert abs(lean) < 0.04, lean


def _side_pot_spot(seed):
    """The river, somebody already all in for less, one more with chips, and the hero
    may bet. ``(table, which decision)`` or ``None``."""
    t = priced_share.new_table(random.Random(seed), seats=6)
    for i, name in enumerate(x for x in t.names if x != t.hero):
        if i % 2 == 0:
            t.stacks[name] = 60
    t.new_hand()
    while not t.hand.complete:
        legal = {a["action"]: a for a in t.hand.legal_actions()}
        if t.hand.street == "flop" and "bet" in legal:
            lo, hi = legal["bet"]["min"], legal["bet"]["max"]
            t.hero_act({"action": "bet", "to": min(hi, max(lo, 400))})
        elif (t.hand.street == "preflop" and "raise" in legal
              and t.hand.current_bet < 100):
            t.hero_act({"action": "raise", "to": max(100, legal["raise"]["min"])})
        else:
            t.hero_act({"action": "check" if "check" in legal else "call"})
    for i, d in enumerate(x for x in t.decisions if x.action):
        foes = [s for s in d.seats_at if s["in_hand"] and s["name"] != t.hero]
        if (d.street == "river" and not d.to_call and len(foes) == 2
                and sum(s["stack"] == 0 for s in foes) == 1):
            return t, i
    return None


def test_the_bounty_goes_to_whoever_takes_the_most_and_not_to_the_best_hand():
    """A hand that beats nobody, betting into a side pot bigger than the main one.
    When the player with chips folds, the one all in wins the main pot and the hero
    wins more than he does, so the streak is the hero's (`Table._settle`). It was
    given to whoever won the showdown, and such a bet was told it won nothing."""
    seen = 0
    for seed in (125, 291, 425):
        spot = _side_pot_spot(seed)
        if spot is None:
            continue
        t, i = spot
        lines = spots.table_request(t).splitlines()
        share = {}
        for worth in (0, 100000):
            text = "\n".join("win %d" % worth if x.startswith("win ")
                             else x.rsplit(" ", 1)[0] + " 0" if x.startswith("seat ")
                             else x for x in lines)
            one = native.run("table", text + "\nset best 0\n", 60)["decisions"][i]
            share[worth] = {(m[0], m[1]): m[3] for m in one["moves"]}
        if one["equity"] > 0.01:
            continue
        # What the streak adds, over what it is worth, is how often it is won.
        best = max((share[100000][m] - share[0][m]) / 100000
                   for m in share[0] if m[0] == "bet")
        assert best > 0.5, (seed, best)
        seen += 1
    assert seen >= 2


def _called_down(seed, streets=("preflop",)):
    """A dealt hand where the hero calls on ``streets`` and folds to a bet after."""
    t = priced_share.new_table(random.Random(seed), seats=6)
    t.new_hand()
    while not t.hand.complete:
        owed = t.hand.call_amount(0)
        t.hero_act({"action": "check" if owed <= 0 else "call"
                    if t.hand.street in streets and owed <= 200 else "fold"})
    return t


def _flops(answer, method):
    return [d for d in answer["decisions"] if d["street"] == 1 and d["method"] == method]


@pytest.mark.parametrize("seed", [46, 192, 318, 338, 442, 556])
def test_a_flop_is_walked_whole_and_a_sampled_one_owns_its_error(seed):
    """Every one of the 47 x 46 ways it can end, so there is no error to state. These
    hands were once 17 to 88bb wrong with a tenth of a blind stated. Where there is no
    time for all of them the ones drawn say how far out they may be."""
    req = spots.table_request(_called_down(seed))
    whole = _flops(native.run("table", req, 60), "best")
    rough = _flops(native.run("table", req + "set walk 0\n", 60), "best")
    assert whole
    for a, b in zip(whole, rough):
        assert a["trials"] == 47 * 46 and b["trials"] == 36
        for x, y in zip(a["moves"], b["moves"]):
            assert x[4] == 0
            assert abs(x[3] - y[3]) <= 5 * y[4] + 0.05 * a["pot"], (x, y)


def test_the_suits_a_hand_is_dealt_in_do_not_matter():
    """The walk counts cards nobody can tell apart once. Renaming the suits of the
    whole hand changes which those are and may not change an answer."""
    seen = 0
    for seed in (192, 338, 556):
        req = spots.table_request(_called_down(seed))
        want = _flops(native.run("table", req, 60), "best")
        for to in ("dhsc", "hscd"):
            other = "\n".join(
                x if not x.startswith(("hole", "board")) else x.split(" ")[0] + " " + "".join(
                    to["cdhs".index(c)] if k % 2 else c
                    for k, c in enumerate(x.split(" ")[1]))
                for x in req.splitlines()) + "\n"
            for a, b in zip(want, _flops(native.run("table", other, 60), "best")):
                for x, y in zip(a["moves"], b["moves"]):
                    assert x[3] == pytest.approx(y[3], abs=0.02)
                    seen += 1
    assert seen > 20


@pytest.mark.parametrize("seed", [25, 27, 62, 88])
def test_a_dealt_out_price_repeats_within_its_error(seed):
    """Several people left, dealt again with other dice. The hero's own equity on the
    board in front of him used to be one rough guess behind every deal, and these
    hands came back 6 to 8 stated errors apart."""
    req = (spots.table_request(_called_down(seed, ("preflop", "flop")))
           + "set boards 1200\nset time 5\nset walk 0\n")
    runs = [native.run("table", req + f"set seed {k}\n", 60)["decisions"] for k in (1, 2, 3)]
    seen = 0
    for one, two in ((0, 1), (0, 2), (1, 2)):
        for a, b in zip(runs[one], runs[two]):
            if a["method"] != "play" or a["street"] == 0:
                continue
            for x, y in zip(a["moves"], b["moves"]):
                assert abs(x[3] - y[3]) <= 4.5 * (x[4] ** 2 + y[4] ** 2) ** 0.5 + 0.01
                seen += 1
    assert seen


def test_an_old_local_build_does_not_win(tmp_path, monkeypatch):
    old, new = tmp_path / "old", tmp_path / "new"
    for i, f in enumerate((old, new)):
        f.write_text("#!/bin/sh\necho gtoprice\n")
        f.chmod(0o755)
        os.utime(f, (1000 + i, 1000 + i))
    monkeypatch.delenv("GTO_SOLVER_BIN", raising=False)
    monkeypatch.setattr(native, "PLACES", (str(old), str(new)))
    assert native.binary() == str(new)
    new.unlink()
    assert native.binary() == str(old)


def test_deals_that_all_collide_are_an_answer_and_not_a_crash():
    """``price.questions`` asks for one board, only to have the ranges."""
    req = spots.table_request(_called_down(72, ("preflop", "flop")))
    assert native.run("table", req + "set boards 1\nset walk 0\n", 60)


# ------------------------------------------------- the solver


def test_a_solved_river_reads_back():
    found = 0
    for t in hands_with(lambda t: any(s.street == "river" and s.decisions
                                      for s in spots.heads_up_streets(t)), n=80)[:3]:
        hand = priced(t)
        price.solve_hand(t, hand, seconds=2, mb=200)
        for m in review.review_hand(t, hand=hand):
            if m.priced_by != "solved":
                continue
            found += 1
            line = next(x for x in m.lines if x.confidence == "solved")
            for said in ("Accuracy", "Bet sizes it was offered", "Ranges"):
                assert said in line.note
    assert found


def test_the_best_hand_is_worth_the_pot_whatever_it_does():
    """Quads on the river: there is no option that is worth less than what is
    already in the middle."""
    spot = ("board AsKd7c7d2h\npot 100\nstack 200\noop 77,AKs,QJs\n"
            "ip AA,KK,QQ,T9s\n")
    lines = spot.splitlines() + ["river.oop.bet 75", "river.ip.bet 75", "river.oop.raise a",
              "river.ip.raise a", "add_allin 1.5", "raise_cap 3"]
    req = ("\n".join(lines) + "\n---\nask\nhero 0 7h7s\ndo check 0\ntime 1\n"
           "mb 100\ntarget 0.1\n")
    got = native.run("solve", req, 30)
    assert got["exploit_pct"] < 0.5
    step = got["steps"][0]
    for (_mine, ev) in step["hand"]:
        assert ev >= 99


def test_an_option_is_never_worth_less_than_playing_it_and_giving_up():
    """Checking costs nothing, so no hand can lose by it. It used to come out
    worth less, because an option a hand never takes was valued by whatever it
    happened to be doing after it when it gave it up."""
    seen = 0
    for t in hands_with(lambda t: any(s.decisions for s in spots.heads_up_streets(t)),
                        n=80)[:5]:
        hand = priced(t)
        price.solve_hand(t, hand, seconds=2, mb=200)
        for s in hand.solved:
            if s is None:
                continue
            for r in s.rows:
                if r["kind"] == "check":
                    assert r["ev"] > -0.02 * s.pot_bb - 0.05
                    seen += 1
    assert seen


def test_only_one_solve_at_a_time():
    with native.one_at_a_time() as mine:
        assert mine
        with native.one_at_a_time(wait=0.1) as other:
            assert not other


# ------------------------------------------------- without it


def test_without_the_binary_hands_are_marked_the_old_way(monkeypatch):
    monkeypatch.setenv("GTO_SOLVER_BIN", "/nonexistent")
    assert not native.available()
    t = hands_with(lambda t: any(d.action for d in t.decisions), n=5)[0]
    assert price.price_hand(t) is None
    marks = review.review_hand(t, rng=random.Random(1), iters=300)
    assert marks and all(m.priced_by is None for m in marks)


def test_the_committed_binary_is_built_from_these_sources():
    here = os.path.join(os.path.dirname(__file__), "..", "solver")
    if not os.path.exists(os.path.join(here, "bin")):
        pytest.skip("no release binary in this checkout")
    done = subprocess.run(["sh", os.path.join(here, "build.sh"), "check"],
                          capture_output=True)
    assert done.returncode == 0, done.stdout.decode()


def test_the_hero_is_never_told_who_is_who():
    """The hero's reading of the table is one ordinary player in every seat."""
    t = a_table()
    while not t.hand.complete:
        t.hero_act({"action": "fold"})
    lines = spots.table_request(t).splitlines()
    typ = {l.split(None, 2)[1]: l.split(None, 2)[2] for l in lines
           if l.startswith("typ ")}
    bot = {l.split(None, 2)[1]: l.split(None, 2)[2] for l in lines
           if l.startswith("bot ")}
    assert set(typ) == set(bot) and len(typ) == 5
    # Everything but the opening width, which goes by seat, is the same man.
    assert len({tuple(x.split()[:9]) for x in typ.values()}) == 1
    assert len(set(bot.values())) == 5


# --------------------------------------------- the size that was really bet


def _river(to, stack=600, pot=5000, bb=25):
    """A river with ``pot`` in it where the first of two players bet ``to``."""
    class T:
        hero, seat_names, bounty_on = "you", ["you", "him"], False
        opened = {"streaks": {}}
    T.bb = bb
    T.hand = engine.Hand()
    T.hand.board, T.hand.button = parse("KdQd7h4s2c"), 1
    T.hand.seats = [engine.Seat("you", stack, 0), engine.Seat("him", stack, 1)]
    T.hand.seats[0].hole = parse("7s7d")
    st = spots.Street("river", 1, pot, stack, [0, 0],
                      [(0, "bet", to), (1, "call", to)], [0])
    return T, st


@pytest.mark.parametrize("to", [25, 50, 130, 420, 560, 599, 600])
def test_the_size_that_was_bet_is_the_size_that_is_valued(to):
    """A bet of a hundredth of the pot used to come back as all in, with all in's
    value, because anything that left less than a sixth of the pot behind was
    taken for a shove. With a short stack that is every bet there is."""
    t, st = _river(to)
    request, _ = spots.solve_request(t, st, ("77,AK,QJ,65", "KQ,KJ,AQ,T9,88"), 0.5, 100)
    got = native.run("solve", request, 30)
    step = got["steps"][0]
    kind, there, _f = step["actions"][step["took"]]
    assert step["off"] == 0 and there == to
    assert kind == ("allin" if to == st.stack else "bet")


def test_no_size_anybody_uses_is_missing_from_the_tree():
    """Odd sizes from both sides, short stacks and deep, as they come up."""
    rng, steps = random.Random(5), 0
    for buyin in (400, 1200, 5000):
        t = priced_share.new_table(rng, buyin)
        for _ in range(40):
            if t.needs_rebuy():
                t = priced_share.new_table(rng, buyin)
            t.new_hand()
            while not t.hand.complete:
                can = {a["action"]: a for a in t.hand.legal_actions()}
                kind = next((k for k in ("bet", "raise") if k in can), None)
                if kind and t.hand.street != "preflop" and rng.random() < .6:
                    lo, hi = can[kind]["min"], can[kind]["max"]
                    t.hero_act({"action": kind, "to": rng.choice(
                        [lo, hi, rng.randint(lo, hi), max(lo, hi - 30)])})
                else:
                    t.hero_act({"action": next(k for k in ("check", "call", "fold")
                                               if k in can)})
            for st in spots.heads_up_streets(t):
                if st.street != "river":
                    continue
                request, _ = spots.solve_request(t, st, ("22+,A2+,KT+", "22+,A2+,K9+"),
                                                 0.05, 150)
                got = native.run("solve", request, 30)
                for s, (_seat, _kind, _to) in zip(got["steps"], st.actions):
                    assert s["off"] == 0, (st.actions, st.pot, st.stack, s)
                    steps += 1
    assert steps > 40


def _answer(st, off_at, bb):
    """What the solver prints, with step ``off_at`` twenty big blinds adrift."""
    step = lambda k, seat, kind, to: dict(
        {"player": seat, "took": 0, "off": 20 * bb if k == off_at else 0,
         "actions": [[kind, to, 1.0]]}, **({"hand": [[1.0, 0.0]]} if seat == 0 else {}))
    return {"tree": 0, "exploit_pct": 0.1, "iters": 9, "mb": 5, "seconds": 0.1,
            "ranges": ["AA", "KK"],
            "steps": [step(k, *a) for k, a in enumerate(st.actions)]}


@pytest.mark.parametrize("off_at, kept", [(None, [0, 1, 2]), (0, []), (1, [0]), (2, [0])])
def test_a_different_bet_ends_the_solution_there(monkeypatch, off_at, kept):
    """His size or yours. What the solver says about a hand that went another way
    is not an estimate of this one, and neither is any street after it."""
    t, _ = _river(100)
    flop = spots.Street("flop", 1, 500, 4000, [0, 0],
                        [(0, "check", 0), (1, "bet", 300), (0, "call", 300)], [0, 2])
    turn = spots.Street("turn", 1, 1100, 3700, [0, 0], [(0, "check", 0), (1, "check", 0)],
                        [0])
    asked_for = []
    t.decisions = [type("D", (), {"street": s, "action": "x"}) for s in
                   ("flop", "flop", "turn")]
    hand = price.Hand([None] * 3, {"streets": [
        {"street": 1, "ranges": {"1": "KK"}}, {"street": 2, "ranges": {"1": "KK"}}]})
    monkeypatch.setattr(spots, "hero_range", lambda table: ("AA", "yours"))
    monkeypatch.setattr(spots, "solve_request", lambda table, st, *a, **k: (
        asked_for.append(st) or "", ["flop.oop.bet 50\n"]))
    monkeypatch.setattr(native, "run", lambda *a, **k: _answer(
        asked_for[-1], off_at if asked_for[-1] is flop else None, t.bb))
    any_ = price._solve_streets(t, hand, [flop, turn], 1, 100, lambda: None)
    assert [i for i, s in enumerate(hand.solved) if s] == kept
    assert any_ == bool(kept)
    for i in range(3):
        assert (hand.refused[i] is None) == (i in kept)
    assert (turn in asked_for) == (off_at is None)


def test_how_far_is_too_far():
    assert spots.strayed(60, 500, 25)
    assert not spots.strayed(49, 500, 25)       # within a tenth of the size
    assert not spots.strayed(12, 50, 25)        # within half a big blind
    assert not spots.strayed(0, 0, 25)


JS = r"""
const fs = require("fs");
global.window = global; global.matchMedia = () => ({ matches: false });
Object.defineProperty(global, "navigator", { value: { hardwareConcurrency: 2, deviceMemory: 4 }, configurable: true });
const up = (n, to, child) => ({ name: n, to, child });
// check, he bets, hero acts; then the turn
const TREE = [
  { kind: "act", player: 0, actions: [up("check", 0, 1)] },
  { kind: "act", player: 1, actions: [up("check", 0, 3), up("bet", 200, 2)] },
  { kind: "act", player: 0, actions: [up("fold", 0, 4), up("call", 200, 3)] },
  { kind: "chance", runout: false }, { kind: "fold" }];
let opened = 0;
global.Solve = class {
  constructor() { this.hands = [Int32Array.from([51, 50, 0]), Int32Array.from([47, 46, 0])]; }
  async open() { opened++; return { info: this.info = { bytes: 1000 } }; }
  async hold() {} close() {} node(i) { return TREE[i]; }
  solve() { this.on.point({ pct: 0.1, secs: 1 }); setTimeout(() => this.on.done({}), 5); }
  async look(id) { const na = TREE[id].actions.length; return { na, reach: [[1], [1]], freq: Array(na).fill(1 / na), aev: Array(na).fill(1), ev: [[1], [1]] }; }
};
eval(fs.readFileSync(process.argv[2], "utf8") + ";global.G = window.GTO_SOLVE");
const HIS = +process.argv[3];
const q = (street, line, decisions) => ({ street, spots: ["x"], hero: 0, line, decisions, assumed: "", menus: [""], hole: "AsAh", fold: 0, pot: 100, bb: 25 });
global.fetch = async () => ({ ok: true, json: async () => ({ streets: [
  q("flop", [["check", 0], ["bet", HIS], ["call", HIS]], [0, 1]), q("turn", [["check", 0]], [2])] }) });
const drawn = [];
G.run("t", [{}, {}, {}], () => true, () => {}, i => drawn.push(i)).then(() => console.log(JSON.stringify({ drawn, opened })));
"""


@pytest.mark.skipif(not shutil.which("node"), reason="no node to run the page's script")
@pytest.mark.parametrize("his, drawn, solves", [(200, [0, 1, 2], 2), (210, [0, 1, 2], 2),
                                                (800, [0], 1)])
def test_the_browser_stops_at_the_same_place(tmp_path, his, drawn, solves):
    script = tmp_path / "run.js"
    script.write_text(JS)
    page = os.path.join(os.path.dirname(__file__), "..", "static", "js", "solve.js")
    done = subprocess.run(["node", str(script), page, str(his)], capture_output=True,
                          text=True, timeout=30)
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == {"drawn": drawn, "opened": solves}


# --------------------------------------------------------------- memory


def _peak_mb(request):
    """``(answer, the most memory the process ever had, in MB)``.

    Read from ``VmHWM`` as it runs. ``ru_maxrss`` will not do: across an exec it
    keeps the peak of whoever forked, which here is pytest.
    """
    p = subprocess.Popen([native.binary(), "solve"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, text=True)
    p.stdin.write(request)
    p.stdin.close()
    peak = 0
    while p.poll() is None:
        with open("/proc/%d/status" % p.pid) as f:
            peak = max([peak] + [int(x.split()[1]) * 1024 / 1e6
                                 for x in f if x.startswith("VmHWM")])
        time.sleep(0.002)
    assert p.returncode == 0 and peak
    return json.loads(p.stdout.read()), peak


@pytest.mark.parametrize("mb", [40, 90, 150])
def test_the_memory_limit_is_on_the_process(mb):
    """300 was the limit and 354 was the peak, because only the solver's tables
    were counted and each of fifty boards rounded its share up to a huge page."""
    lines = ["pot 300", "stack 4000", "add_allin 1.5", "force_allin 0.15",
             "oop 22+,A2+,K9+,QT+,JT,T9s,98s", "ip 22+,A2+,K8+,Q9+,J9+,T8+,98,87s"]
    spots_ = []
    for board, menu, cap in (("Kd9s4h", "33,75", 3), ("Kd9s4h", "75", 1),
                             ("Kd9s4h7c", "33,75", 3), ("Kd9s4h7c", "75", 1)):
        spots_.append("\n".join(["board " + board] + lines + ["raise_cap %d" % cap] + [
            "%s.%s.bet %s" % (s, p, menu) for s in ("flop", "turn", "river")
            for p in ("oop", "ip")]) + "\n---\n")
    got, peak = _peak_mb("".join(spots_) + "ask\nhero 0 AsAh\ndo check 0\ntime 30\n"
                         "target 50\nmb %d\n" % mb)
    assert peak <= mb, (got, peak)
    assert not got.get("too_big")


def test_too_little_memory_is_an_answer_and_not_a_crash():
    t, st = _river(130)
    request, _ = spots.solve_request(t, st, ("77,AK", "KQ,KJ"), 0.5, 3)
    got = native.run("solve", request, 30)
    assert got["too_big"] and not got["slow"]


def test_a_solver_killed_for_memory_does_not_stop_the_site():
    """systemd's default is to stop every process of a service when one is."""
    unit = os.path.join(os.path.dirname(__file__), "..", "..", "deploy", "gto.service")
    if not os.path.exists(unit):
        pytest.skip("this checkout has only gto/ in it")
    with open(unit) as f:
        assert "\nOOMPolicy=continue\n" in f.read()
