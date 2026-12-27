# gto/CLAUDE.md

**gto.cgovind.com** - a no-limit hold'em trainer that simulates one specific
home game, marks every decision you make in it, and tells you what you are
losing and how little anybody can know that from one evening.

One seat, five bots named after and tuned to Chinmay's actual friends. No
lobby: opening the page sits you down.

## Read this much and no more

Seventeen files, 7,400 lines, and they are a stack rather than a web - each
layer knows only the one below it. **Find your layer and read that file's
docstring before its code**; every one of them opens with what it is for and
what it deliberately refuses to do.

| you are changing | read |
|---|---|
| the rules of poker | `engine.py` |
| how a hand is ranked | `evaluator.py`, `cards.py` |
| equity, pot odds, EV | `equity.py` |
| what a bet size is worth, with no binary | `rollout.py` |
| **what every option was worth** | `price.py`, then `spots.py` (what is asked) and `native.py` (how it is run) |
| the C++ behind that | `solver/SPEC.md`; `solver/src/query.cc`, `price.h`, `model.h` |
| solving in the player's tab | `static/js/solve.js`, over `solver/web/client.js` |
| checking any of it against the outside world | `validate.py`, `/proof` |
| preflop charts: what the bots play, and the marks for hands the next row does not cover | `ranges.py` |
| preflop charts computed for this game, for marking only | `solved_preflop.py`, then `solver/preflop/README.md` |
| how a friend plays | `profiles.py`, then `bots.py` |
| what a board means | `texture.py` |
| the streak side game | `bounty.py` |
| a session, seats, stacks | `table.py` |
| **the marking** | `review.py` |
| **the second opinion** | `coach.py` |
| win rate, hourly, intervals | `stats.py` |
| routes, database, the page | `app.py`, `models.py`, `templates/`, `static/` |

## The one rule this whole thing turns on

**Every number the review prints says where it came from.** Six labels, defined
in `review.py` and rendered in every line:

- `solver` - read off a published equilibrium solution. Preflop only.
- `solved` - **the equilibrium of a simplified game, computed here.** A street
  played against one opponent, solved by `solver/` with a few bet sizes, from
  ranges the line spells out. The line must print three things: how exploitable
  the solution still is, the sizes it was offered, and what it assumed about the
  ranges. It is not `solver`, because nobody has published it and nobody else
  has checked that spot; `solver` stays reserved for that.
- `derived` - a solved range moved by a stated argument, and the argument is
  printed with it.
- `heuristic` - **no solve exists for this spot.** Today that is exactly one
  node, the equal-blind small blind.
- `model` - **about this table, not about equilibrium.** Every bot's strategy is
  a known function, so the range it is on after an action is computable by Bayes
  rather than guessable. The word **exact** belongs only to a heads-up turn or
  river, where every card and answer is enumerated (`Line.exact`). Anything dealt
  out or sampled, which is preflop, flops and multiway, says **estimate**.
- `arithmetic` - pot odds, break-even frequencies, minimum defence. True by
  definition.

**Nothing may ever be labelled better than it is, and adjusting something never
improves its label.** `ranges.apply_depth` used to stamp everything it touched
`derived`, which silently promoted the equal-blind small blind - the one
heuristic here - to "adjusted from a solved equilibrium" for anybody sitting
deeper than 150bb. A guess moved for stack depth is still a guess.

The corollary: **where there is no number, the review says so.** With the native
pricer present every decision has one. Without it (no binary, or one that does
not run on the machine) the marking is what it was before: a raise gets its
sizing arithmetic and the verdict `unpriced`.

## How a decision gets its price

**Two answers, two labels, two figures, never merged.** "Priced" means there is
an EV in big blinds for what you did and for the best thing you could have done.
"Has an equilibrium answer" means a solved street says so too. The first is every
decision; the second is a minority. Quote them separately, always.

| | `model`: against this table | `solved`: equilibrium |
|---|---|---|
| asks | what does this earn against these five | what does this earn against perfect play |
| covers | everything, every street, any number of players | streets that began with you and one other, when the tree fits |
| how | one opponent after the flop: walks every response the bots' functions can give and takes your best line. Otherwise: deals the hand out, you following a stated policy that takes all five for one ordinary player (`spots.typical`) | CFR in `solver/`, coarser menus as the spot gets bigger (`spots.MENUS`) |
| error | exact on turn and river; standard error printed elsewhere | exploitability printed |
| cost | about half a second of work a hand, 2s at most | up to `GTO_SOLVE_SECONDS` for a flop, half that for a turn or river |

Things that are not obvious about it:

- **EVs are against folding, so folding is 0 everywhere**, and the bounty is in
  all of them, both ways: yours if you win, your share of theirs if they do.
- **Ranges come street by street now.** The bots' come from Bayes over every
  action through their own functions. Yours come from the charts and then from
  each solution in turn. Only that they bet is read, never how much: the size
  leaks strength through a rounding rule, and a line that reads it is not one a
  person could play.
- **Budgets are CPU time, not wall time.** With wall time the same spot came back
  0.5% exploitable or 188% depending on what else the box was doing.
- **An option a hand never takes must be valued as if played on from well.**
  Valued by the average strategy it comes out worse than checking and folding,
  because nothing after it was ever trained. `query.cc` takes the best response
  there, and so does the browser build.
- **A dealt-out price is an estimate of careful play, and says so.** The bots
  play their real strategies; you do not get to know them. Reading each opponent
  through his own profile priced junk by a skill nobody has. Now every one of them
  is `spots.typical()`, the average of the five. `tools/check_prices.py` plays the
  same hands through `table.Table` with a hero written separately in Python: run
  it after touching `policy()`.
