# The driver (`driver/`)

A search that drives Drive faster than people do, on a copy of the game's own physics.
Everything it makes is a file. **It never opens a database, never calls `/api/run` and
never talks to the site**, so nothing it drives can reach the board;
`tests/test_driver.py` pins that.

## The pieces

| file | what it is |
|---|---|
| `export.py` | runs the game's own `buildTrack` in QuickJS and dumps the collider, gates, movers and a reference line to a binary `.trk` |
| `engine.hpp` | `Car.step`, the collider, the herd and the gates in C++ |
| `parity.cpp`, `parity.py` | the same random inputs through both, compared bit for bit |
| `search.hpp`, `driver.cpp` | a closed-loop driver and a hill climb over its settings; used where there is no lap to start from |
| `beam.hpp`, `beam.cpp` | the strong search, below |
| `queue.sh` | one track a core, starting each from its best lap so far, so it can be run again and again |
| `official.py` | the judge, below |
| `laps/<slug>` | the best input stream for each track: `ms <time>` then one byte per 120Hz step |
| `page/` | the static comparison page |

```bash
make -C driver
venv/bin/python driver/export.py TRK_DIR sunrise eight
printf 'sunrise\neight\n' | driver/queue.sh TRK_DIR BEST_DIR 200 4 --W 2500
venv/bin/python driver/official.py BEST_DIR OUT_DIR
```

## The beam

Thousands of cars are advanced through the same instants and thinned by keeping the
furthest-ahead car in each cell of sideways position, heading, speed and air. "Ahead" is
the time a reference lap reached the same place, so it means the same at a hairpin as on
a straight. The reference lap's own inputs always survive the thinning, which is why a
pass can only return something at least as quick. Each pass redraws the cell sizes, the
decision interval and the penalties, because a fixed grid stops improving after two or
three passes.

- **A greedy score loses seconds in corners.** Being ahead at the braking point is worth
  nothing if the car cannot turn, so arriving faster than the reference with no way to
  hold the line is penalised (`over`, `drift`).
- **Nearest point is not progress.** The Costco lap touches a gate and turns round; the
  nearest reference point skipped the gate and every car missed it. Progress is capped
  at the next gate not yet passed (`findGates`, `cap`).

## Nothing the C++ says is believed

`official.py` drives the inputs through the real `Run` and `Car` in QuickJS, frame by
frame as a 60Hz browser would, and gives the time, splits, ghost and anchors that come
out to `verify.check_run`. The time quoted anywhere is that one.

- **`-ffp-contract=off` is load bearing.** A fused multiply-add rounds once where
  JavaScript rounds twice, and after a few hundred steps it is another car.
- **Changing `physics.js`, `trackmesh.js`' collider or `course.js` breaks the copy.** Run
  `driver/parity.py` after any of them, and expect every lap here to need driving again:
  a track edit does the same for that track.

## What a lap here is and is not

The physics and the anti-cheat are the game's own. The hands are not a person's: the
search can change keys up to 60 times a second. So a time here says what the car can do,
not what a player should be expected to do, and it is always labelled as computer driven.

`tracks/<slug>/hotlap.json` is the target the judge compares with. **It is not always the
record**: `tools/hotlap.py` passes over laps its bots cannot follow, so on The Gauntlet,
Jump City, Playground and Rickety Rails the board had quicker laps on the day it was
saved. Its `why` field says which.
