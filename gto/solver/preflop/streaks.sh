#!/bin/bash
# Every bounty state, solved twice and averaged.
#   streaks.sh PREFLOP_BINARY ABS SEED1_CHECKPOINT SEED2_CHECKPOINT OUTDIR [EPOCHS]
# At most one player can be on a streak (everybody else lost the last hand), so
# seat x length 1, 2, 3, 4+ and "nobody" is every state there is: 25 of them.
# Each solve is warm-started from a different solve of the plain game. The two are
# kept (STATE.s1.json, STATE.s2.json) as each other's check; STATE.json is the average.
# Environment, all optional: STATES="even UTG:1" does only those; EVEN_EPOCHS; DEALS
# and LEARN are how many deals price each action and how many epochs the best response
# trains first (EV gaps smaller than their error are flagged, so few deals means many
# flags); THREADS; NICE; KEEP=1 keeps each seed's checkpoint (1.9GB each).
set -e
BIN=$1 ABS=$2 B1=$3 B2=$4 OUT=$5 EPOCHS=${6:-120}; HERE=$(cd "$(dirname "$0")" && pwd); mkdir -p "$OUT"
go() { cmd=$1; shift; nice -n "${NICE:-5}" "$BIN" "$cmd" abs="$ABS" game=equal limps=2 floor=0.15 threads="${THREADS:-2}" per=20000 "$@"; }
run() { # state bonuses [epochs warm]
    [ -s "$OUT/$1.json" ] && return 0
    [ -n "$STATES" ] && [[ " $STATES " != *" $1 "* ]] && return 0
    local k=1 b log="$OUT/$1.log"; : > "$log"
    for b in "$B1" "$B2"; do
        rm -f "$OUT/t$k.bin"
        go solve minutes=999 seed=$((20 + k)) warm="${4:-20}" epochs="${3:-$EPOCHS}" eps0=0.03 epsepochs=30 saveevery=999 from="$b" ckpt="$OUT/t$k.bin" bonus="$2" >> "$log" 2>&1
        go export ckpt="$OUT/t$k.bin" deals=30000 minreach=1e-4 bonus="$2" out="$OUT/$1.s$k.json" >> "$log" 2>&1
        k=$((k + 1))
    done
    go merge from="$OUT/t1.bin,$OUT/t2.bin" ckpt="$OUT/t0.bin" bonus="$2" >> "$log" 2>&1
    go br brepochs="${LEARN:-0}" ckpt="$OUT/t0.bin" deals="${DEALS:-300000}" minreach=1e-4 bonus="$2" out="$OUT/tmp.json" >> "$log" 2>&1
    if [ -n "$KEEP" ]; then for k in 1 2; do mv "$OUT/t$k.bin" "$OUT/$1.s$k.bin"; done; fi
    mv "$OUT/tmp.json" "$OUT/$1.json"; echo "state $1 done"
}
V=($(cd "$HERE/../.." && python3 -c "import bounty; print(*(round(bounty.streak_value(s, 5), 3) for s in range(5)))"))
# The state most hands are played in, and close to the plain game, so it gets longer.
run even "${V[0]},${V[0]},${V[0]},${V[0]},${V[0]},${V[0]}" "${EVEN_EPOCHS:-$((EPOCHS * 5 / 2))}" 100
SEATS=(UTG HJ CO BTN SB BB)
for k in 2 1 3 4; do for i in 3 2 0 1 4 5; do
    b=(${V[0]} ${V[0]} ${V[0]} ${V[0]} ${V[0]} ${V[0]}); b[$i]=${V[$k]}
    run "${SEATS[$i]}:$k" "$(IFS=,; echo "${b[*]}")"
done; done
rm -f "$OUT"/t?.bin
echo "all states done"
