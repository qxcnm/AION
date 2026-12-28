#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C
source ./native-build.sh

[[ $# -eq 1 ]] || die 'usage: bash build-tools.sh <local tool directory>'
common=(ir-codec validate-record)
front=(parse-digit parse-block parse-cell)
layout=(layout-width layout-scan layout-fixup)
encoders=(encode-imm encode-slot encode-flow)
components=("${common[@]}" "${front[@]}" "${layout[@]}" "${encoders[@]}")
begin_build "$1" check-ir.c flat-source.h integer-pe.h step-coff.h "${components[@]/%/.aion}"
for name in "${components[@]}"; do component "$name"; done

link_tool() {
    local mode=$1
    local files=("${common[@]}") defs=()
    case $mode in
        pack) files+=("${front[@]}"); defs=(-DAION_PACK) ;;
        check) ;;
        layout) files+=("${layout[@]}"); defs=(-DAION_LAYOUT) ;;
        encode|compile|object)
            files+=("${layout[@]}" "${encoders[@]}")
            defs=(-DAION_LAYOUT -DAION_ENCODE)
            if [[ $mode != encode ]]; then defs+=(-DAION_COMPILE); fi
            if [[ $mode == object ]]; then defs+=(-DAION_OBJECT); fi
            ;;
        *) die 'unknown tool' ;;
    esac
    local objects=() name
    for name in "${files[@]}"; do objects+=("$out/$name.obj"); done
    artifacts+=("aion-$mode.exe")
    timeout 30s gcc "${flags[@]}" -nostdlib -Wl,--entry=start -s "${defs[@]}" -o "$out/aion-$mode.exe" check-ir.c "${objects[@]}" -lkernel32
}
for mode in pack check layout encode compile object; do link_tool "$mode"; done
printf '%s\n' "$out"
