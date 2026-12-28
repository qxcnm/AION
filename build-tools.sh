#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C
source ./native-build.sh

modes=(pack check layout encode compile batch input output effects object)
platform_sources=(build-tools.sh native-build.sh check-ir.c flat-source.h decimal.h rows.h pe-image.h integer-pe.h batch-pe.h effects.h step-coff.h)
platform_files=("${modes[@]/%/.platform.obj}")
common=(ir-codec validate-record)
front=(parse-digit parse-block parse-cell)
layout=(layout-width layout-scan layout-fixup)
encoders=(encode-imm encode-slot encode-flow)
components=("${common[@]}" "${front[@]}" "${layout[@]}" "${encoders[@]}" layout-coff layout-image layout-batch effect-slot effect-edge)

platform_pin() {
    local sources objects
    sources=$(sha256sum -- "${platform_sources[@]}") || return 1
    objects=$(cd -- "$1" && sha256sum -- "${platform_files[@]}") || return 1
    printf '%s\n%s\n' "$sources" "$objects" | sha256sum | cut -c1-64
}

build_tool() {
    local mode=$1
    local files=("${common[@]}") defs=()
    case $mode in
        pack) files+=("${front[@]}"); defs=(-DAION_PACK) ;;
        input) files=(parse-digit); defs=(-DAION_INPUT) ;;
        output) files=(ir-codec); defs=(-DAION_OUTPUT) ;;
        check) ;;
        effects) files+=(parse-block effect-slot effect-edge); defs=(-DAION_EFFECTS) ;;
        layout) files+=("${layout[@]}"); defs=(-DAION_LAYOUT) ;;
        encode|compile|batch|object)
            files+=("${layout[@]}" "${encoders[@]}")
            defs=(-DAION_LAYOUT -DAION_ENCODE)
            if [[ $mode != encode ]]; then defs+=(-DAION_COMPILE); fi
            if [[ $mode == compile ]]; then
                files+=(layout-image)
            elif [[ $mode == batch ]]; then
                files+=(layout-batch)
                defs+=(-DAION_BATCH)
            elif [[ $mode == object ]]; then
                files+=(layout-coff)
                defs+=(-DAION_OBJECT)
            fi
            ;;
        *) die 'unknown tool' ;;
    esac
    local platform="$out/$mode.platform.obj"
    if [[ $action == prepare ]]; then
        artifacts+=("$mode.platform.obj")
        timeout 30s gcc "${flags[@]}" -nostdlib -c "${defs[@]}" -o "$platform" check-ir.c
        return
    fi
    local objects=() name
    for name in "${files[@]}"; do objects+=("$out/$name.obj"); done
    artifacts+=("aion-$mode.exe")
    if [[ $action == reuse ]]; then
        timeout 30s ld -m i386pep -Bdynamic -s --no-insert-timestamp --entry=start -o "$out/aion-$mode.exe" "$platform" "${objects[@]}" -lkernel32
    else
        timeout 30s gcc "${flags[@]}" -nostdlib -Wl,--entry=start -s "${defs[@]}" -o "$out/aion-$mode.exe" check-ir.c "${objects[@]}" -lkernel32
    fi
}

if [[ $# -eq 1 && $1 == --prepare-platform ]]; then
    action=prepare
    begin_stage "${platform_sources[@]}"
    for mode in "${modes[@]}"; do build_tool "$mode"; done
    pin=$(platform_pin "$out")
    printf '%s %s\n' "$out" "$pin"
    exit 0
fi

action=full
if [[ ${1:-} == --named ]]; then named=1; shift; fi
if [[ $# -eq 4 && $2 == --reuse ]]; then
    action=reuse
    [[ $3 =~ ^aion-run-[a-zA-Z0-9]{6}$ && -d $3 && ! -L $3 ]] || die 'invalid platform directory'
    [[ $4 =~ ^[0-9a-f]{64}$ ]] || die 'expected a trusted platform pin'
elif [[ $# -ne 1 ]]; then
    die 'usage: bash build-tools.sh --prepare-platform | [--named] <tools> [--reuse <platform> <pin>]'
fi
begin_build "$1" "${platform_sources[@]}" "${components[@]/%/.aion}"
if [[ $action == reuse ]]; then
    # Verify only the private copies later passed to ld, using a pin supplied outside the cache.
    for file in "${platform_files[@]}"; do
        require_file "$3/$file"
        (( $(wc -c < "$3/$file") <= 1048576 )) || die 'oversized platform object'
        scratch+=("$file")
        cp -- "$3/$file" "$out/$file"
    done
    pin=$(platform_pin "$out")
    [[ $pin == "$4" ]] || die 'platform pin mismatch'
fi
for name in "${components[@]}"; do component "$name"; done
for mode in "${modes[@]}"; do build_tool "$mode"; done
printf '%s\n' "$out"
