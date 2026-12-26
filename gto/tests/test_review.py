"""The marking, which is the part this whole thing exists for.

These tests are less about the prose than about two properties the review has
to have if somebody is going to learn from it:

**Nothing may be labelled better than it is.** Every line carries a confidence,
every confidence has to be one of the five, and a chart line may never claim
``solver`` for a spot no solver covers.

**A verdict has to follow from its numbers.** Folding a hand that is a profit
against these ranges is an error; taking a line the chart mostly does is not;
and a call the chart folds but this table pays off is an *exploit*, not a
mistake - which is the distinction the file was written for.
"""

import os
import random
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bounty
import ranges
import review
from cards import parse
from table import Decision


def decision(hole, **kw):
    """A decision with sane defaults, so each test states only what it means."""
    base = dict(
        street="preflop",
        position="CO",
        node=("rfi",),
        hole=parse(hole),
        board=[],
        pot=75,
        to_call=25,
        stack=5000,
        legal=["fold", "call", "raise"],
        opponents=1,
        seats=6,
        depth_bb=200.0,
        streak=0,
        in_position=True,
        opponents_in=[],
        action="call",
        amount=25,
    )
    base.update(kw)
    return Decision(**base)


def opponent(name="Ronit", position="UTG", action="raise", text="TT+,AQs+,AKo"):
    return {"name": name, "position": position, "action": action,
            "range": ranges.parse_range(text)}


def marks(r):
    return {line.label: line for line in r.lines}


# ------------------------------------------------------------ labelling


def _open(to, bb=25):
    return [{"street": "preflop", "action": "raise", "to": int(to * bb)}]


def _own_game(**kw):
    """A hand of the published charts' own game: six players, 100bb, half a small
    blind, no bounty. ``kw`` takes it somewhere else."""
    bounty_on = kw.pop("bounty_on", False)
    base = dict(depth_bb=100.0, sb_chips=12, actions_before=[])
    d = decision(kw.pop("hole", "AsAh"), **{**base, **kw})
    return review.review_decision(d, bounty_on=bounty_on)


@pytest.mark.parametrize("change, said", [
    (dict(seats=5), "five players"), (dict(sb_chips=25), "equal blinds"),
    (dict(bounty_on=True), "the bounty on"), (dict(depth_bb=200.0), "a stack of 200bb"),
    (dict(depth_bb=60.0), "a stack of 60bb"),
    (dict(node=("vs_rfi", "UTG"), actions_before=_open(4)), "an open to 4.0bb"),
    (dict(sb_chips=None), "equal blinds")])
@pytest.mark.parametrize("action", ["raise", "fold", "call"])
def test_a_chart_is_equilibrium_only_for_its_own_game(change, said, action):
    kw = dict(change)
    own = {k: v for k, v in dict(node=kw.get("node", ("rfi",)), position="CO",
                                 actions_before=_open(2.5) if "node" in kw else []).items()}
    r = _own_game(action=action, **own)
    line = marks(r)["Equilibrium"]
    assert line.confidence == "solver" and "Published chart" not in marks(r)

    r = _own_game(action=action, **{**own, **kw})
    line = marks(r)["Published chart"]
    assert "quilibrium" not in r.headline and "Equilibrium" not in marks(r)
    assert line.confidence in ("derived", "heuristic")
    text = line.to_dict()
    assert "quilibrium" not in text["confidence_text"] + text["text"] + (text["note"] or "")
    assert text["note"].count("is for six players") == 1 and said in text["note"]


def test_a_chart_nobody_published_is_not_called_published():
    r = _own_game(position="SB", action="raise", sb_chips=25)
    assert "The hand-set chart" in r.headline and "ublished" not in r.headline
    assert "Chart set by hand" in marks(r)


def test_a_half_blind_table_gets_the_charts_made_for_one():
    """An equal small blind never folds when it is folded to. Half of one does."""
    r = _own_game(position="SB", action="fold", hole="7s2h")
    assert "No chart covers this spot" in marks(r)["Published chart"].text
    wide = [c for c in ranges.CLASSES
            if ranges.lookup(("rfi",), "CO", equal_blinds=True).freqs(c).get("raise", 0)
            > ranges.lookup(("rfi",), "CO", equal_blinds=False).freqs(c).get("raise", 0) + .5]
    hole = next(a + "s" + b + ("s" if k == "s" else "h") for a, b, k in
                (x + "o" if len(x) == 2 else x for x in wide))
    assert _own_game(hole=hole, action="raise").verdict == "error"
    assert _own_game(hole=hole, action="raise", sb_chips=25).verdict == "correct"


