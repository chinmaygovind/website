#!/bin/sh
# Builds web/engine.js: the solver as WebAssembly, twice (plain and relaxed SIMD), in base64
# so that the page needs no server that knows the .wasm type. Needs em++ on PATH or in $EMCC.
set -e
cd "$(dirname "$0")"; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
for k in plain relaxed; do
  X=; [ $k = relaxed ] && X=-mrelaxed-simd
  # The default stack is 64KB, which this code overruns; it sits below the data, so an overrun traps.
  ${EMCC:-em++} ../src/wasm.cc -o "$T/$k.wasm" -std=c++20 -O3 -ffast-math -msimd128 $X -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=1 --no-entry -sSTANDALONE_WASM -sPURE_WASI=0 \
    -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=4MB -Wl,--stack-first -sINITIAL_MEMORY=32MB -Wno-psabi -Wno-vla-cxx-extension -Wno-unused-function -Wno-deprecated-builtins $EXTRA
done
{ echo "// Built by build.sh from ../src. Do not edit."; for k in plain relaxed; do printf 'self.ENGINE_%s="%s";\n' $k "$(base64 -w0 "$T/$k.wasm")"; done; } > engine.js
[ -n "$KEEP" ] && cp "$T"/*.wasm "$KEEP"
ls -l engine.js
