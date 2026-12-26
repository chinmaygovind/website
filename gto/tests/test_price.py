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
import subprocess
import sys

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
            assert m.priced_by == "model"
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