def test_not_at_all_is_not_said_beside_a_frequency():
    line = "With {} here it plays"
    for c in ranges.CLASSES:
        chart = ranges.lookup(("vs_rfi", "UTG"), "BTN", equal_blinds=False)
        f = chart.freqs(c)
        for did, act in (("fold", "fold"), ("call", "call"), ("raise", "3bet")):
            hole = c[0] + "s" + c[1] + ("s" if c.endswith("s") else "h")
            r = _own_game(hole=hole, node=("vs_rfi", "UTG"), position="BTN", action=did,
                          actions_before=_open(2.5))
            if " at all" in r.headline or " never " in r.headline.replace("almost never", ""):
                assert f.get(act, 0) < .005, (line.format(c), r.headline)


def test_every_confidence_is_one_of_the_five():
    """The scheme is worthless if a sixth label can leak in unnoticed."""
    rng = random.Random(1)
    for d in [
        decision("AsAd", action="raise", amount=250, to_call=25),
        decision("7h2c", action="fold"),
        decision("AsKs", node=("vs_rfi", "UTG"), position="BTN",
                 opponents_in=[opponent()]),
        decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 action="bet", amount=100, to_call=0,
                 opponents_in=[opponent(action="call")]),
        decision("9s8s", street="turn", node=None, board=parse("Ah7d2c5s"),
                 action="check", to_call=0, opponents_in=[opponent()]),
    ]:
        r = review.review_decision(d, rng=rng, iters=400)
        for line in r.lines:
            assert line.confidence in review.CONFIDENCE_TEXT, line
            assert line.to_dict()["confidence_text"]


def test_a_postflop_line_never_claims_a_solve():
    """No solver output covers six-handed postflop, so nothing may say so."""
    d = decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 opponents_in=[opponent(action="call")])
    r = review.review_decision(d, rng=random.Random(2), iters=400)
    assert all(line.confidence != "solver" for line in r.lines)


def test_the_equal_blind_small_blind_is_marked_heuristic():
    """The one node with no solve behind it has to say so every time."""
    d = decision("KsJd", position="SB", node=("rfi",), action="raise",
                 amount=75, to_call=12)
    r = review.review_decision(d)
    assert marks(r)["Chart set by hand"].confidence == "heuristic"


def test_depth_does_not_launder_the_heuristic_into_a_derived_one():
    """200bb is deep enough to trip the depth adjustment. Adjusting a guess
    still leaves a guess, and the label has to keep saying so."""
    shallow = decision("KsJd", position="SB", node=("rfi",), depth_bb=100.0,
                       action="raise", amount=75, to_call=12)
    deep = decision("KsJd", position="SB", node=("rfi",), depth_bb=300.0,
                    action="raise", amount=75, to_call=12)
    for d in (shallow, deep):
        assert marks(review.review_decision(d))["Chart set by hand"].confidence == "heuristic"


def test_an_uncharted_node_says_so_rather_than_guessing():
    d = decision("6s5s", node=("limped",), action="call")
    r = review.review_decision(d)
    line = marks(r)["Published chart"]
    assert line.confidence == "model"
    assert "not solved" in line.text or "No chart" in line.text
    assert r.verdict == "unpriced"


def test_a_review_serialises_whole():
    d = decision("AsAd", action="raise", amount=250)
    r = review.review_decision(d)
    out = r.to_dict()
    assert out["hole"] == "As Ad"
    assert out["verdict"] == r.verdict
    assert len(out["lines"]) == len(r.lines)
    assert all(set(x) >= {"label", "text", "confidence"} for x in out["lines"])


# -------------------------------------------------------------- verdicts


def test_raising_aces_is_correct():
    r = review.review_decision(decision("AsAd", action="raise", amount=250))
    assert r.verdict == "correct"
    assert r.loss_bb is None


def test_folding_aces_is_an_error():
    r = review.review_decision(decision("AsAd", action="fold", to_call=25))
    assert r.verdict == "error"


def test_folding_seven_deuce_under_the_gun_is_correct():
    r = review.review_decision(decision("7h2c", position="UTG", action="fold"))
    assert r.verdict == "correct"


def test_a_hand_the_chart_plays_two_ways_is_mixed_not_wrong():
    """A hand three-bet 30% of the time is not seven tenths of a mistake.

    Opening ranges here are pure raise-or-fold, so the mixing to test against
    is in the defending nodes - which is also where mixing actually matters.
    """
    node, pos = ("vs_rfi", "CO"), "BTN"
    chart = ranges.lookup(node, pos, seats=6, depth_bb=200.0)
    cls = next(c for c in ranges.CLASSES
               if review.MIXED_FLOOR <= chart.freqs(c).get("3bet", 0) < review.CORRECT_FLOOR)
    d = decision(_combo_of(cls), position=pos, node=node, action="raise",
                 amount=900, to_call=250)
    assert review.review_decision(d).verdict == "mixed"


