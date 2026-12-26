# solver/ - the contract

Heads-up postflop no-limit hold'em. Everything that builds a spot, solves one,
or checks one agrees on this file and on nothing else.

**Clean room.** postflop-solver and TexasSolver are AGPL. Nobody writing code
in this directory reads their source. They are benchmarked as binaries, outside
this repository, by somebody who writes none of this.

## 1. The spot file

Plain text, one `key value` per line, `#` starts a comment, keys in any order.

    board Qs8h5h          3, 4 or 5 cards: rank 23456789TJQKA, suit cdhs
    pot 55                integer chips in the middle at the start
    stack 950             integer chips each player still has behind
    oop 22+,A2s+,AJo:0.5  range of the player who acts first
    ip  22+,K9s-K6s,AhKd
    rake 0 0              fraction, cap in chips (optional, default 0 0)
    flop.oop.bet 33,75    percent of pot; also `turn.` `river.` and `.ip.`
    flop.ip.raise 60      percent of the pot after calling; `a` means all-in
    add_allin 0           see below
    force_allin 0.15
    raise_cap 99          bets plus raises allowed per street
    winbonus 0 0          chips of side money oop / ip gets for winning the pot
    losebonus 0 0         the same for not winning it (a chop pays neither)

Range tokens: `AA`, `22+`, `99-66`, `AKs`, `AKo`, `AK`, `A2s+` (raises the lower
card up to one below the higher), `K9s-K6s`, `AhKd`, each with an optional
`:weight` in 0..1. A later token overrides an earlier one.

## 2. The betting tree, exactly

`c[p]` is what p has put in since the start, `pot` the starting pot. OOP acts
first on every street. Facing nothing: check, then each bet. Facing a bet: fold,
call, then each raise. A check behind or a call ends the street; when both are
all-in the rest of the board is dealt with no more betting.

- `max = stack - c[opponent]` is what can go in on top of a call. If it is 0
  there is no bet or raise.
- P = pot + 2*c[opponent], the pot after calling (just the pot when facing
  nothing). A size of f percent adds x = round(f/100*P) (half rounds up) on top
  of the call.
- x is at least the last bet or raise increment on this street, and at least 1.
- Forced all-in: if max - x <= force_allin * (P + 2x), then x = max.
- `a` in a list is x = max. If `max <= add_allin * P`, x = max is added too.
- Every x is clipped to max. Duplicates are removed. Ascending order.
- Once raise_cap bets and raises are in on a street, no more are offered.

## 3. Payoffs

Measured from the start of the spot, in chips, half the starting pot being each
player's: the winner of a pot in which both put in c gets +pot/2 + c, less rake,
the loser -pot/2 - c, a chop 0 less half the rake. A player who folds loses
pot/2 plus what they put in; the uncalled part of the other's bet goes back.
Rake is min(cap, fraction * (pot + 2c)) taken from every pot, including one that
ends in a fold on the flop or later. Bonuses are added per player on top.

Deals are weighted by the product of the two range weights over non-overlapping
combinations. Turn cards are uniform over the 45 unseen, rivers over 44.

**Exploitability** is ((BR0 - EV0) + (BR1 - EV1)) / 2 as a percentage of the
starting pot, where BR is the value of a best response to the other's average
strategy. With no rake and no bonuses EV0 + EV1 = 0.

## 4. The strategy file, which is how a solve is checked

Little-endian. First a uint32 length L, then L bytes of UTF-8 JSON, then zero
bytes up to the next multiple of 64, then the data. JSON:

    {"format":"gtosolve-1",
     "spot": "<the spot file verbatim>",
     "hands": [["AsAh",...],["..."]],           per player, order used below
     "weights": [[1.0,...],[...]],
     "nodes": [{"type":"act","player":0,"street":0,"c":[0,0],
                "actions":[["check",0],["bet",18]],   the number is c[player]
                "children":[1,7],"offset":0}, ...      after the action
               {"type":"fold","player":0,...},   player is who folded
               {"type":"showdown",...}, {"type":"allin",...},
               {"type":"chance","street":0,"children":[9]}],
     "turns":  [{"card":"2c","rep":0,"perm":"cdhs"}, ...],
     "rivers": [{"turn":"2c","card":"3d","rep":5,"perm":"dchs"}, ...],
     "turn_reps":36, "river_reps":1429}

An action is `fold`, `check`, `call`, `bet` or `raise`, or `allin` for a bet or
raise of the whole stack. A size is worked out exactly, in decimal: 57% of 50 is
28.5 and rounds to 29. `add_allin` and `force_allin` default to 0, `raise_cap` to 99.

`street` counts from the board the spot starts on: 0 is the first street
played. A node at depth 0 has one block, at depth 1 one per dealt card, at depth
2 one per ordered (turn, river). For a spot starting on the turn only `turns`
is present (it lists the river cards); on the river neither is.

A block is na * nh uint16, action-major (all hands of action 0 first), each
probability * 65535, starting at data byte
`2 * (offset + rep * na * nh)`. Divide by the column sum; a column of zeros is
uniform. Values for hands that hold a board card are meaningless.

`rep` is which stored block to use and `perm` how to read it: the block for the
real runout is the stored block with every suit s of the hand you hold replaced
by perm[index of s in "cdhs"]. So the strategy of hand h on that runout is the
stored strategy of hand perm(h). A checker must satisfy itself that this is
well-defined; it may not assume it.
