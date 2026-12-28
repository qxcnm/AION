#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C
source ./native-build.sh

[[ $# -eq 1 ]] || die 'usage: bash build-tools.sh <local tool directory>'
common=(ir-codec validate-record)
front=(parse-digit parse-block parse-cell)
backend=(layout-width layout-scan layout-fixup encode-imm encode-slot encode-flow)
components=("${common[@]}" "${front[@]}" "${backend[@]}")
begin_build "$1" check-ir.c flat-source.h step-coff.h "${components[@]/%/.aion}"
for name in "${components[@]}"; do component "$name"; done

link_tool() {
    local mode=$1
    local files=("${common[@]}") defs=()
    case $mode in
        pack) files+=("${front[@]}"); defs=(-DAION_PACK) ;;
        object) files+=("${backend[@]}"); defs=(-DAION_LAYOUT -DAION_ENCODE -DAION_COMPILE -DAION_OBJECT) ;;
        *) die 'unknown tool' ;;
    esac
    local objects=() name
    for name in "${files[@]}"; do objects+=("$out/$name.obj"); done
    artifacts+=("aion-$mode.exe")
    timeout 30s gcc "${flags[@]}" -nostdlib -Wl,--entry=start -s "${defs[@]}" -o "$out/aion-$mode.exe" check-ir.c "${objects[@]}" -lkernel32
}
link_tool pack
link_tool object
printf '%s\n' "$out"