def test_the_same_hand_played_the_other_way_is_also_not_a_mistake():
    """Both branches of a mix have to come back fine, or the mark is telling
    somebody to stop mixing."""
    node, pos = ("vs_rfi", "CO"), "BTN"
    chart = ranges.lookup(node, pos, seats=6, depth_bb=200.0)
    cls = next(c for c in ranges.CLASSES
               if review.MIXED_FLOOR <= chart.freqs(c).get("call", 0) < review.CORRECT_FLOOR
               and review.MIXED_FLOOR <= chart.freqs(c).get("3bet", 0))
    d = decision(_combo_of(cls), position=pos, node=node, action="call",
                 to_call=250)
    assert review.review_decision(d).verdict in ("mixed", "correct")


def _combo_of(cls):
    """A concrete two-card holding for a class like ``A5s`` or ``KQo``."""
    hi, lo = cls[0], cls[1]
    if len(cls) == 2:
        return f"{hi}s{lo}h"
    return f"{hi}s{lo}s" if cls[2] == "s" else f"{hi}s{lo}h"


# ------------------------------------------------- the exploit distinction


SANJAY = "22+,A2s+,K2s+,Q4s+,J6s+,T6s+,95s+,85s+,74s+,64s+,53s+,A2o+,K5o+,Q7o+,J8o+,T8o+,97o+,87o"


def _bb_facing(to_call, pot, hand, text=SANJAY, action="call"):
    """The big blind facing a raise from the cutoff, at whatever price."""
    opp = opponent(name="Sanjay", position="CO", action="raise", text=text)
    return decision(hand, position="BB", node=("vs_rfi", "CO"), action=action,
                    to_call=to_call, pot=pot, opponents_in=[opp])


def test_a_chart_fold_at_a_price_the_chart_never_sees_is_an_exploit():
    """The distinction the whole verdict scheme was written for.

    Somebody min-raises to 2bb. The blinds are equal, so there is 2bb dead and
    the hero owes 1bb into a pot of 4bb - four to one, a price no solved
    opening chart is built for, because nobody solves min-raises. The chart
    folds 96o. At four to one it is a clear profit, and marking it ``error``
    would teach the hero to fold correct calls.
    """
    r = review.review_decision(_bb_facing(25, 100, "9s6h"),
                               rng=random.Random(7), iters=4000)
    assert r.verdict == "exploit"
    assert r.loss_bb is None
    ev = marks(r)["Calling is worth"].value
    assert ev > 0


def test_the_same_hand_at_a_real_price_is_an_error():
    """Facing a normal 2.5x open the hero owes 9bb to win 12 - and now the
    chart's fold is simply right. The verdict has to move with the price."""
    r = review.review_decision(_bb_facing(225, 300, "9s6h"),
                               rng=random.Random(7), iters=4000)
    assert r.verdict == "error"
    assert r.loss_bb > 0


def test_the_exploit_headline_does_not_claim_an_uncomputed_comparison():
    """It may say what the call is worth against these ranges. It may not say
    what it would be worth against somebody else - nothing measured that, and
    at four to one it is a profit against everybody."""
    r = review.review_decision(_bb_facing(25, 100, "9s6h"),
                               rng=random.Random(7), iters=4000)
    assert "solid opener" not in r.headline
    assert "tighter opener" not in r.headline


def test_an_exploit_needs_the_ev_to_be_positive():
    """Without a live opponent to compute EV against, it is not an exploit."""
    d = decision("9s8h", position="UTG", node=("rfi",), action="raise",
                 amount=250, opponents_in=[])
    r = review.review_decision(d)
    assert r.verdict != "exploit"


# ------------------------------------------------------ pot odds and bounty


def test_pot_odds_are_arithmetic_and_right():
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=100, pot=300, action="call", opponents_in=[])
    line = marks(review.review_decision(d))["Pot odds"]
    assert line.confidence == "arithmetic"
    assert line.value == pytest.approx(0.25)


def test_the_bounty_goes_into_the_pot_and_lowers_what_you_need():
    """Folding breaks the streak as surely as losing, so it is not a bonus."""
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=100, pot=300, streak=2, action="call", opponents_in=[])
    lines = marks(review.review_decision(d, bounty_on=True, opponents=5))
    assert "Bounty" in lines
    assert lines["Bounty"].value < lines["Pot odds"].value
    assert lines["Bounty"].confidence == "arithmetic"


def test_no_streak_means_no_bounty_line():
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=100, pot=300, streak=0, action="call")
    assert "Bounty" not in marks(review.review_decision(d, bounty_on=True))


def test_the_bounty_toggle_is_honoured():
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=100, pot=300, streak=3, action="call")
    assert "Bounty" not in marks(review.review_decision(d, bounty_on=False))


