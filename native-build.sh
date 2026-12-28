die() { printf '%s\n' "$1" >&2; exit 1; }

require_file() {
    [[ -f $1 && ! -L $1 ]] || die "invalid input: $1"
}

cleanup() {
    local status=$? name
    rm -f -- "$out/step.raw"
    for name in "${scratch[@]}"; do rm -f -- "$out/$name"; done
    if ((status != 0)); then
        for name in "${artifacts[@]}"; do rm -f -- "$out/$name"; done
        rmdir -- "$out"
    fi
}

begin_build() {
    tools=$1
    shift
    [[ $tools == . || $tools =~ ^[a-zA-Z0-9_-]+$ ]] || die 'expected a local tool directory name'
    [[ -d $tools && ! -L $tools ]] || die 'invalid tool directory'
    begin_stage "$tools/aion-pack.exe" "$tools/aion-object.exe" "$@"
}

begin_stage() {
    local file
    for file in "$@"; do require_file "$file"; done
    artifacts=()
    scratch=()
    out=$(mktemp -d aion-run-XXXXXX)
    trap cleanup EXIT
    TMP=$(cygpath -am "$out")
    export TMP TEMP="$TMP" TMPDIR="$TMP"
    flags=(-std=c11 -m64 -Os -Wall -Wextra -Werror -Wl,--no-insert-timestamp)
}

component() {
    local source=$1 role
    case $source in
        start) role=init ;;
        ball) role=tick ;;
        ir-codec) role=codec ;;
        validate-record) role=validate ;;
        parse-digit|parse-block|parse-cell|layout-width|layout-scan|layout-fixup|encode-imm|encode-slot|encode-flow)
            role=${source#*-} ;;
        *) die 'unknown AION component' ;;
    esac
    require_file "$source.aion"
    local symbol=aion_$role raw="$out/step.raw" obj="$out/$source.obj"
    local size length tail sym strings byte
    local -a h
    artifacts+=("$source.obj")
    timeout 10s "./$tools/aion-pack.exe" < "$source.aion" | timeout 10s "./$tools/aion-object.exe" > "$raw"
    size=$(wc -c < "$raw")
    ((size >= 100 && size <= 792)) || die 'invalid object size'
    read -ra h <<< "$(od -An -v -tu4 -N60 -w60 "$raw")"
    length=${h[9]}
    sym=$((size - 32))
    ((h[0] == 0x18664 && h[1] == 0 && h[2] == sym && h[3] == 1 && h[4] == 0 &&
      h[5] == 0x7865742e && h[6] == 0x74 && h[7] == 0 && h[8] == 0 && h[10] == 60 &&
      h[11] == 0 && h[12] == 0 && h[13] == 0 && h[14] == 0x60500020 &&
      length >= 6 && length <= 699 && size == 92 + ((length + 3) / 4) * 4)) || die 'unexpected COFF headers'
    tail=$(od -An -v -tx1 -j "$sym" "$raw" | tr -d '[:space:]')
    [[ $tail == 0000000004000000000000000100200002000e00000061696f6e5f7374657000 ]] || die 'unexpected COFF symbol'

    # Keep the complete section intact: objcopy may round its size up to 16 bytes.
    dd if="$raw" of="$obj" bs=1 count="$sym" status=none
    if ((${#symbol} == 8)); then
        printf '%s' "$symbol" >> "$obj"
        strings=4
    else
        ((${#symbol} > 8 && ${#symbol} <= 13)) || die 'invalid symbol width'
        printf '\x00\x00\x00\x00\x04\x00\x00\x00' >> "$obj"
        strings=$((${#symbol} + 5))
    fi
    dd if="$raw" bs=1 skip="$((sym + 8))" count=10 status=none >> "$obj"
    printf -v byte '\\x%02x' "$strings"
    printf '%b\0\0\0' "$byte" >> "$obj"
    if ((strings > 4)); then printf '%s\0' "$symbol" >> "$obj"; fi
    cmp -n "$sym" "$raw" "$obj"
    [[ $(wc -c < "$obj") -eq $((sym + 18 + strings)) && $(nm -g "$obj" | tr -d '\r') == "0000000000000000 T $symbol" ]] || die 'symbol rename failed'
}
