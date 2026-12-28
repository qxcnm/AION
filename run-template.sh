#!/usr/bin/env bash
set -Eeuo pipefail
export LC_ALL=C PATH=/usr/bin
stage=setup
context=
many=0

fail() {
    printf '{"ok":false,"stage":"%s",%s"error":"%s"}\n' "$stage" "$context" "$1"
    exit "${2:-1}"
}

reject() {
    local status=$1 error
    if [[ $status == 124 ]]; then fail 'timeout'; fi
    error=$(<error.json)
    if [[ ( $status == 1 || $status == 2 ) && $error == '{"ok":false,"error":'*'}' && $error != *$'\n'* ]]; then
        printf '{"stage":"%s",%s%s\n' "$stage" "$context" "${error:1}"
        exit "$status"
    fi
    fail 'native tool failed'
}

cleanup() {
    cd -- "$base"
    rm -f -- "$work"/{aion-{pack,input,encode,batch,output,effects}.exe,error.json,batches.jsonl,rows.{1..8}.bin,program.ir,second.ir,pair.ir,program.exe,result.bin}
    rmdir -- "$work"
}

check_tools() {
    sha256sum -c --status - <<'PINS' || fail 'tool integrity mismatch'
@PINS@
PINS
}

trap 'fail "runner failed"' ERR
effects=0
if [[ ${1:-} == --pruned-ir ]]; then
    effects=3; shift
    exec 3>&1 1>&2
    [[ ! -t 3 ]] || fail 'redirect binary IR to a file or pipe' 2