def test_the_bounty_moves_the_verdict_when_it_is_big_enough():
    """A streak of four is worth tens of big blinds. It has to be able to turn
    a fold that would otherwise be fine into a fold that costs money."""
    board = parse("Ah7d2c")
    opp = [opponent(name="Sanjay", action="bet", text="22+,A2s+,K5s+,Q8s+,J8s+,"
                                                      "A2o+,K9o+,QTo+,JTo")]
    spot = dict(street="flop", node=None, board=board, to_call=200, pot=600,
                action="fold", opponents_in=opp)
    plain = review.review_decision(decision("9s9h", streak=0, **spot),
                                   bounty_on=True, rng=random.Random(3), iters=800)
    streaking = review.review_decision(decision("9s9h", streak=4, **spot),
                                       bounty_on=True, rng=random.Random(3), iters=800)
    plain_odds = marks(plain)["Pot odds"].value
    assert marks(streaking)["Bounty"].value < plain_odds


# -------------------------------------------------------- range modelling


def test_who_is_in_lists_only_the_live_opponents():
    live = opponent(name="Bell", action="call")
    folded = opponent(name="Sanjay", action="fold")
    d = decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=0, action="check", opponents_in=[live, folded])
    line = marks(review.review_decision(d, rng=random.Random(4), iters=400))["Who is in"]
    assert "Bell" in line.text and "Sanjay" not in line.text


def test_your_equity_is_modelled_not_claimed_as_equilibrium():
    d = decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=0, action="check", opponents_in=[opponent(action="call")])
    line = marks(review.review_decision(d, rng=random.Random(5), iters=800))["Your equity"]
    assert line.confidence == "model"
    assert 0.0 <= line.value <= 1.0


def test_top_pair_top_kicker_beats_that_range_more_often_than_not():
    """A sanity check on the direction of the model number, not its digits."""
    d = decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=0, action="check", opponents_in=[opponent(action="call")])
    line = marks(review.review_decision(d, rng=random.Random(6), iters=2000))["Your equity"]
    assert line.value > 0.5


def test_a_dead_card_cannot_be_in_an_opponent_range():
    """The hero holds two aces, so no opponent may be dealt one - if the
    combos were not filtered the equity would be quietly wrong."""
    d = decision("AsAd", street="flop", node=None, board=parse("Ac7d2h"),
                 to_call=0, action="check",
                 opponents_in=[opponent(action="call", text="AA")])
    r = review.review_decision(d, rng=random.Random(8), iters=400)
    # Only AhAs remains and the hero holds As, so nothing is left: the review
    # must drop the equity line rather than invent a number.
    assert "Your equity" not in marks(r)


# ---------------------------------------------------------- unpriced things


def test_a_bet_is_context_not_a_score():
    d = decision("AsKs", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=0, pot=400, action="bet", amount=200, opponents_in=[])
    r = review.review_decision(d)
    assert r.verdict == "unpriced"
    sizing = marks(r)["Your sizing"]
    assert sizing.confidence == "arithmetic"
    assert sizing.value == pytest.approx(1 / 3)


def test_folding_prints_the_frequency_that_makes_it_bad():
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=100, pot=300, action="fold", opponents_in=[])
    line = marks(review.review_decision(d))["If you fold everything like this"]
    assert line.confidence == "arithmetic"
    assert line.value == pytest.approx(2 / 3)


def test_no_defence_line_when_nobody_bet():
    d = decision("9s8h", street="flop", node=None, board=parse("Ah7d2c"),
                 to_call=0, pot=300, action="check")
    assert "If you fold everything like this" not in marks(review.review_decision(d))


def test_checking_the_best_hand_is_called_out():
    d = decision("AsAh", street="turn", node=None, board=parse("Ad7d2c5s"),
                 to_call=0, pot=800, action="check",
                 opponents_in=[opponent(action="check", text="KQs,QJs,JTs")])
    r = review.review_decision(d, rng=random.Random(9), iters=600)
    assert "Checking here" in marks(r)
    assert r.verdict == "thin"


# ------------------------------------------------------------- whole hands


def test_review_hand_skips_decisions_that_were_never_acted_on():
    """A spot the hero is sitting in right now has no action and no mark."""
    class FakeTable:
        bb = 25
        bounty_on = True
        seat_names = ["you", "Ronit", "Bell"]
        decisions = [decision("AsAd", action="raise", amount=250),
                     decision("KsKd", action=None, amount=None)]

    out = review.review_hand(FakeTable(), rng=random.Random(10), iters=200)
    assert len(out) == 1