- **What junk is worth is mostly how it is played afterwards**, so the chart still
  decides preflop. A limp is `exploit` only when the chart would play the hand and
  the estimate clears zero by twice its error, and the headline says it assumes
  good play. Limping a hand the chart folds is at best `thin`.
- **No preflop fold is an `error` or carries a cost on the price alone**
  (`_preflop_fold_verdict`). The price is what an expert collects by the river, and
  it was putting 25bb on folds and adding that to the player's totals. A chart for the very
  spot, however rough, that folds the hand under 5% of the time makes it `thin`;
  otherwise a call that pays even when simply shown down makes it `exploit`;
  otherwise it is `correct`. A fold that a published chart marks keeps its
  verdict and has no cost; a `clear` computed hand has values of its own and keeps both.
- **A preflop cost is the distance behind folding, and only when it is wide**
  (`_firm_loss`). What an expert would have made instead is never a cost, on price-only
  marks or on the published charts' (`_chart_verdict_priced` keeps the verdict and
  leaves the cost empty). Folding is zero, but the estimate is not an upper bound: with
  the exact best line from every heads-up flop, 122 plays it had behind folding came out
  about 2bb better and 23 of them ahead. So the distance has to beat twice its error and
  `FIRM_BB`, or half of what went in if that is less, never under `FIRM_LEAST_BB`. All in
  needs the error alone. With a streak it is always `FIRM_BB`, because
  `bounty.streak_value` assumes one win in six.
- **The bots do not read preflop raise sizes**, so no preflop raise is marked down for
  being beaten by another size (`_preflop_play_verdict`).
- **An error can have no cost.** `stats.Running` counts those apart (`costed`), and
  `/stats` says how many of the errors its total comes from.
- **A heads-up flop is walked whole** (`price.h`, `best`): all 2,162 runouts, a card that
  is another one with the suits renamed counted with it. No sampling, so no error to state.
  Sampling with a correction once priced a bet at +877bb with 54bb behind. Only a walk that
  would take over `walk` seconds of CPU (10) draws some instead, and says so.
- **A dealt-out price's error covers what it corrects with too.** The average luck is itself
  a sample (`steady`), and the hero's equity on the board in front of him is shared by every
  deal, so it is counted properly and not guessed. Against a much longer run, 96% of
  values and 95% of gaps were within two stated errors. Check that again after touching it.
- **A hand can end all in with cards to come, and those cards leave his range too**
  (`price.h`, `run`). Left in, each counted as an even chance and pulled every all-in
  price towards one: a 199bb shove came out 8bb too good.
  `test_calling_an_all_in_is_the_sum_you_can_do_by_hand` is the guard.
- **The bounty goes to whoever takes the most, not to the best hand** (`price.h`,
  `bonus`). With a side pot those are different people, as in `Table._settle`. A chop
  against one player is still counted as half a win, which can be a blind or two out.
- **Whoever folds during a deal still holds his cards**, so the last opponent cannot
  (`run`), and boards the ranges make unlikely count for less in `steady` (`fits`).
- **"More than the estimate can tell" is not Fine when the gap is wide** (`_loose`): a
  blind or more behind, by one to two errors, is `thin` with no cost.
- **The page says equilibrium only for a solved street, or a published chart on a hand of
  its own game** (`_not_its_game`): six players, about 100bb, half a small blind, a 2.5bb
  open, no bounty. Anywhere else it is "the published chart" and the note says what it was
  made for. The small blind's charts were set by hand and are called that.
- `solver/src/model.h` is a **second copy of the rules and of `bots.py`**.
  `tests/test_price.py` probes one against the other and replays hands it dealt
  through `engine.Hand`. Change `engine.py`, `table._settle`, `texture.py` or
  `bots.py` and that file has to follow.

**Preflop marks come from the computed charts when the hand is theirs**
(`solved_preflop.find`): five or six seats, equal blinds, 140 to 300bb that can go in
(five seats: 70 to 300), the exact seats and actions, and the streak as it was dealt. Each number of seats is
its own solve in its own file (`charts.json`, `charts5.json`), five seats under 140bb has
another (`charts5_100bb.json`, solved at 100bb; `DEPTHS` says which file answers for
which depth, and a pot with players from both gets neither), and five is at the sizes
the bots raise to (2.2bb, 4.7bb, 10bb) where six is still at 2.5bb and 8 to 11bb. Otherwise `ranges.py`
marks as it always did. Never the nearest chart. The bots, and the price of
playing them, still read `ranges.py`.

- The label is `heuristic` with a sentence of its own, and the word equilibrium
  is not used for them. Nobody has proven anything about five or six players.
- `standing()` decides. `clear` is judged by what the action gives up, from
  `CHART_FLOOR` or twice the error or what the whole chart is known to leak in that
  seat, whichever is most. `close` is never a mistake. `unknown` goes to the price.
- **A streak of two or more is not marked from**, and neither is a raise in front
  more than `SIZE_LIMIT` from the one size the chart knows, or your own past twice
  it. Those go to the price and say why. They do not fall back on `ranges.py`,
  whose charts know nothing of the bounty either.
- What the chart itself does a fifth of the time or more is never a mistake, whatever
  the price says and however unsure the chart is. The price plays the rest of the
  hand very well, so it would mark down checking 72s in the small blind.
- **With the bounty on, somebody is nearly always on a streak**: whoever won the last
  hand. One win is 78% of decisions, two or more 18%, nobody 3%. Work on the state with
  nobody on one (`even`) helps almost no hand; it reads as if it were the usual case.
- Five seats has no charts for two wins or more, so those hands are marked as before.
- Costs about 17MB a worker with every file read, and under 20ms on the first lookup of each.

**The mark comes from one place and says which.** Preflop, the chart. Then the
solution, if there is one: inside its own accuracy is `correct` or `mixed`. If
this table pays for something else it is `exploit`. Otherwise the table model.
`DecisionReview.priced_by` names the label the two numbers wear.

