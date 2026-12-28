#!/usr/bin/env bash
set -Eeuo pipefail
export LC_ALL=C PATH=/usr/bin
stage=setup

fail() {
    printf '{"ok":false,"stage":"%s","error":"%s"}\n' "$stage" "$1"
    exit "${2:-1}"
}

reject() {
    local status=$1 error
    if [[ $status == 124 ]]; then fail 'timeout'; fi
    error=$(<error.json)
    if [[ ( $status == 1 || $status == 2 ) && $error == '{"ok":false,"error":'*'}' && $error != *$'\n'* ]]; then
        printf '{"stage":"%s",%s\n' "$stage" "${error:1}"
        exit "$status"
    fi
    fail 'native tool failed'
}

cleanup() {
    cd -- "$base"
    rm -f -- "$work"/{aion-{pack,input,encode,batch,output}.exe,error.json,rows.bin,program.ir,program.exe,result.bin}
    rmdir -- "$work"
}

trap 'fail "runner failed"' ERR
[[ $# == 1 ]] || fail 'usage: bash run.sh source.aion < rows.json' 2
[[ $1 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,80}\.aion$ && -f $1 && ! -L $1 ]] || fail 'expected a local AION source file' 2
source_path=$PWD/$1
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
base=$PWD
work=$(mktemp -d aion-run-XXXXXX)
trap cleanup EXIT
for tool in aion-{pack,input,encode,batch,output}.exe; do
    [[ -f $tool && ! -L $tool ]] || fail 'missing or invalid tool'
    dd if="$tool" of="$work/$tool" bs=65537 count=1 status=none
done
cd -- "$work"
sha256sum -c --status - <<'PINS' || fail 'tool integrity mismatch'
@PINS@
PINS

stage=source
timeout 7s ./aion-pack.exe < "$source_path" > program.ir 2> error.json || reject "$?"
stage=input
timeout 7s ./aion-input.exe > rows.bin 2> error.json || reject "$?"
bytes=$(wc -c < rows.bin)
((bytes >= 32 && bytes <= 8192 && bytes % 32 == 0)) || fail 'invalid state size'

stage=encode
report=$(timeout 7s ./aion-encode.exe < program.ir) || fail 'encoding failed'
pattern='^\{"ok":true,"instructions":([1-9][0-9]?),"codeHex":"([0-9a-f]+)","stepBytes":([1-9][0-9]{0,2}),'
[[ $report =~ $pattern ]] || fail 'invalid encoding report'
count=${BASH_REMATCH[1]} code=${BASH_REMATCH[2]} length=${BASH_REMATCH[3]}
((count <= 64 && length >= 6 && length <= 699 && ${#code} == 2 * length)) || fail 'encoding outside limits'

stage=compile
timeout 7s ./aion-batch.exe < program.ir > program.exe 2> error.json || fail 'compilation failed'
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
actual=$(od -An -tx1 -v -N2561 program.exe | tr -d '[:space:]')
[[ $actual == "$expected" ]] || fail 'batch image mismatch'

stage=execute
dd if=rows.bin status=none | timeout 2s ./program.exe | dd of=result.bin status=none || fail 'batch execution failed'
[[ $(wc -c < result.bin) -eq $((bytes / 32 * 36)) ]] || fail 'result count mismatch'
stage=output
result=$(timeout 7s ./aion-output.exe < result.bin 2> error.json) || fail 'invalid result stream'
[[ $result == '{"ok":true,"rows":['*']}' ]] || fail 'invalid result JSON'
printf '{"instructions":%s,"stepBytes":%s,%s\n' "$count" "$length" "${result:1}"