def test_adaptation_notes_read_as_sentences():
    class FakeMemory:
        def notes(self):
            return ["has started three-betting you light"]

    class FakeBot:
        memory = FakeMemory()
        tilt = 0.9

    class FakeTable:
        bots = {"Sanjay": FakeBot()}

    out = review.adaptation_notes(FakeTable())
    assert out[0].startswith("Sanjay ") and out[0].endswith(".")
    assert any("steaming" in n for n in out)


def test_a_fold_the_chart_likes_but_this_table_pays_for_is_an_exploit():
    """The same disagreement as the test above, pointing the other way.

    96o at four to one is a call the chart never makes, and folding it is a
    fold the chart makes every time - so the chart calls the fold correct while
    the model, four lines below on the same panel, prices the call at most of a
    big blind. The review used to print both and mark the hand ``correct``,
    which is the review contradicting itself in one screen. The chart is still
    right about equilibrium; it is not right about Sanjay.
    """
    r = review.review_decision(_bb_facing(25, 100, "9s6h", action="fold"),
                               rng=random.Random(7), iters=4000)
    assert r.verdict == "exploit"
    assert "no mistake" in r.headline
    # A read you could have taken is not a loss the fold made.
    assert r.loss_bb is None


def test_a_fold_the_chart_also_hates_is_an_error_and_not_a_read():
    """An exploit needs the chart to *disagree* with the table.

    Equilibrium calls JTo in the big blind 100% of the time and so does the
    model. Folding it is not a read about Sanjay, it is a mistake both sources
    agree on, and calling it an exploit would dress up an error as insight -
    with a "but" joining two clauses that say the same thing.
    """
    r = review.review_decision(_bb_facing(25, 100, "JsTh", action="fold"),
                               rng=random.Random(7), iters=4000)
    assert r.verdict == "error"
    assert "but" not in r.headline


def test_folding_correctly_is_still_correct():
    """The exploit branch must not swallow every fold it sees. 72o folded to a
    raise is the chart and the table agreeing, and it gets no tag at all."""
    r = review.review_decision(_bb_facing(75, 100, "7h2c", action="fold"),
                               rng=random.Random(7), iters=4000)
    assert r.verdict == "correct"
    assert r.loss_bb is None


def test_a_mixed_hand_is_described_against_a_different_action():
    """"It calls 70% and calls 70%" is not a sentence about a mixed strategy.

    `mixed` spans 20% to 75%, and the action the hero took is usually also the
    chart's most frequent one inside that band - so comparing against "the most
    frequent action" compared it against itself.
    """
    node, pos = ("vs_rfi", "CO"), "BTN"
    chart = ranges.lookup(node, pos, seats=6, depth_bb=200.0)
    seen = 0
    for cls in ranges.CLASSES:
        for action, name in (("call", "call"), ("raise", "3bet")):
            freq = chart.freqs(cls).get(name, 0.0)
            if not review.MIXED_FLOOR <= freq < review.CORRECT_FLOOR:
                continue
            d = decision(_combo_of(cls), position=pos, node=node,
                         action=action, to_call=250, amount=900)
            r = review.review_decision(d)
            if r.verdict != "mixed":
                continue
            seen += 1
            took, against = r.headline.split(" It ")[1].split(" and ")
            assert took.split()[0] != against.split()[0], r.headline
    assert seen, "no mixed verdict was produced to check"


def test_a_chopped_pot_is_a_bucket_on_the_river_and_not_a_missing_combination():
    """The counts printed have to add up to the total printed beside them.

    A tie is the only way to score exactly half a pot with no cards to come, so
    on a river every chop landed in a bucket that was named "" and dropped -
    printing "1 you beat; 337 beat you" against a total of 339.
    """
    import re

    import bots as bots_module
    import profiles

    bot = bots_module.Bot(profiles.FRIENDS[0], random.Random(2))
    for hole, board in (("9s9d", "9h9c2s3d4h"), ("AhKd", "AcKcQsJsTs"),
                        ("2c3d", "AsKsQsJsTs")):
        opp = opponent(name=bot.profile.name, position="CO", action="raise",
                       text=SANJAY)
        d = decision(hole, street="river", node=None, board=parse(board),
                     action="check", to_call=0, pot=400, amount=0,
                     opponents_in=[opp])
        r = review.review_decision(d, rng=random.Random(3), iters=200,
                                   bots={bot.profile.name: bot})
        line = next((x for x in r.lines
                     if x.label == "Where that equity comes from"), None)
        assert line is not None, f"no decomposition on {board}"
        total = int(re.search(r"have (\d+) combinations", line.text).group(1))
        counted = sum(int(n) for n in re.findall(r"(\d+)\u00d7", line.text))
        assert counted == total, f"{counted} of {total}: {line.text}"