**Acting does not wait for any of it.** `/api/act` writes the hand and its
decisions as `pending`, with the table whole in `gto_reviews`, and answers. A
thread marks it (model first, then again with solutions), and the page polls
`/api/review/<token>`. Until it is marked its rows say `pending`, which no
statistic counts.

**`gto_reviews` is the queue, and each worker has one thread taking from it**
(`_mark_one`). It was a thread per hand, each holding a database connection while
it waited, and fifteen waiting hands stopped every request for eight seconds. So:

- **No connection is held while anything is computed.** Every database step is
  its own `app_context`.
- A job is taken by one conditional UPDATE that writes a fresh `owner`. **No
  owner is waiting its turn and is never stale**; an owner that has not touched
  the row for `REVIEW_STALE` is dead, and any worker takes it over, `REVIEW_TRIES`
  times. Only the owner may write, and never to a job that is `done`.
- Pricing goes first, but after `PRICES_PER_SOLVE` prices a worker solves one, or
  somebody playing flat out would keep everyone unsolved. Players take turns, and
  a hand `SOLVE_BEHIND` hands old is not solved at all: its prices stand.
- **Pricing is asked for once.** No answer is `hand=False` to `review_hand`, which marks
  the older way at once. Asking again took the job past `REVIEW_STALE` for good.
- `priced_json` carries the prices to the solving, so they do not move when the
  solution lands.

**Flops usually go to the player's own browser.** A 200bb flop between wide
ranges needs 100 to 400MB even with one bet size, which is mostly more than the
server may take. `/api/review/<token>/spots` sends the question, `static/js/solve.js`
answers it with the WebAssembly solver and draws the line, marked as solved in
your browser. It starts by itself on a computer and by a button on a phone. **The
answer has no way back**: there is no route to send it to, because a number a
browser worked out is one a browser can make up.

**The binary is committed** at `solver/bin/gtoprice-x86-64-v3`, static, because
the box has no promise of a compiler and the deploy only resets, installs and
restarts. After touching `query.cc`, `price.h`, `model.h` or the solver's
headers run `solver/build.sh release`; a test fails if the committed file was
built from other sources. `solver/build.sh` alone builds one for this machine,
and the newer of the two files is the one that runs. `GTO_SOLVE_SECONDS=0` turns solving off and keeps the
prices; `GTO_SOLVER_BIN=/nonexistent` turns all of it off. `GTO_SOLVE_MB` (150),
`GTO_SOLVE_THREADS` (1) and a lock file bound it: one solve at a time across all
three workers, at nice 10. **`GTO_SOLVE_MB` is the whole process**, held by
`RLIMIT_AS`: at 300 it used to peak at 354, because only the tables were counted.
Pricing is not under the lock, so up to three of those (about 25MB each) can run
beside it.

**The size used is always in the tree, or there is no solution.** `force_allin`
turned a bet of 1% of the pot into a shove, with a shove's value, whenever the
stack was short of the pot. `spots._sizes` now lowers it to spare every size
used, his and yours. If a size is still more than a tenth and half a big blind
out (`spots.strayed`, and the same in `solve.js`), that decision and everything
after it in the hand keep only their price.

## The seven things that are not obvious

**The equal blinds change the game, and they are the reason published charts
are wrong here.** At 0.25/0.25 the small blind has already matched the big
blind, so *folding is strictly dominated by checking* - `EQUAL_BLIND_SB` has no
fold branch at all. And a 2.5bb open faces 2bb dead rather than 1.5bb, so it
needs to work 55.6% of the time rather than 62.5%: about a seat's worth of extra
position, which is why every opening range here is wider than the chart it came
from. This is the largest structural difference from anything published, and it
is `derived` with the argument attached, never `solver`.

**The bounty dominates the poker at these stakes, and it is priced into the pot
rather than bolted on.** Three wins in a row pays $1 from everyone, four pays
$2, five or more pays $3 - which at a 25-cent blind is 20bb, 40bb and 60bb.
On a streak of two, winning the pot is worth about 28.5bb *more* than the pot.
Folding breaks a streak exactly as surely as losing does, so `review.py` adds
the streak's value to the pot before computing what you need, rather than
treating it as a bonus for gambling. `bounty.streak_value` is where that number
comes from.

**Equilibrium and this table disagree, and when they do that is the most useful
thing on the screen.** Charts assume the opponent is also playing equilibrium.
Sanjay is not. A call no chart makes can be a clear profit against a 45% opening
range, and marking it `error` would teach exactly the wrong lesson - so there is
a sixth verdict, `exploit`, for a line the chart folds and the model prices as
positive. What it may **not** say is what that line would be worth against
somebody else: nothing computed that, and at four to one a call is a profit
against everybody.

**`exploit` reads in both directions, and the order of the checks is what keeps
it honest.** The disagreement is just as real when you *fold* a spot the chart
folds and the model prices as a call - and that case used to come out
`correct`, four lines above the model line saying the call was worth +0.58bb,
the review contradicting itself inside one panel. So a fold is checked for it
too. **The check sits inside the branch where the chart approved**, because an
exploit requires the chart to actually disagree: run any earlier it also
swallowed folds the chart *calls* - JTo in the big blind, which equilibrium
calls 100% of the time - and reported a plain error as a read, with a "but"
joining two clauses that agreed. `EXPLOIT_FLOOR` is the same 0.05bb in both
directions. Against a hero that folds everything, 27% of folds come out
`exploit` and 24% `error`, medians 0.49bb and 0.17bb passed up.

