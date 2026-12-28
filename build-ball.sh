#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C
source ./native-build.sh

if [[ ${1:-} == --named ]]; then named=1; shift; fi
steps=(start ball)
defs=()
if [[ ${1:-} == --reflect ]]; then
    steps=(start ball-steer ball-reflect)
    defs=(-DAION_REFLECT)
    shift
fi
if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && ${2:-} != --verify ) ]]; then
    die 'usage: bash build-ball.sh [--named] [--reflect] <local tool directory> [--verify]'
fi
if [[ ${2:-} == --verify ]]; then require_file verify-ball.c; fi
begin_build "$1" window.c "${steps[@]/%/.aion}"
flags+=("${defs[@]}")
libs=()
for step in "${steps[@]}"; do
    component "$step"
    libs+=("$out/$step.obj")
done
libs+=(-lgdi32 -luser32 -lkernel32)
artifacts+=(AION.exe)
timeout 30s gcc "${flags[@]}" -mwindows -nostdlib -Wl,--entry=start -s -o "$out/AION.exe" window.c "${libs[@]}"
if [[ ${2:-} == --verify ]]; then
    artifacts+=(probe.exe)
    timeout 30s gcc "${flags[@]}" -o "$out/probe.exe" verify-ball.c "${libs[@]}"
fi
printf '%s\n' "$out"