def test_a_solution_and_a_price_are_never_the_same_claim():
    """Two labels for two questions, on the page's own list as well as here."""
    here = os.path.dirname(__file__)
    page = open(os.path.join(here, "..", "static", "js", "gto.js")).read()
    css = open(os.path.join(here, "..", "static", "css", "gto.css")).read()
    for label in review.CONFIDENCE_TEXT:
        assert '["%s", ' % label in page
        assert ".src.%s {" % label in css
    assert review.CONFIDENCE_TEXT["solved"] != review.CONFIDENCE_TEXT["solver"]


# ------------------------------------------------------ prices dealt out


class _Priced:
    """A stand-in for ``price.Model`` with whatever numbers the test wants."""

    def __init__(self, moves, yours, method="play", se=0.1,
                 equity=0.3):
        import price
        self.moves = [price.Move(k, to, k == yours, ev, 0.0 if k == "fold" else se,
                                 0.0 if k == yours else se)
                      for k, to, ev in moves]
        self.best = max(self.moves, key=lambda m: m.ev)
        self.mine = next(m for m in self.moves if m.yours)
        self.loss = self.best.ev - self.mine.ev
        self.error = 0.0 if self.mine is self.best else se
        self.method, self.trials, self.equity, self.foes = method, 1000, equity, []


def _mark(hole, moves, yours, node=("rfi",), se=0.1, pos="UTG", equity=0.3, **kw):
    kw.setdefault("street", "preflop")
    kw.setdefault("to_call", 25)
    kw.setdefault("pot", 50)
    d = decision(hole, node=node, position=pos, action=yours, **kw)
    return review._review_priced(d, 25, False, 5, _Priced(moves, yours, se=se,
                                                              equity=equity),
                                 None, None, {})


def test_a_limp_is_a_read_only_when_it_clears_zero_by_twice_its_error():
    r = _mark("AsJh", [("fold", 0, 0), ("call", 25, 1.0)], "call")
    assert r.verdict == "exploit" and r.loss_bb is None
    assert "assumes good play" in r.headline and "estimate" in r.headline
    for ev in (0.15, 0.0, -0.1, -2.0):
        r = _mark("AsJh", [("fold", 0, 0), ("call", 25, ev)], "call")
        assert r.verdict in ("thin", "error"), (ev, r.headline)
        assert "read" not in r.headline and "Good" not in r.headline
    r = _mark("AsJh", [("fold", 0, 0), ("call", 25, -3.0)], "call")
    assert r.verdict == "error" and r.loss_bb == pytest.approx(3.0)


def test_limping_a_hand_the_chart_folds_is_never_praised():
    for hole in ("Js8h", "7s2h", "5cTh"):
        r = _mark(hole, [("fold", 0, 0), ("call", 25, 4.7)], "call")
        assert r.verdict == "thin" and r.loss_bb is None
        assert "read" not in r.headline.split() and "assumes good play" in r.headline


def test_a_limp_behind_a_better_line_is_not_praised():
    r = _mark("AsAh", [("fold", 0, 0), ("call", 25, 30.0), ("raise", 75, 40.0)], "call")
    assert r.verdict == "thin"
    assert "rest of the hand well" in r.headline


def test_folding_trash_never_shows_a_loss():
    better = [("fold", 0, 0), ("call", 25, 4.7), ("raise", 75, 3.9)]
    for node in (("rfi",), ("limped",), ("multi",), ("vs_rfi", "CO")):
        for hole in ("7s2h", "Js3h", "9d3c"):
            r = _mark(hole, better, "fold", node=node, pos="BTN")
            assert r.loss_bb is None, (node, hole, r.headline)
            assert r.verdict not in ("error", "thin"), (node, hole, r.headline)
            assert "passed up" not in r.headline


def test_a_preflop_fold_no_chart_marks_never_costs():
    """However big the figure, and whatever was thrown away. The figure is what an
    expert collects by the end of the hand."""
    better = [("fold", 0, 0), ("call", 25, 30.0), ("raise", 125, 40.0)]
    for node in (("limped",), ("multi",)):
        for equity, verdict in ((0.6, "exploit"), (0.05, "correct")):
            r = _mark("AsAh", better, "fold", node=node, pos="BTN", equity=equity)
            assert r.verdict == verdict and r.loss_bb is None, (node, r.headline)
    # Being ahead of folding by less than it can tell is not a read either.
    r = _mark("AsAh", [("fold", 0, 0), ("call", 25, 0.3)], "fold", node=("multi",),
              se=0.2, equity=0.6)
    assert r.verdict == "correct"


