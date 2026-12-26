#!/bin/bash
# queue.sh TRK_DIR BEST_DIR SECS JOBS [beam args] < slugs     search each track, one core a job
# Every job starts from the best lap so far, so it can be run again and again.
D=$(cd "$(dirname "$0")" && pwd); T=$1 O=$2 S=$3 J=$4; shift 4; mkdir -p "$O/log"
export D T O S; export X="$*"
xargs -P "$J" -I{} bash -c 'L=(); [ -s "$O/{}" ] && L=(--lap "$O/{}"); nice -n 5 "$D/build/beam" "$T/{}.trk" "$O/{}" "${L[@]}" --passes 999 --secs $S --threads 1 --seed $RANDOM $X >> "$O/log/{}" 2>&1; tail -1 "$O/log/{}"'