**A bet size can now be priced, and the thing that makes that honest is that
the bots are functions.** `review.py` used to refuse: "a bet cannot be priced
without solving what happens after it". That is still true against equilibrium
and `rollout.py` does not claim otherwise - but `Bot.postflop_action` decides by
rolling `self.rng.random()` against known expressions, so **evaluating those
expressions instead of rolling them gives the exact fold, call and raise
frequency against any size**, hand by hand through the range the bot is on. Run
over each candidate size that gives a curve, and - because calling is selective -
the exact range left *after* a call, which is why a bigger bet shows worse
equity when it gets there. Four things it does not see, all stated on the page:
it stops at showdown on this street, so it understates a small bet that sets up
a bigger one; it assumes the hero best-responds to a raise; it is **heads-up
only**, because two opponents' calling ranges are not independent and there is
no honest product to take; and it is against these five, not against
equilibrium. `SIZING_FLOOR` is 0.25bb before the curve may call a size wrong,
which is deliberately wider than the curve's own precision, because the
one-street horizon biases it in a known direction. **Preflop is refused for a
different reason**: `Bot.preflop_action` never reads a raise size, so the model
cannot tell 2.5bb from 4bb and a curve there would be a flat line pretending to
have an opinion.

**The equity number is now shown taken apart, and the decomposition is the
teaching.** Heads-up, `equity.combo_equities` gives the hero's equity against
each of the opponent's combinations rather than one pooled sample, so the
weighted average can be printed as the sum it is: how many combinations you are
already ahead of and what you are worth against them, how many beat you that you
can still outdraw, how many have you dead. That is exactly the count somebody can
do at the table - 6 combinations to a pair, 4 to a suited hand, 12 to an offsuit
one - which is what makes it worth the screen space. Its arithmetic is printed
with `≈` rather than `=` **on purpose**: every term in it is rounded for
reading and the equity above it is not, so a reader doing the sum lands half a
point away and an equals sign would make the page look like it cannot add up.

**The win rate is mostly noise and the page says so.** Every rate carries a 95%
interval, and the interval is usually embarrassing - which is the point. It is a
*t* interval, not a normal one, because the variance is estimated from the same
few hands the mean is; using 1.96 anyway is 42% too narrow at ten hands. It is
still optimistic, because hand results are a spike at minus one big blind with a
long right tail. Below 25 hands `headline()` refuses to state a rate at all.

## Checking this against somebody else's work

`validate.py` and `/proof` exist because **every test in `tests/` checks this
code against this code**, which catches a regression and cannot catch a mistake
that was there from the first commit: a misread chart, an equity function that
has always been half a percent out.

- The reference is `eval7`, an independent C evaluator, and it is a **test-only
  dependency** - production has no use for a second hand evaluator, so it is in
  `requirements-test.txt` and the suite is gated on a `validation` marker for
  that reason rather than for speed. The whole thing is four seconds.
- **`eval7.py_hand_vs_range_exact` is broken in 0.1.11** - it returns 1.0 for
  every input, AA against KK included - so it is not used. The exact reference
  is an enumeration written in `validate.py` itself, scored by eval7's
  evaluator, sharing no code with `equity.py`. That is stronger than borrowing
  their solver would have been, and it is why there is a check called **"The
  reference itself"**: a hand-written reference can be wrong, so it is measured
  against eval7's own sampler. If that row ever fails, every row under it is
  wrong in the same direction and all of them still say `pass`.
- What it found: hand-versus-hand and per-holding equity agree with an
  independent enumeration **to the last place a float has**, and the evaluator
  orders every one of 20,000 random pairs the way eval7 does, ties included.
  The opening charts are within 2.4 points of the frequencies the solutions they
  claim to be are published at - UTG and HJ are the wide ones, CO and BTN are
  within half a point.
- **The postflop comparison is not written and the page says `not run`.** It
  needs a solver binary this repository does not ship.
  `test_the_postflop_comparison_reports_itself_as_not_run` is there so that the
  day somebody makes that row green they have to come here and say so.
- The page renders `validation.json`, regenerated by
  `tools/validate_report.py`, because the checks need a dependency the box does
  not have and four seconds is not a page load. A stale file cannot turn a
  failing check green: `test_the_committed_report_matches_what_the_checks_say_now`
  runs them live and compares.

## The coach, which is the one thing here that spends money

`coach.py` sends **one whole hand** to a model and prints what comes back under
the review, behind a button at the foot of the drawer. It is Chinmay's alone and
it is off until a key exists.

**One call per hand, not per spot.** The spots are not independent - a flop call
only makes sense next to the preflop one that got there - and a button under each
mark billed the same preamble once per spot to produce answers that could not
refer to one another. The hand goes over once, each decision numbered, and the
answer comes back with a verdict per number which the page puts back under that
decision's own marking. `n` is what lines the two up; a duplicate or a number
the hand has no room for is dropped at the parse rather than stored. A spot only
narrates the betting *since the previous spot*, because five spots each
restating the hand from preflop is most of the prompt on a street-by-street pot.

**It runs on Gemini's free tier** - `gemini-3.5-flash`, one POST of JSON over
`urllib`, no dependency. There is an Anthropic path behind the same seam
(`provider()` picks whichever key is set, Anthropic winning if both are); it
needs `pip install anthropic`, which the box does not do.

**Flash, not Pro, and not an alias - both of those were tried against the real
API and both fail.** The free tier has *no* Pro quota: every Pro model, and the
`gemini-pro-latest` alias, returns 429 before reading the prompt. And
`gemini-flash-latest` is worse than a pin rather than better, which is the
counter-intuitive half: the aliases track whatever is newest, newest is
busiest, and both it and `gemini-3.7-flash` answer 503 "high demand" on the
same request this model answers. A pin can go stale, but it goes stale
*loudly* - Google's 404 names the model to move to, and `_ask_gemini` passes
that message straight through to the panel rather than flattening it.

