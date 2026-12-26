"""The postflop solver's own regression tests: known answers, and SPEC.md's rules.

These are the solver checked against arithmetic. The independent check - a
best-response program written by somebody who never saw this code - is the one
that counts, and its scores are in ``solver/web/status.json``.
"""

import json
import os
import shutil
import subprocess

import pytest

HERE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "solver")
CXX = shutil.which("clang++")

pytestmark = pytest.mark.skipif(not CXX, reason="the solver is built with clang++")


@pytest.fixture(scope="session")
def binary():
    subprocess.run(["make", "-C", HERE], check=True, capture_output=True)
    return os.path.join(HERE, "gtosolve")


def solve(binary, tmp_path, spot, *args, ok=True):
    path = tmp_path / "x.spot"
    path.write_text(spot)
    r = subprocess.run([binary, "solve", str(path), "--quiet", "--threads", "2", *args],
                       capture_output=True, text=True)
    if not ok:
        assert r.returncode == 1, r.stderr
        return r.stderr
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@pytest.mark.parametrize("bet", [50, 100, 200])
def test_the_polarised_river_bet_has_its_textbook_answer(binary, tmp_path, bet):
    """Three nut combinations and sixteen bluffs into one bluff-catcher. Betting
    b into 1, the bettor's share is worth (1 + b/(1+b)) per nut combination."""
    r = solve(binary, tmp_path, f"board Ks8h7d3c2s\npot 100\nstack {bet}\n"
              "oop KK,64s,64o\nip TT\nriver.oop.bet a\n", "--target", "0.02")
    b = bet / 100
    assert r["ev"][0] == pytest.approx(100 * 3 * (1 + b / (1 + b)) / 19 - 50, abs=0.03)
    assert sum(r["ev"]) == pytest.approx(0, abs=1e-3)
    nuts, bluffs = 3, 3 * b / (1 + b)
    assert r["root"][f"allin {bet}"] == pytest.approx((nuts + bluffs) / 19, abs=0.01)


def test_a_flop_all_in_is_worth_its_equity(binary, tmp_path):
    """No betting at all: the value is the showdown equity, AA against KK on a
    dry flop, which has a count: KK needs a king, or running cards."""
    r = solve(binary, tmp_path, "board 7c4d2h\npot 100\nstack 0\noop AsAh\nip KsKh\n", "--iters", "2")
    outs = 45 * 44 - (43 * 42)                       # orderings with a king
    aces = 2 * 2 * 2                                  # one king and one ace: aces full
    assert r["ev"][0] == pytest.approx(100 * (1 - (outs - aces) / (45 * 44)) - 50, abs=0.35)


def test_a_symmetric_flop_stores_each_board_once(binary, tmp_path):
    p = tmp_path / "m.spot"
    p.write_text("board QsJs2s\npot 10\nstack 50\noop 22+,A2s+\nip 22+,A2s+\nflop.oop.bet 50\n")
    r = json.loads(subprocess.run([binary, "size", str(p)], capture_output=True, text=True).stdout)
    assert r["boards"][0] == 10 + 13                 # ten spades, thirteen of the other three suits


@pytest.mark.parametrize("line,says", [
    ("oop AAA", "bad range"), ("board Qs8h", "3 to 5 cards"), ("flop.oop.bet x", "bad size"),
    ("oop QsQh", "empty"), ("nonsense 1", "unknown key")])
def test_a_bad_spot_is_refused_in_words(binary, tmp_path, line, says):
    good = {"board": "Qs8h2d", "pot": "10", "stack": "20", "oop": "AA", "ip": "KK"}
    k, v = line.split(" ", 1)
    good[k] = v
    err = solve(binary, tmp_path, "".join(f"{a} {b}\n" for a, b in good.items()), ok=False)
    assert says in err


def test_side_money_for_winning_makes_people_call_more(binary, tmp_path):
    spot = ("board Ks8h7d3c2s\npot 100\nstack 100\noop KK,64s,64o\nip TT\nriver.oop.bet a\n")
    paid = solve(binary, tmp_path, spot + "winbonus 0 50\n", "--target", "0.02")
    # The caller now risks 100 to win 250, so two bets in seven are bluffs, not one in three.
    assert paid["root"]["allin 100"] == pytest.approx(3 / (5 / 7) / 19, abs=0.005)
