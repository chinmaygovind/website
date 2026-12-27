# solver/preflop/ - preflop charts for this game, by self-play

Written from scratch; no other solver's source was read. The output is
`charts.json` (six seats) and `charts5.json` (five), and
`charts5_100bb.json` (five, 100bb), read by `gto/solved_preflop.py`.

## What it does

Six players, both blinds 1bb, 200bb, no rake. External-sampling Monte Carlo CFR,
except that the traverser holds **all 169 hand classes at once** (one random
combination each) against one sampled hand per opponent and one sampled board.
Linear averaging. Two choices are not textbook and both are load-bearing:

- **The average strategy is updated in its own walk**, with the other players
  moving by a slowly varying mix. Updating it during the regret walk weights each
  iteration by how often the opponents came there *that* iteration. Leduc then
  stalls 0.10 from equilibrium; done this way it is within 0.01 and still falling
  after 36M iterations (0.004 to 0.009 over four seeds).
- **Opponents tremble** (10% falling to 1%). Without it a line nobody takes keeps
  the answer it got in the first minute, and an empty threat can hold it unused.

Postflop is played out inside the solve: hands become buckets (k-means; river on
equity against 8 clusters of starting hands, flop and turn on the distribution of
river equity plus those), recall of earlier streets' buckets is dropped, and the
bet menu is `Builder::menus()` in `tree.h`. The preflop tree has one raise size
per level (`Config`), at most four players to a flop, two limpers before the
blinds, and three players after a 3-bet.

## Running it

    make                                     # build/preflop, build/toys (clang++)
    build/toys abs.bin                       # games with known answers
    build/preflop abs    abs=abs.bin flop=500 turn=500 river=500
    build/preflop solve  abs=abs.bin game=equal limps=2 floor=0.15 per=20000 epochs=400 ckpt=eq.bin
    build/preflop br     abs=abs.bin game=equal limps=2 ckpt=eq.bin brepochs=60 deals=1000000 out=eq.json
    python3 build_charts.py charts.json meta.json base=eq.json ...
    python3 compare.py std std.json          # against published opening widths
    python3 compare.py charts                # against ranges.py, node by node
    build/preflop merge  abs=abs.bin game=equal limps=2 from=seed1.bin,seed2.bin ckpt=avg.bin
    ./streaks.sh build/preflop abs.bin seed1.bin seed2.bin streaks/

`game=five` is the same game with five seats. `frac=0.6` makes every raise the bet plus
0.6 of the pot, which is what the trainer's bots do (`Table._legalise`); without it the
sizes are the ones in `Config`. `charts5.json` is `game=five limps=2 frac=0.6 allin=0.19`,
and `charts5_100bb.json` is that with `stack=100 allin=0.3`, so that a 5-bet to 20bb is
still a raise and not all in.
At the six-seat sizes the five-seat solve reproduces the six-seat one after UTG folds:
every total checked was within about two points.

`solve` resumes from `ckpt` if it exists; `game=std` is 0.5/1 blinds at 100bb,
`game=hu` heads-up. Everything sleeps while `/tmp/pf.pause` exists (and is under
20 minutes old). `limps=1` lets everybody open-limp, `limps=2` only the blinds.

## What the numbers mean

`br` trains each player alone against everyone else's frozen average strategy and
reports what he gains. **That is a lower bound, inside the simplified game**: a
better-trained opponent, or one who sees real cards instead of buckets, could win
more. With five or six players there is also no theorem that says self-play approaches an
equilibrium at all. Charts are labelled `heuristic` for these reasons, and hands
that different solves play differently are flagged (`uncertain()` in the loader).

`br` prints the gain as its learner goes, because a gain that is still climbing is
still too low. **Start it from the solve's regrets (it does)**: from nothing it
reported 0.006 bb/hand for a strategy that gives up over 0.04.

One seed is not an answer. Opening *widths* repeat within half a point, but single
hands at the edge of a range swing by 50 points between seeds, and doubling the
iterations does not settle them, because their actions are worth the same. So the
published strategy is the average of two seeds, the distance between them is
stored per hand, and `standing()` in the loader decides what may be marked.

`limps=1` runs are only used for charts with a limper in front of the blinds.

A bounty state gets far less training than the base game and has far more at stake,
so its gain is larger (`state_gain_bb`). Doubling the training of CO:2 took the gain
from 0.59 to 0.35 bb/hand; openings moved under 1%, defending ranges 5 to 15%.

Most `unknown` hands are a measuring problem, not a training one. Redoing `even` with
six times the training left the share as it was while its actions were priced on 300k
deals (39 to 38% first in, 66 to 65% facing a raise); pricing the same strategy on
2.5M deals after 120 epochs of learning brought it to 12% and 44%. For fewer unknowns
raise DEALS and LEARN in `streaks.sh` first; raise EPOCHS to lower the gain.

Results of the current run are in `charts.json` under `meta`.