**The tags are a fixed vocabulary and that is the whole of why `gto_findings`
is worth having.** Every answer also returns the *habits* the hand shows, tagged
from `coach.LEAK_TAGS` and nothing else, and Gemini is held to that list by the
response schema rather than by being asked nicely - a vocabulary requested in a
prompt is honoured most of the time, and most of the time makes a tally quietly
wrong instead of obviously broken. A free-text tag would fill the table and
answer nothing: the same leak arrives as `loose-preflop`, `too_wide_open` and
`opening-too-many-hands` across three months and counts as three things, so the
one question the table exists for could never be asked of it. An unrecognised
tag is **dropped, not renamed**. Adding to the list is cheap; renaming orphans
every row already counted under the old name. Most hands produce no findings at
all, which is correct - a panel that always accuses has stopped measuring.

**Model names here are not durable and nothing should keep a list of them.**
The name this was first written against was retired between writing it and
running it. That is why `is_free` is a `gemini-` prefix test and not a set: a
stale entry in a set does not fail, it quietly prices a free answer at Opus
rates. `PRICES` holds only the models that actually cost something.

**It is given none of this repo's analysis, and that is the whole design.**
`review.py` has already computed the equity, the pot odds, the range and the
verdict for that spot, and none of it goes in the prompt - what is sent is the
situation only: cards, seats, stacks, blinds, the bounty rules, every action so
far with its size, and each opponent's tendencies. Claude does its own
arithmetic from there.

The trade is worth stating both ways round, because it is the opposite of the
choice every other file here makes:

- What it buys is a **second opinion**. Where the two agree, that is two
  independent readings. Where they disagree, one of them is wrong, and those are
  the spots worth an evening.
- What it costs is **verification**. `validate.py` checks `equity.py` against an
  independent enumeration to the last place a float has. Nothing checks this. An
  equity a model worked out in its head is a sixth kind of number - unchecked -
  and it may **never** be given one of the five labels. **This weighs more on a
  free model than it would on a frontier one**: 2.5 Pro is good and it is still
  doing the sums in its head. Read the disagreements, not the digits. It renders below every
  labelled line, in grey, with a header saying whose numbers they are. If the
  panel ever grows a `solver` or `model` tag, the thing this trainer is for is
  gone. `test_the_prompt_carries_none_of_this_repos_analysis` is the guard on
  the input half of that, because the leak would be silent - the panel would
  fill with plausible prose either way.

**The four guards, and none of them is optional.** This is the only route in the
repo that spends on an outside account, so: an `is_owner` check that **404s**
rather than 403s, because a 403 confirms there is an endpoint here that spends;
one `gto_coach` row per decision ever, so a second click calls nothing; two
daily ceilings checked *before* the call, not after; and a `GET` that never
starts one, so a drawer left open cannot spend. All four are tested in
`tests/test_coach_api.py`, which is the only thing here that boots the app - a
guard that has never been run is a guess.

**The call runs on a thread and the browser polls.** Three sync workers, and a
route that blocks half a minute is a third of the trainer gone while it thinks -
the same reason the bots' pauses are paced out by the browser rather than slept
through on the server. The row is written `pending`, the thread fills it in. A
worker restarted mid-call leaves a `pending` row nothing will finish, which is
what `started_at` and `COACH_STALE` are for.

**Two ceilings, because the scarce thing depends on who answers.** On a paid
provider money runs out and requests never will; on the free tier it is exactly
the other way round. Both are checked, and `usage.free` tells the page which one
to show - "$0.00 of $1.00" to somebody whose real limit is requests per day is a
meter that reassures instead of informing. `GTO_COACH_DAILY_USD` (1.00) and
`GTO_COACH_DAILY_CALLS` (100).

**Cost is in micro-dollars**, not the integer cents money uses everywhere else
here: a paid answer is a few hundredths of a dollar and cents would round most
of them - and a quiet day of them - to zero, which is the one thing a spend
meter may not do. A Gemini answer prices to zero **because this is the free
tier, not because Google is free**; a key on a billed Cloud project costs real
money per token and would be reported here as costing nothing.

`max_tokens` is only a runaway stop on Anthropic, where `effort` is what moves
the bill. **On Gemini it is load-bearing**, and the real numbers say why: a
typical answer here is **123 tokens written against 1,990 spent thinking**.
Flash always thinks, cannot be told not to, and its thinking counts against
`maxOutputTokens` - so a ceiling sized for the visible answer is spent entirely
before a word is written and the response comes back `MAX_TOKENS` with an
*empty* text part. A 200, with usage, and nothing to show. Hence 8000. `_gemini_read` reads for that case by name, because letting it
through prints a blank panel and looks like the button is broken. It is also why
`thoughtsTokenCount` is added to the output count: it is not in
`candidatesTokenCount`, and leaving it out under-reports every answer by most of
what it used.

**It needs `GEMINI_API_KEY` in `gto/.env`, added by hand.** The deploy does not
touch that file. Without any key the button does not render at all - so a page
served to anybody else carries no sign the endpoint exists - and the route says
it is unconfigured rather than half-working. The other knobs, all optional:
`GTO_COACH_PROVIDER` (forces one when both keys are present),
`GTO_COACH_MODEL`, `GTO_COACH_EFFORT` (Anthropic only; `medium`, and `low` is
roughly half the spend), `GTO_COACH_MAX_TOKENS` (8000 on Gemini, 3000 on
Anthropic), `GTO_COACH_DAILY_USD`, `GTO_COACH_DAILY_CALLS`,
`GTO_COACH_TIMEOUT` (120).

**Nothing caches the prompt, on purpose.** The system prompt is well under the
shortest prefix any model will cache, so a breakpoint on it would report zero
reads forever and look broken. `cost_micros` prices the cache fields anyway,
because both providers report them and a longer prompt may one day earn them.

