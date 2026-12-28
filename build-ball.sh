#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C

die() { printf '%s\n' "$1" >&2; exit 1; }
if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && ${2:-} != --verify ) ]]; then
    die 'usage: bash build-ball.sh <local tool directory> [--verify]'
fi
tools=$1
[[ $tools == . || $tools =~ ^[a-zA-Z0-9_-]+$ ]] || die 'expected a local tool directory name'
[[ -d $tools && ! -L $tools ]] || die 'invalid tool directory'
inputs=("$tools/aion-pack.exe" "$tools/aion-object.exe" start.aion ball.aion window.c)
if [[ ${2:-} == --verify ]]; then inputs+=(verify-ball.c); fi
for file in "${inputs[@]}"; do
    [[ -f $file && ! -L $file ]] || die "invalid input: $file"
done
out=$(mktemp -d aion-run-XXXXXX)
cleanup() {
    local status=$?
    rm -f -- "$out/start.raw" "$out/ball.raw"
    if ((status != 0)); then
        rm -f -- "$out/start.obj" "$out/ball.obj" "$out/AION.exe" "$out/probe.exe"
        rmdir -- "$out"
    fi
}
trap cleanup EXIT
export TMP="$(cygpath -am "$out")"
export TEMP="$TMP" TMPDIR="$TMP"

component() {
    local source=$1 symbol=$2 raw="$out/$1.raw" obj="$out/$1.obj"
    local size length tail
    local -a h
    timeout 10s "./$tools/aion-pack.exe" < "$source.aion" | timeout 10s "./$tools/aion-object.exe" > "$raw"
    size=$(wc -c < "$raw")
    ((size >= 100 && size <= 792)) || die 'invalid object size'
    read -ra h <<< "$(od -An -v -tu4 -N60 -w60 "$raw")"
    length=${h[9]}
    ((h[0] == 0x18664 && h[1] == 0 && h[2] == size - 32 && h[3] == 1 && h[4] == 0 &&
      h[5] == 0x7865742e && h[6] == 0x74 && h[7] == 0 && h[8] == 0 && h[10] == 60 &&
      h[11] == 0 && h[12] == 0 && h[13] == 0 && h[14] == 0x60500020 &&
      length >= 6 && length <= 699 && size == 92 + ((length + 3) / 4) * 4)) || die 'unexpected COFF headers'
    tail=$(od -An -v -tx1 -j "$((size - 32))" "$raw" | tr -d '[:space:]')
    [[ $tail == 0000000004000000000000000100200002000e00000061696f6e5f7374657000 ]] || die 'unexpected COFF symbol'

    # Equal-length names avoid objcopy padding the code section when rewriting COFF.
    dd if="$raw" of="$obj" bs=1 count="$((size - 10))" status=none
    printf '%s\0' "$symbol" >> "$obj"
    cmp -n "$((size - 10))" "$raw" "$obj"
    [[ $(wc -c < "$obj") -eq $size && $(nm -g "$obj" | tr -d '\r') == "0000000000000000 T $symbol" ]] || die 'symbol rename failed'
}

component start aion_init
component ball aion_tick
flags=(-std=c11 -m64 -Os -Wall -Wextra -Werror -Wl,--no-insert-timestamp)
libs=("$out/start.obj" "$out/ball.obj" -lgdi32 -luser32 -lkernel32)
timeout 30s gcc "${flags[@]}" -mwindows -nostdlib -Wl,--entry=start -s -o "$out/AION.exe" window.c "${libs[@]}"
if [[ ${2:-} == --verify ]]; then
    timeout 30s gcc "${flags[@]}" -o "$out/probe.exe" verify-ball.c "${libs[@]}"
fi
printf '%s\n' "$out"
