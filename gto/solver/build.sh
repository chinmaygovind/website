#!/bin/sh
# Builds gtoprice, the binary the trainer runs.
#
#   ./build.sh            for this machine, into solver/gtoprice (gitignored)
#   ./build.sh release    the one that is committed: static, for any x86-64 with
#                         AVX2 (2013 on), into solver/bin, with its checksum and
#                         the checksum of the sources it was built from
#   ./build.sh check      is the committed one built from these sources?
set -e
cd "$(dirname "$0")"
sums() { cat src/query.cc src/price.h src/model.h src/solver.h src/spot.h src/cards.h src/vec.h | sha256sum | cut -d' ' -f1; }
BIN=bin/gtoprice-x86-64-v3
CXX=${CXX:-clang++}
FLAGS="-std=c++20 -O3 -ffast-math -Wall -Wno-psabi -Wno-vla-cxx-extension -pthread"
case "$1" in
  "") $CXX $FLAGS -march=native -o gtoprice.new src/query.cc && mv gtoprice.new gtoprice ;;
  release)
    mkdir -p bin
    $CXX $FLAGS -march=x86-64-v3 -static -s -o $BIN src/query.cc
    { sha256sum $BIN | cut -d' ' -f1; sums; } > $BIN.sha256 ;;
  check)
    [ "$(sha256sum $BIN | cut -d' ' -f1)" = "$(sed -n 1p $BIN.sha256)" ] || { echo "$BIN is not the file its checksum was taken of"; exit 1; }
    [ "$(sums)" = "$(sed -n 2p $BIN.sha256)" ] || { echo "$BIN was built from other sources: run solver/build.sh release"; exit 1; } ;;
  *) echo "usage: build.sh [release|check]"; exit 2 ;;
esac