def test_the_simple_figure_has_to_beat_its_own_error():
    """0.2bb ahead by equity, counted on 20 boards, is nothing."""
    d = decision("AsAh", node=("multi",), action="fold", street="preflop",
                 to_call=25, pot=50)
    d.bb_chips = 25
    better = [("fold", 0, 0), ("call", 25, 5.0)]
    for trials, verdict in ((160, "correct"), (80000, "exploit")):
        m = _Priced(better, "fold", se=0.1, equity=0.4)
        m.trials = trials
        assert review._model_verdict(d, m, 0.2)[0] == verdict


def test_a_fold_with_no_pricer_is_not_an_error_before_the_flop():
    d = decision("AsAh", node=("multi",), action="fold", street="preflop",
                 to_call=25, pot=50)
    d.bb_chips = 25
    got = review._verdict(d, None, 6.0)
    assert got[0] == "exploit" and got[2] is None and "simply shown down" in got[1]
    assert review._verdict(d, None, -1.0)[::2] == ("correct", None)


LEGAL = [{"action": "raise", "min": 50, "max": 5000}]


def _play(yours, call=-9.0, up=-9.0, to=200, node=("multi",), **kw):
    return _mark("7s2h", [("fold", 0, 0), ("call", 25, call), ("raise", to, up)],
                 yours, node=node, legal=LEGAL, **kw)


@pytest.mark.parametrize("yours", ["call", "raise"])
def test_a_preflop_play_far_behind_folding_costs_the_distance(yours):
    r = _play(yours)
    assert r.verdict == "error" and r.loss_bb == pytest.approx(9.0)
    assert "9.00bb behind folding" in r.headline and "at least" in r.headline
    # Its own error comes first, and it may be the whole of it.
    assert _play(yours, se=5.0).loss_bb is None


def test_near_folding_there_is_no_cost_because_good_play_can_win_it_back():
    r = _play("raise", up=-2.5)
    assert r.verdict == "thin" and r.loss_bb is None and "win it back" in r.headline
    assert _play("raise", up=-3.5).loss_bb is None           # under half of 8bb
    assert _play("raise", up=-4.5).loss_bb == pytest.approx(4.5)
    assert _play("raise", up=-7.0, to=1000).loss_bb is None  # of 40bb
    assert _play("raise", up=-8.5, to=1000).loss_bb == pytest.approx(8.5)
    # All in there is no later play, so only the error is in the way.
    assert _play("raise", up=-2.5, to=5000).loss_bb == pytest.approx(2.5)
    # A streak is priced for somebody who wins one hand in six.
    assert _play("raise", up=-4.5, streak=2).loss_bb is None
    assert _play("raise", up=-8.5, streak=2).loss_bb == pytest.approx(8.5)


def test_being_behind_another_line_is_never_a_cost_before_the_flop():
    r = _play("raise", up=2.0, call=20.0)
    assert r.verdict == "thin" and r.loss_bb is None and "18" not in r.headline
    assert _play("call", up=20.0, call=2.0).loss_bb is None


def test_a_raise_is_not_marked_down_for_its_size():
    def m(small, big, call):
        return _mark("AsAh", [("fold", 0, 0), ("call", 25, call), ("raise", 75, small),
                              ("bet", 150, big)], "raise", node=("multi",), legal=LEGAL)
    r = m(5.0, 25.0, 1.0)
    assert r.verdict == "correct" and r.loss_bb is None and "Sizes are not" in r.headline
    assert "25" not in r.headline
    r = m(5.0, 25.0, 15.0)              # behind calling, and that is what is said
    assert r.verdict == "thin" and "calling +15.00bb" in r.headline
    assert "25" not in r.headline


def test_a_published_chart_marks_and_the_price_only_costs_what_it_can():
    """Folding aces is an error. What an expert makes of them is not its cost."""
    better = [("fold", 0, 0), ("call", 25, 30.0), ("raise", 63, 40.0)]
    r = _mark("AsAh", better, "fold", pos="BTN")
    assert r.verdict == "error" and r.loss_bb is None and "40" not in r.headline
    junk = [("fold", 0, 0), ("call", 25, 3.0), ("raise", 63, 1.0)]
    r = _mark("7s2h", junk, "raise", pos="UTG", legal=LEGAL)
    assert r.verdict == "error" and r.loss_bb is None
    junk[2] = ("raise", 63, -6.0)
    r = _mark("7s2h", junk, "raise", pos="UTG", legal=LEGAL)
    assert r.verdict == "error" and r.loss_bb == pytest.approx(6.0)
    assert "6.00bb behind folding" in r.headline


def test_a_dealt_out_figure_names_its_assumption_in_the_same_sentence():
    for yours in ("fold", "raise", "call"):
        r = _play(yours, call=3.0, up=12.0)
        line = next(x.text for x in r.lines if x.label == "Against this table")
        said = [x for x in line.split(". ") if "bb" in x and "+" in x]
        assert said and all("played well" in x for x in said), line


