extern uint32_t aion_digit(uint32_t state[8]);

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

static uint32_t parse_source(DWORD size) {
    if (size > SOURCE_LIMIT) fail(2, "expected at most 1024 ASCII bytes", 0);
    uint32_t count = 0;
    for (DWORD begin = 0; begin < size;) {
        if (count == LIMIT) fail(2, "expected 1..64 instructions", 0);
        DWORD end = begin;
        while (end < size && input[end] != '\n') ++end;
        DWORD length = end - begin;
        if (end < size && length && input[end - 1] == '\r') --length;
        const BYTE *p = input + begin;
        uint32_t id, j = 0;
        for (id = 1; id <= 12; ++id) {
            j = 0;
            while (j < length && names[id][j] && p[j] == names[id][j]) ++j;
            if (!names[id][j] && j < length && p[j] == ' ') break;
        }
        if (id > 12) fail(2, "invalid instruction", count + 1);
        records[count].id = id;
        records[count].value = decimal(p + j + 1, length - j - 1, count + 1);
        ++count;
        begin = end + 1;
    }
    if (!count) fail(2, "expected 1..64 instructions", 0);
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
            fail(1, "IR codec disagreement", i + 1);
        }
        BYTE *p = input + HEADER + WIDTH * i;
        for (uint32_t j = 0; j < WIDTH; ++j) {
            if (s[j] > 255) fail(1, "invalid codec byte", i + 1);
            p[j] = (BYTE)s[j];
        }
        if (little32(p + 1) != records[i].value) fail(1, "operand disagreement", i + 1);
    }
    DWORD end = HEADER + WIDTH * count;
    uint32_t crc = frame_crc(end);
    for (unsigned j = 0; j < CRC; ++j) input[end + j] = (BYTE)(crc >> (8 * j));
    emit_binary(input, end + CRC);
}