**The prompt names Chinmay's actual friends**, alongside their tendencies and
the blurb describing each of them, and on a free tier that is content the
provider may train on. That is a decision taken with the trade in front of it,
not an oversight: the answers are far more use when they say "Sanjay" than when
they say "the CO". If it is ever revisited, the change is one line in
`_players` - drop `name` and let the positions carry it - and nothing else in
the file needs to know.

**Three workers boot at once, and `create_all` is a check-then-CREATE.** On the
first boot after a **new table** is added, all three look, all three see it
missing, and all three issue the CREATE. One wins; the losers used to raise
`table gto_coach already exists`, which killed the worker, halted the gunicorn
master, and left only systemd's automatic restart to bring the service back. The
deploy went green, the box had the right code, and gto was dead for seven seconds
in between, which is the worst shape a failure takes here. It also fires only on
that first boot, so restarting afterwards proves nothing and it reads as a fluke.
`models.ensure_schema` expects the race instead: losing it means somebody else
did the work, so it tries once more and finds everything already there. Anything
that is not that race still raises. **Never call `db.create_all()` directly
here.**

**`gto_decisions.context_json` is the only hand-run migration this service has
ever needed**, and `models.ensure_columns` is what runs it - in code, because a
mapped column the live table lacks makes *every* query against `gto_decisions`
fail, so a forgotten ALTER would not be a coach that does not work, it would be
the review and the stats page down. A hand played before that column existed
cannot get one retroactively and the route says so.

## The session panel, and what "reset" resets

A **fixed sidebar down the left edge** holds the numbers for the sit-down you
are in: profit, hands, VPIP, PFR, 3-bet, saw-flop, WTSD, won-at-showdown, bb/100
and the error count out of the decisions you were marked on. It is **beside the
table rather than on `/stats`** for one reason: a win rate you have to leave the
table to read is one you read after the session it would have changed.

It used to be a bordered card floating in the left gutter, which read as a block
dropped on the page rather than part of it. It is now a column of the room, so
the sidebar is the layout rather than a thing sitting in front of it. It is
**`position: fixed`, not `sticky`**, for a layout reason and not a scrolling one:
a sticky grid item is still sized into its row, so a sidebar a whole viewport
tall made row 1 a viewport tall and pushed the action buttons off the bottom of
the screen. Fixed takes it out of track sizing entirely.

**The felt centres in the window, not in what is left of it.** Giving the room
`var(--side) 1fr` put the felt in the middle of the space to the right of the
sidebar, which is visibly off centre on a wide screen. It is now
`minmax(calc(var(--side) + 16px), 1fr) var(--felt) 1fr` with a `--felt` that
prefers `100vw - 2 * var(--side)`, so both gutters are the same and the fixed
sidebar overlays the left one. **That trade is capped at 900px of felt**: paying
for symmetry with the sidebar's width twice shrinks the table twice as fast, and
under about 900px the seat plates - which are a fixed pixel size - start
colliding with each other and with the board. Below that width the left gutter
clamps to the sidebar and the felt goes back to filling what is left, off centre
but legible. Measured: dead centre from 1366px up, drifting to 94px off at
1180px, and no horizontal overflow at any width.

**`stats._pct` returns a raw float and the panel is the only place that shows
one.** `/stats` formats every percentage with `%.0f`; the sidebar was printing
`v + "%"`, so seven hands played gave `85.71428571428571%` and the number ran out
through the side of the panel. `drawSession`'s `pct` rounds to the hundredth. The
rounding is in the page rather than in `stats.py` because the interval and the
rate are read at full precision by everything else that uses that summary.

It is keyed on the **session, not the account**. Hands are recorded against a
session whether or not anybody is signed in - `record_hand` writes a NULL
`user_id` and carries on - so gating the panel on a user showed a signed-out
player an empty panel over a table they were in the middle of.

`headline()` still refuses to state a rate below 25 hands, and the panel prints
that refusal rather than filling the space with a number. Over one session the
interval is almost always wider than the rate, which is the honest thing for it
to say.

## What the felt itself says

**The dealer, small blind and big blind are markers on the seat, not text in
it.** Every seat prints its position (`UTG`, `HJ`, `CO`) in 10px grey under the
name, and for the three that decide the betting that was not enough to find at a
glance - the button was a small cream dot and the blinds were nothing but that
grey word. `drawSeats` now hangs a coloured disc off the plate: cream `D`, blue
`SB`, gold `BB`. It hangs off the side **facing the middle of the table** - a
seat past halfway across wears it on its left - so it never sits between the seat
and the edge of the window. The `D` is keyed on `state.button` rather than on the
`BTN` position, because the button is what the engine actually moves.

**The bounty streak is a counter that fills, because that is the shape of the
thing it is counting.** It was a gold pill reading "2 in a row", which appeared
from two and said nothing about what it was two of. It is now three black cells
numbered 1 2 3 that light one per win, and from the third they carry the money -
`$1`, `$2`, `$3`, which is `bounty.LADDER` and tops out exactly as the ladder
does. It shows from the first win and only when `bounty_on`, so a table with the
side game switched off carries no sign of it. `bountyPay` in `gto.js` is the only
copy of that ladder outside `bounty.py`; it is three numbers and it is the
seat's, not the review's - every number the review prices still comes from
`bounty.streak_value` on the server.

**The table now says who won it.** It said nothing at all: the pot line went to
"Pot $0.00" and the stacks quietly changed. `Table._result` returns the winners
straight out of `Hand.payouts`, the winning plate lights gold with the money it
took where its chips were, and at a showdown every player still in gets their
hand named under their name. One winner reads "Coach wins $1.90 with a pair of
sixes"; a chopped pot reads "Split - The Rock $70.07 - Coach $67.78". The
amounts are the gross pot each seat took, which is how it is said at a table,
not the profit on the hand.