def test_exact_is_said_of_nothing_that_was_dealt_out():
    """``model`` covers a counted river and a dealt-out limp. Only one is exact."""
    assert "exact" not in review.CONFIDENCE_TEXT["model"]
    assert "estimate" in review.CONFIDENCE_TEXT["model"]
    board = {"flop": "Kd7c2s", "turn": "Kd7c2s9h", "river": "Kd7c2s9h3d"}
    moves = [("fold", 0, 0), ("call", 25, 2.0)]
    for street, cards in board.items():
        for method in ("best", "play"):
            d = decision("KsQh", street=street, node=None, board=parse(cards),
                         action="call", to_call=25, pot=50)
            line = review._table_line(d, _Priced(moves, "call", method=method))
            said = line.to_dict()["confidence_text"] + line.text
            exact = method == "best" and street != "flop"
            assert ("exact" in said) == exact, (street, method)
            assert ("stimate" in said) != exact, (street, method)


@pytest.mark.parametrize("hand, verdict, says", [
    ([[0.97, 0.0], [0.03, 25.0]], "mixed", "has not settled"),
    ([[0.03, 0.0], [0.97, 1.0]], "mixed", "almost never"),
    ([[0.03, 1.0], [0.97, 0.0]], "correct", "nothing beats"),
    ([[0.03, 0.0], [0.97, 50.0]], "error", "gives up 2.00bb"),
])
def test_a_verdict_never_argues_with_the_frequencies_beside_it(hand, verdict, says):
    import price
    d = decision("KsQh", street="turn", node=None, board=parse("Kd7c2s9h"),
                 action="call", to_call=25, pot=50)
    d.bb_chips = 25
    step = {"off": 0, "took": 0, "actions": [["call", 25, 0.5], ["fold", 0, 0.5]],
            "hand": hand}
    s = price.Solved(step, {"exploit_pct": 0.1, "seconds": 1},
                     price._Plan(50, "", "", None), 25, None)
    m = _Priced([("fold", 0, 0), ("call", 0, -1.0)], "call", method="best", se=0.0)
    got, headline, loss = review._solved_verdict(d, s, m)
    assert got == verdict and says in headline
    assert (loss is None) == (verdict != "error")


def test_what_the_marks_say_is_true():
    """Three sentences that were not: "nothing was worth more" beside something
    worth more, a read with a cost in red, and two sentences run together."""
    import price
    d = decision("KsQh", street="turn", node=None, board=parse("Kd7c2s9h"),
                 action="call", to_call=25, pot=50)
    d.bb_chips = 25
    step = {"off": 0, "took": 0, "actions": [["call", 25, 0.5], ["fold", 0, 0.5]],
            "hand": [[0.0, -25.0], [1.0, 0.0]]}
    answer = {"exploit_pct": 0.1, "seconds": 1}
    s = price.Solved(step, answer, price._Plan(50, "", "", None), 25, None)
    m = _Priced([("fold", 0, 0), ("call", 0, 2.0), ("raise", 75, 2.2)], "call",
                method="best", se=0.0)
    verdict, headline, loss = review._solved_verdict(d, s, m)
    assert verdict == "exploit" and loss is None
    assert "nothing was worth much more" in headline
    # Fine in equilibrium, and this table paid three big blinds for another line.
    step = dict(step, hand=[[1.0, 25.0], [0.0, 0.0]])
    s = price.Solved(step, answer, price._Plan(50, "", "", None), 25, None)
    m = _Priced([("fold", 0, 0), ("call", 0, 2.0), ("raise", 75, 5.0)], "call",
                method="best", se=0.0)
    verdict, headline, loss = review._solved_verdict(d, s, m)
    assert verdict == "exploit" and loss is None and "3.00bb more" in headline
    for method in ("best", "play"):
        for street in ("preflop", "flop", "turn"):
            note = review._table_note(_Priced([("fold", 0, 0)], "fold", method=method),
                                      street)
            assert " Folding is zero" in note and "  " not in note
    # A gap the dealing cannot resolve is not the same as a gap too small to mind.
    d = decision("4c2h", node=None, action="call", to_call=50, pot=200)
    d.bb_chips = 25
    m = _Priced([("fold", 0, 0), ("call", 0, -1.2)], "call", method="play", se=1.4)
    verdict, headline, _ = review._model_verdict(d, m)
    assert verdict == "correct" and "more than the estimate can tell" in headline
    # And one it leans against without settling is neither Fine nor a cost.
    for street in ("preflop", "flop"):
        d.street = street
        m = _Priced([("fold", 0, 0), ("call", 0, -48.5)], "call", method="play", se=42.5)
        verdict, headline, loss = review._model_verdict(d, m)
        assert verdict == "thin" and loss is None
        assert "Fine" not in headline and "give or take" in headline
