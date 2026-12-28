extern uint32_t aion_digit(uint32_t state[8]);
extern uint32_t aion_block(uint32_t state[8]);
extern uint32_t aion_cell(uint32_t state[8]);

static uint32_t source_line[LIMIT], source_row[LIMIT], source_column[LIMIT];

static uint32_t record_location(uint32_t i) {
    table_row = source_row[i];
    table_column = source_column[i];
    return source_line[i];
}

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

enum line_kind { PLAIN, IF_ZERO, IF_NONZERO, EACH, BLOCK_END };
static struct { DWORD start, length; enum line_kind kind; BOOL indented; } lines[LIMIT];

static enum line_kind classify(const BYTE *p, DWORD n) {
    if (n >= 5 && p[0] == 'e' && p[1] == 'a' && p[2] == 'c' && p[3] == 'h' && p[4] == ' ') return EACH;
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
        if (kind == IF_ZERO || kind == IF_NONZERO || kind == EACH) *structured = TRUE;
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

enum { SIDE = 8 };
static struct {
    uint32_t cells[SIDE * SIDE];
    uint32_t rows, width, current, header, depth, before;
} table;

static void read_table(const BYTE *p, DWORD n, uint32_t line) {
    uint32_t rows = 1;
    for (DWORD i = 0; i < n; ++i) if (p[i] == ',') ++rows;
    if (rows < 2 || rows > SIDE) fail(2, "expected 2..8 rows", line);
    DWORD begin = 0;
    for (uint32_t r = 0; r < rows; ++r) {
        table_row = r + 1;
        table_column = 0;
        DWORD end = begin;
        uint32_t width = 1;
        while (end < n && p[end] != ',') {
            if (p[end] == ' ') ++width;
            ++end;
        }
        if (!r) table.width = width;
        if (width > SIDE || width != table.width) fail(2, "expected equal widths 1..8", line);
        for (uint32_t c = 0; c < width; ++c) {
            table_column = c + 1;
            DWORD field = begin;
            while (begin < end && p[begin] != ' ') ++begin;
            table.cells[r * SIDE + c] = decimal(p + field, begin - field, line);
            ++begin;
        }
    }
    table.rows = rows;
    table.current = 0;
}

static uint32_t operand(const BYTE *p, DWORD n, uint32_t line) {
    if (n != 2 || p[0] != '$' || p[1] < '0' || p[1] > '7') return decimal(p, n, line);
    uint32_t column = p[1] - '0';
    table_column = column + 1;
    if (!table.rows) fail(2, "unknown column", line);
    uint32_t s[8] = {table.current, column, table.rows, table.width};
    uint32_t index = aion_cell(s);
    uint32_t expected = column < table.width ? table.current * SIDE + column + 1 : 0;
    if (s[0] != table.current || s[1] != column || s[2] != table.rows || s[3] != table.width ||
        s[4] != index || index != expected || index > SIDE * SIDE) fail(1, "cell disagreement", line);
    if (!index) fail(2, "unknown column", line);
    return table.cells[index - 1];
}

static uint32_t parse_source(DWORD size) {
    BOOL structured = FALSE;
    uint32_t total = split_source(size, &structured);
    uint32_t open[LIMIT], depth = 0, count = 0;
    for (uint32_t i = 0; i < total; ++i) {
        const BYTE *p = input + lines[i].start;
        DWORD length = lines[i].length;
        uint32_t line = i + 1;
        table_row = table.rows ? table.current + 1 : 0;
        table_column = 0;
        if (!structured && lines[i].indented) fail(2, "invalid instruction", line);
        if (lines[i].kind == EACH) {
            if (!count) fail(2, "set required only at start", line);
            if (table.rows) fail(2, "nested each", line);
            read_table(p + 5, length - 5, line);
            table.header = i;
            table.depth = depth;
            table.before = count;
            continue;
        }
        if (lines[i].kind == BLOCK_END) {
            // An inner condition closes before its enclosing table advances to the next row.
            if (table.rows && depth == table.depth) {
                if (count == table.before) fail(2, "empty block", line);
                if (++table.current < table.rows) {
                    table.before = count;
                    i = table.header;
                } else {
                    table.rows = 0;
                }
                continue;
            }
            if (!depth) fail(2, "unexpected end", line);
            uint32_t branch = open[--depth];
            if (count == branch + 1) fail(2, "empty block", line);
            close_block(branch, count, line);
            continue;
        }
        if (count >= LIMIT) fail(2, "expanded program exceeds 64 instructions", line);
        source_line[count] = line;
        source_row[count] = table_row;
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
        records[count].value = operand(p + j + 1, length - j - 1, line);
        source_column[count] = table_column;
        ++count;
    }
    if (table.rows && depth == table.depth) {
        table_row = table.current + 1;
        table_column = 0;
        fail(2, "missing end", table.header + 1);
    }
    if (depth) fail(2, "missing end", record_location(open[depth - 1]));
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
            fail(1, "IR codec disagreement", record_location(i));
        }
        BYTE *p = input + HEADER + WIDTH * i;
        for (uint32_t j = 0; j < WIDTH; ++j) {
            if (s[j] > 255) fail(1, "invalid codec byte", record_location(i));
            p[j] = (BYTE)s[j];
        }
        if (little32(p + 1) != records[i].value) fail(1, "operand disagreement", record_location(i));
    }
    DWORD end = HEADER + WIDTH * count;
    uint32_t crc = frame_crc(end);
    for (unsigned j = 0; j < CRC; ++j) input[end + j] = (BYTE)(crc >> (8 * j));
    emit_binary(input, end + CRC);
}