**The hands are named only when the cards are being shown.** `Hand.to_dict`
serializes `payouts` but not `scores`, so the naming has to be recomputed from
the seats and the board - and `state(reveal=False)`, which is what a plain page
load gets, re-hides every hole card. Recomputing regardless would print "two
pair, queens and fives" beside a face-down hand. So `_result` takes `reveal` and
names nothing without it: reload after a showdown and the winner and the money
survive, the hands do not. `len(h.contenders) > 1` is the showdown test, the
same one `_hand_summary` uses.

**Reset deletes the table, not the record.** The `GtoSession` is closed with its
final stack, the `GtoTable` row goes, and the next request sits you down again at
the full buy-in with a fresh session. Every `GtoHand` already played keeps its
old `session_id` and stays in the lifetime numbers - what restarts is the stack
in front of you and the count beside it, which is what "start again" means at a
home game. It is not owner-gated: it is a table action, and a guest has a table.

## Money, and the two ways it used to be wrong

Integer cents everywhere, as in the engine. Two accounting bugs are worth
knowing about because both produced a *plausible* wrong number:

- **The bounty is settled into `stacks`**, so `stacks - bought_in` includes it.
  The poker win rate must have it subtracted back out or it is measuring a side
  game. `Table._hand_summary` is the single place the two are separated, and
  `stats.py` keeps them apart from there on.
- **`result_cents` is per-hand, not cumulative.** It used to be stored as the
  hero's running profit and differenced on read, which charged the whole of the
  previous session to the first hand of the next one - profit restarts at zero
  at every fresh sit-down.

`sum(stacks) == sum(bought_in)` is an invariant of the whole session: bots
rebuy, and a rebuy that is not recorded in `bought_in` is money created.

`ev_cents` is the same hand with an all-in runout replaced by its equity, paid
out per pot within each pot's own eligible set. It only fires when money went in
with cards still to come - the street of the last action says how much of the
board was out - and is `None` otherwise, because nothing was gambled and the
observed result is already exact.

## Not like the other four services

- **Plain synchronous gunicorn, `-w 3`.** TTR, ERS, KoT and Drive each keep game
  state and socket rooms in process and so are one eventlet worker and can never
  be more. Nothing here is pushed to the browser: you act, the server answers.
  **The whole table lives in the database as JSON**, so any worker can serve any
  request and a deploy does not end anybody's session mid-hand.
- **The bots never sleep on the server.** Think time comes back as a `delay` on
  each event for the browser to pace. A worker held for nine seconds while Bell
  tanks is a worker not serving anybody, and there are three of them.
- **No registration, no login page, no leaderboard.** It signs you in with the
  cookie the rest of cgovind.com already set. That is why it is not in
  `tests/test_no_drift.py`'s `GAMES` - it has no `UserProfile`, no
  `get_effective_name`, no `_player.html` for those checks to compare. It *does*
  carry `visits.py`, byte-identical like the other four, so `VISIT_SERVICES`
  covers it.
- **It has no Elo, and the profile page says so rather than borrowing one.**
  Elo measures you against other people; this is one seat and five bots.
  `accounts/gamestats.py`'s `_gto` returns `elo: None` and a headline of hands
  and bb/100 instead.

## The page, and what it does without asking the server

- **Chips move before the round trip lands.** `applyChips` in `gto.js` does to
  the local state what the engine is about to do to the real one - stack down,
  chips in front, pot up - for the hero the instant they act and for each bot as
  its paced event plays. The server's state overwrites all of it on arrival, so
  a wrong guess lives for one paint and cannot accumulate. **Nothing in there
  may decide anything**: it mirrors an action the server has already been sent,
  it never invents one.
- **A deal is rewound before it is played.** `/api/hand` answers with the table
  *after* every bot up to the hero has acted, so pacing it out over the previous
  hand's table showed a stale felt for as long as the bots took to think.
  `dealt()` reconstructs the moment the cards landed - stack plus what that seat
  has since put in, less its blind - and the events play forward from there. It
  is derived from the answer rather than remembered because the answer is the
  only thing that knows a bot rebought.
- **A seat is rebuilt on every event, so an entrance animation must be earned.**
  `shown`/`shownStack`/`shownCards` exist only to tell a redraw what actually
  changed; without them every card on the table re-deals itself each time
  anybody acts, which reads as a flicker.
- **Once the hero folds, the rest of the hand is rushed.** The server plays the
  whole hand out and answers with every event at once, and the browser used to
  pace all of them at the bot's real think time - so a fold cost a median 10.4s
  and up to 23.4s of watching a pot you are not in (Bell alone tanks for nine
  seconds). `pace()` caps a paced action at `RUSH_MS` once the hero's seat is
  folded, and `drawActions` puts a live **Next hand** button up for the whole
  rush - built enabled rather than through `button`'s `busy`, since the request
  it interrupts is still in flight. Taking it sets `skipRest` and `dealPending`,
  which drain the remaining events at zero delay and deal without opening the
  review drawer just to close it again. **The cap is a ceiling, never a floor**:
  somebody who has already turned the speed slider below it must not find that
  folding made the table slower.
- **The review opens as one row per decision.** Every decision used to print its
  whole ladder - hand, equilibrium, who is in, equity, pot odds, EV, sizing,
  defence - whether or not it was interesting, so three folds in a row were
  three walls of the same arithmetic. Each mark is a `<details>` whose summary
  is what you would sort by: street, what you did, what it cost, the verdict.
  The ladder is unchanged underneath. The provenance `note` on a line is a
  second `<details>` inside that, because the notes are the point of this
  trainer *and* are six sentences about stack depth on a hand that just folded.
