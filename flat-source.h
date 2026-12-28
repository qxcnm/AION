extern uint32_t aion_digit(uint32_t state[8]);
extern uint32_t aion_block(uint32_t state[8]);

static uint32_t source_line[LIMIT];

static uint32_t decimal(const BYTE *p, uint32_t n, uint32_t line) {
    if (!n || n > 10 || (n > 1 && p[0] == '0')) fail(2, "invalid instruction", line);
    uint32_t value = 0;
    for (uint32_t i = 0; i < n; ++i) {
        uint32_t s[8] = {value, p[i]};
        uint32_t status = aion_digit(s);
        BOOL digit = p[i] >= '0' && p[i] <= '9';
        uint64_t next = digit ? (uint64_t)value * 10 + (p[i] - '0') : 0;
        uint32_t expected = !digit ? 1 : next > UINT32_MAX ? 2 : 0;
        if (s[0] != value || s[1] != p[i] || s[3] != status || status != expected ||
            s[2] != (expected ? 0 : (uint32_t)next)) fail(1, "decimal disagreement", line);
        if (status) fail(2, status == 1 ? "invalid instruction" : "outside u32", line);
        value = s[2];
    }
    return value;
}

enum line_kind { PLAIN, IF_ZERO, IF_NONZERO, BLOCK_END };
static struct { DWORD start, length; enum line_kind kind; BOOL indented; } lines[LIMIT];

static enum line_kind classify(const BYTE *p, DWORD n) {
    if (n == 3 && p[0] == 'e' && p[1] == 'n' && p[2] == 'd') return BLOCK_END;
    if (n == 3 && p[0] == 'i' && p[1] == 'f' && p[2] == 'z') return IF_ZERO;
    if (n == 4 && p[0] == 'i' && p[1] == 'f' && p[2] == 'n' && p[3] == 'z') return IF_NONZERO;
    return PLAIN;
}

static uint32_t split_source(DWORD size, BOOL *structured) {
    if (size > SOURCE_LIMIT) fail(2, "expected at most 1024 ASCII bytes", 0);
    uint32_t count = 0;
    for (DWORD begin = 0; begin < size;) {
        if (count == LIMIT) fail(2, "expected 1..64 instructions", 0);
        DWORD end = begin;
        while (end < size && input[end] != '\n') ++end;
        DWORD length = end - begin;
        if (end < size && length && input[end - 1] == '\r') --length;
        DWORD indent = 0;
        while (indent < length && input[begin + indent] == ' ') ++indent;
        enum line_kind kind = classify(input + begin + indent, length - indent);
        if (kind == IF_ZERO || kind == IF_NONZERO) *structured = TRUE;
        lines[count].start = begin + indent;
        lines[count].length = length - indent;
        lines[count].kind = kind;
        lines[count].indented = indent != 0;
        ++count;
        begin = end + 1;
    }
    if (!count) fail(2, "expected 1..64 instructions", 0);
    return count;
}

static void close_block(uint32_t branch, uint32_t count, uint32_t line) {
    uint32_t mode = lines[source_line[branch] - 1].kind == IF_NONZERO;
    uint32_t s[8] = {branch, count, mode};
    uint32_t skip = aion_block(s);
    if (s[0] != branch || s[1] != count || s[2] != mode || s[3] != (mode ? 11u : 12u) ||
        skip != count - branch - 1 || s[4] != skip) fail(1, "block disagreement", line);
    records[branch].id = s[3];
    records[branch].value = skip;
}

static uint32_t parse_source(DWORD size) {
    BOOL structured = FALSE;
    uint32_t total = split_source(size, &structured);
    uint32_t open[LIMIT], depth = 0, count = 0;
    for (uint32_t i = 0; i < total; ++i) {
        const BYTE *p = input + lines[i].start;
        DWORD length = lines[i].length;
        uint32_t line = i + 1;
        if (!structured && lines[i].indented) fail(2, "invalid instruction", line);
        if (lines[i].kind == BLOCK_END) {
            if (!depth) fail(2, "unexpected end", line);
            uint32_t branch = open[--depth];
            if (count == branch + 1) fail(2, "empty block", line);
            close_block(branch, count, line);
            continue;
        }
        if (count >= LIMIT) fail(2, "expanded program exceeds 64 instructions", line);
        source_line[count] = line;
        if (lines[i].kind == IF_ZERO || lines[i].kind == IF_NONZERO) {
            if (!count) fail(2, "set required only at start", line);
            open[depth++] = count++;
            continue;
        }
        uint32_t id, j = 0;
        for (id = 1; id <= 12; ++id) {
            j = 0;
            while (j < length && names[id][j] && p[j] == names[id][j]) ++j;
            if (!names[id][j] && j < length && p[j] == ' ') break;
        }
        if (id > 12) fail(2, "invalid instruction", line);
        if (structured && id >= 11) fail(2, "explicit skip in structured program", line);
        records[count].id = id;
        records[count].value = decimal(p + j + 1, length - j - 1, line);
        ++count;
    }
    if (depth) fail(2, "missing end", source_line[open[depth - 1]]);
    return count;
}

static void pack_records(uint32_t count) {
    input[0] = 'A'; input[1] = 'I'; input[2] = 'O'; input[3] = 'N';
    input[4] = 1;
    input[5] = (BYTE)count;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t s[8] = {records[i].id, records[i].value, 0, 0, 0, 2, i, 0};
        uint32_t n = aion_codec(s);
        if (n != WIDTH || s[5] != 2 || s[6] != i || s[7] != n || s[0] != records[i].id) {
            fail(1, "IR codec disagreement", source_line[i]);
        }
        BYTE *p = input + HEADER + WIDTH * i;
        for (uint32_t j = 0; j < WIDTH; ++j) {
            if (s[j] > 255) fail(1, "invalid codec byte", source_line[i]);
            p[j] = (BYTE)s[j];
        }
        if (little32(p + 1) != records[i].value) fail(1, "operand disagreement", source_line[i]);
    }
    DWORD end = HEADER + WIDTH * count;
    uint32_t crc = frame_crc(end);
    for (unsigned j = 0; j < CRC; ++j) input[end + j] = (BYTE)(crc >> (8 * j));
    emit_binary(input, end + CRC);
}
