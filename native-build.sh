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

named=0

symbol_record() {
    local symbol=$1 size=4 byte
    if ((${#symbol} == 8)); then
        printf '%s' "$symbol"
    else
        printf '\x00\x00\x00\x00\x04\x00\x00\x00'
        size=$((${#symbol} + 5))
    fi
    printf '\x00\x00\x00\x00\x01\x00\x20\x00\x02\x00'
    printf -v byte '\\x%02x' "$size"
    printf '%b\0\0\0' "$byte"
    if ((size > 4)); then printf '%s\0' "$symbol"; fi
}

component() {
    local source=$1 role
    case $source in
        start) role=init ;;
        ball|ball-reflect) role=tick ;;
        ball-steer) role=step ;;
        ir-codec) role=codec ;;
        validate-record) role=validate ;;
        effect-slot) role=effect ;;
        effect-edge) role=edge ;;
        parse-digit|parse-block|parse-cell|layout-width|layout-scan|layout-fixup|layout-coff|layout-image|layout-batch|encode-imm|encode-slot|encode-flow)
            role=${source#*-} ;;
        *) die 'unknown AION component' ;;
    esac
    require_file "$source.aion"
    local symbol=aion_$role raw="$out/step.raw" obj="$out/$source.obj"
    local size length sym expected=aion_step strings=4
    local -a h
    artifacts+=("$source.obj")
    if ((named)) || [[ $role == step ]]; then raw=$obj; expected=$symbol; fi
    {
        if [[ $expected != aion_step ]]; then printf '%s\n' "$symbol"; fi
        timeout 10s "./$tools/aion-pack.exe" < "$source.aion"
    } | timeout 10s "./$tools/aion-object.exe" > "$raw"
    if ((${#expected} > 8)); then strings=$((${#expected} + 5)); fi
    size=$(wc -c < "$raw")
    sym=$((size - 18 - strings))
    ((sym >= 68 && sym <= 760)) || die 'invalid object size'
    read -ra h <<< "$(od -An -v -tu4 -N60 -w60 "$raw")"
    length=${h[9]}
    ((h[0] == 0x18664 && h[1] == 0 && h[2] == sym && h[3] == 1 && h[4] == 0 &&
      h[5] == 0x7865742e && h[6] == 0x74 && h[7] == 0 && h[8] == 0 && h[10] == 60 &&
      h[11] == 0 && h[12] == 0 && h[13] == 0 && h[14] == 0x60500020 &&
      length >= 6 && length <= 699 && sym == 60 + ((length + 3) / 4) * 4)) || die 'unexpected COFF headers'
    symbol_record "$expected" | cmp -s -i "$sym:0" "$raw" - || die 'unexpected COFF symbol'
    if [[ $raw != "$obj" ]]; then
        # Keep the complete section intact: objcopy may round its size up to 16 bytes.
        dd if="$raw" of="$obj" bs=1 count="$sym" status=none
        symbol_record "$symbol" >> "$obj"
        cmp -n "$sym" "$raw" "$obj"
        symbol_record "$symbol" | cmp -s -i "$sym:0" "$obj" - || die 'symbol rename failed'
    fi
    [[ $(nm -g "$obj" | tr -d '\r') == "0000000000000000 T $symbol" ]] || die 'unexpected component symbol'
}