- **The bet slider carries chips, not a percentage, and that was a real bug.**
  It used to be a 0-100 range mapped onto `[minimum raise, your whole stack]`,
  which is not a poker size and cannot be made into one: with a 200bb stack the
  100 notches were ~2bb apart, so **2.5bb was not a selectable open**, and the
  hard-coded default of 35 opened for **72bb into a 4bb pot** - $18 at a 25-cent
  blind. The slider is now `min`/`max`/`step` in cents (a quarter blind), the
  pot-fraction chips land on the fraction they name, and `defaultRaiseTo` picks
  the opening number: **2.5bb plus a blind per limper** unopened, **3x the
  current level plus one more per cold caller** facing a raise, and **two thirds
  of the pot** postflop. 2.5bb is not a taste: it is the size every opening
  chart in `ranges.py` is transcribed at, so any other default marks the hero
  against a chart for a raise they did not make.
  - **The limper count excludes the small blind, and that is the equal blinds
    again.** At 0.25/0.25 the SB has already matched the big blind, so
    `committed >= bb` is true of it in a pot nobody has entered - which read as
    one limper and opened every unopened pot to 3.5bb.
  - `dataset.touched` is cleared when the spot changes. It used to persist for
    the life of the page, so one drag pinned *that fraction of min-to-stack* to
    every later decision, which is meaningless across spots.
- **A line may carry a chart, and the line's own text always says the same
  thing.** `Line.chart` is drawn by `chartHtml` - a sizing curve or a bucket
  split - and every number in it is also in the sentence above it, so a chart
  that fails to render cannot take the finding with it. The bucket boxes are
  `flex: <combos> 1 96px`: sized by how many combinations are in each group, but
  never below a width the label fits in, because a bucket holding 11 of 140
  combinations otherwise collapsed to four wrapped lines of unreadable text. The
  chart and the sentence drop an empty group **on the same rule**; kept apart,
  an empty middle bucket vanished from the text and drew a box reading "0
  combinations, 0%".
- **Every keyboard shortcut is a button.** The handler looks the button up by
  `data-key` and clicks it, so a key can never fire an action the table is not
  offering, and the badge on the button cannot drift from the binding. F fold,
  C call (or check, when there is nothing to call), K check, B bet/raise, A and
  1-4 the sizes, N or space to move on, R the review, Escape closes a panel.
  The settings panel takes the keyboard while it is open; the review does not.
- **The deck is drawn by `tools/make_cards.py`**, not downloaded - 52 faces and
  a back at exactly the 240 x 336 the table draws them at. `static/cards/README.md`
  says why the old one went. Do not hand-edit an SVG in there.

## The avatars are the one real hazard

`gto/avatars/` holds photographs of five real, private people. **This repository
is public.** They are gitignored, they must never be committed, and in
production they live at `/home/ubuntu/gto-avatars` - outside the checkout, where
neither a deploy's `git reset --hard` nor a `git clean` can reach them.

`/avatars/<key>` serves them to `GTO_OWNERS` (default `chinmay`) and returns a
**404 to everybody else, not a 403**, because a 403 confirms the file is there.
nginx must not be given a `location /avatars/` alias: that would put them on the
public internet.

## Tests

`scripts/tests.sh gto` - 428 in about 38 seconds, plus three gated suites:

- **`exhaustive`** is the evaluator's proof: all 2,598,960 five-card hands
  scored against an independent sort-and-group implementation *and* every
  textbook category count. ~90s. It is the reason `evaluate()` can be trusted.
- **`calibration`** deals thousands of hands and checks each bot's *measured*
  VPIP and PFR against the numbers written on its profile. A profile saying
  58/31 is a claim; this is the test of it. ~100s.

- **`validation`** is the one described above: `equity.py`, `evaluator.py` and
  `ranges.py` against `eval7` and against published charts. Gated because it
  needs a test-only dependency, not because it is slow.

All three run on `--all` or when the file they cover is dirty. **The runner prints a
line when they are left out**, because a skipped test reads as a pass. The same
CI gap as kot's `strength` marker applies: the check reads the working tree, so
in CI they run only on the manual "every module" dispatch.

`gto` runs **serially**, not under xdist - 47s against 14s on four workers, so
xdist is worth 33s, against ~63s expected cost from the intermittent xdist
deadlock documented in the root `CLAUDE.md`. Same arithmetic as drive, not a
different opinion. If that deadlock is ever fixed, this is the first module to
switch back: the win here is 70% of the runtime.

## Still to do

- **The computed preflop charts know one size per raise**, and the bots open to
  2.2bb where they assume 2.5bb and three-bet to about 6.6bb where they assume 8 to
  11bb. So most three-bet pots go to the price. Solving with the sizes this table
  uses would fix it.
- **The workbench's chart menu** (`solver/web/presets.py`) still lists `ranges.py`.
- **`solved` covers only streets that began heads-up.** A pot that was three-way
  on the flop and heads-up on the turn is solved from the turn, with your range
  not narrowed by what you did before, and the line says so.
- **Three or more players have no equilibrium answer** and will not get one.
- **The browser's values for options a hand never takes are floors.** Exposing
  best-response values in `solver/src/wasm.cc` would fix it.
- **`calibration` fails and did before any of this**: Sanjay plays 43.8% against
  a profile of 50, outside the 6 point tolerance.

## Deploy

`deploy/gto.service`, gunicorn on `127.0.0.1:5006`, nginx block at the foot of
`deploy/nginx.conf`. Its `.env` shares TTR's `SECRET_KEY` and points
`DATABASE_URL` at the shared SQLite file, and must set `GTO_AVATAR_DIR` to the
directory outside the checkout. The bring-up is by hand over SSH, like the other
game subdomains - `deploy/setup.sh` only installs the website service.