elif [[ ${1:-} == --effects ]]; then effects=1; shift
elif [[ ${1:-} == --constants ]]; then effects=2; shift
elif [[ ${1:-} == --many ]]; then many=1; shift
fi
pair=0
if [[ ${1:-} == --pair ]]; then pair=1; shift; fi
(( $# == 1 + pair )) || fail 'usage: bash run.sh [--many | --effects | --constants | --pruned-ir] (source.aion | --pair first.aion second.aion)' 2
sources=()
for file in "$@"; do
    if ((pair)); then context="\"program\":$((${#sources[@]} + 1)),"; fi
    [[ $file =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,80}\.aion$ && -f $file && ! -L $file ]] || fail 'expected a local AION source file' 2
    sources+=("$PWD/$file")
done
context=
source_path=${sources[0]}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
base=$PWD
work=$(mktemp -d aion-run-XXXXXX)
trap cleanup EXIT
for tool in aion-{pack,input,encode,batch,output,effects}.exe; do
    [[ -f $tool && ! -L $tool ]] || fail 'missing or invalid tool'
    dd if="$tool" of="$work/$tool" bs=65537 count=1 status=none
done
cd -- "$work"
check_tools

stage=source
frame=program.ir
if ((pair)); then context='"program":1,'; fi
timeout 7s ./aion-pack.exe < "$source_path" > program.ir 2> error.json || reject "$?"
if ((pair)); then
    context='"program":2,'
    timeout 7s ./aion-pack.exe < "${sources[1]}" > second.ir 2> error.json || reject "$?"
    context=
    frame=pair.ir
    { printf '\002'; dd if=program.ir status=none; dd if=second.ir status=none; } > pair.ir
fi
if ((effects)); then
    stage=effects
    if ((effects == 3)); then
        { printf 'P\n'; dd if="$frame" status=none; } | timeout 7s ./aion-effects.exe >&3 2> error.json || reject "$?"
        exit 0
    elif ((effects == 2)); then
        report=$({ printf 'C\n'; dd if="$frame" status=none; } | timeout 7s ./aion-effects.exe) || fail 'constant analysis failed'
    else
        report=$(timeout 7s ./aion-effects.exe < "$frame") || fail 'slot analysis failed'
    fi
    printf '%s\n' "$report"
    exit 0
fi
stage=input
if ((many)); then
    limit=$((8 * (24576 + 2)))
    timeout 7s dd of=batches.jsonl bs=$((limit + 1)) count=1 iflag=fullblock status=none || fail 'batch stream read failed or timed out'
    size=$(wc -c < batches.jsonl)
    ((size > 0 && size <= limit)) || fail 'expected 1..8 bounded JSON lines' 2
    # Bash normally discards NUL bytes while reading lines.
    if IFS= read -r -d '' payload < batches.jsonl; then fail 'NUL in batch stream' 2; fi
    ((${#payload} == size)) || fail 'incomplete batch stream'
    unset payload
    batches=0
    while IFS= read -r line || [[ -n $line ]]; do
        ((++batches))
        context="\"batch\":$batches,"
        ((batches <= 8)) || fail 'expected 1..8 batches' 2
        line=${line%$'\r'}
        ((${#line} <= 24576)) || fail 'expected at most 24576 JSON bytes per batch' 2
        if ((batches > 1)); then check_tools; fi
        printf '%s' "$line" | timeout 7s ./aion-input.exe > "rows.$batches.bin" 2> error.json || reject "$?"
    done < batches.jsonl
    context=
else
    batches=1
    timeout 7s ./aion-input.exe > rows.1.bin 2> error.json || reject "$?"
fi
for ((i = 1; i <= batches; ++i)); do
    bytes=$(wc -c < "rows.$i.bin")
    ((bytes >= 32 && bytes <= 8192 && bytes % 32 == 0)) || fail 'invalid state size'
    sizes[i]=$bytes
done

stage=encode
pattern='^\{"ok":true,"instructions":([1-9][0-9]?),"codeHex":"([0-9a-f]+)","stepBytes":([1-9][0-9]{0,2}),'
encode() {
    local report n hex bytes
    report=$(timeout 7s ./aion-encode.exe < "$1") || fail 'encoding failed'
    [[ $report =~ $pattern ]] || fail 'invalid encoding report'
    n=${BASH_REMATCH[1]} hex=${BASH_REMATCH[2]} bytes=${BASH_REMATCH[3]}
    ((n <= 64 && bytes >= 6 && bytes <= 699 && ${#hex} == 2 * bytes)) || fail 'encoding outside limits'
    [[ $hex == b8*c3 ]] || fail 'invalid step boundaries'
    count=$((count + n))
    code+=${hex%??}
}
count=0 code=
if ((pair)); then context='"program":1,'; fi
encode program.ir
if ((pair)); then
    context='"program":2,'
    encode second.ir
    context=
fi
code+=c3
length=$((${#code} / 2))
((length <= 699)) || fail 'combined step exceeds 699 bytes' 2

stage=compile
timeout 7s ./aion-batch.exe < "$frame" > program.exe 2> error.json || fail 'compilation failed'
stage=verify
# Only the text length, verified step and zero padding vary inside each seed template.
size=$((428 + length))
blocks=$(((size + 511) / 512))
case $blocks in
# @TEMPLATES@
    *) fail 'invalid layout' ;;
esac
printf -v field '%02x%02x0000' "$((size & 255))" "$((size >> 8))"
printf -v padding '%*s' "$((2 * (blocks * 512 - size)))" ''
expected=$prefix$field$entry$code${padding// /0}$metadata
results=()
for ((i = 1; i <= batches; ++i)); do
    stage=verify
    if ((many)); then
        context="\"batch\":$i,"
        check_tools
    fi
    [[ -f program.exe && ! -L program.exe ]] || fail 'missing batch image'
    actual=$(od -An -tx1 -v -N2561 program.exe | tr -d '[:space:]')
    [[ $actual == "$expected" ]] || fail 'batch image mismatch'

    stage=execute
    dd if="rows.$i.bin" status=none | timeout 2s ./program.exe | dd of=result.bin status=none || fail 'batch execution failed'
    [[ $(wc -c < result.bin) -eq $((sizes[i] / 32 * 36)) ]] || fail 'result count mismatch'
    stage=output
    result=$(timeout 7s ./aion-output.exe < result.bin 2> error.json) || fail 'invalid result stream'
    [[ $result == '{"ok":true,"rows":['*']}' ]] || fail 'invalid result JSON'
    if ((many)); then
        rows=${result#'{"ok":true,"rows":'}
        results+=("${rows%\}}")
    fi
done
if ((many)); then
    IFS=,
    printf '{"instructions":%s,"stepBytes":%s,"ok":true,"batches":[%s]}\n' "$count" "$length" "${results[*]}"
else
    printf '{"instructions":%s,"stepBytes":%s,%s\n' "$count" "$length" "${result:1}"
fi
