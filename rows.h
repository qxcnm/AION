#ifdef AION_INPUT
#include "decimal.h"

static uint32_t rows[ROW_LIMIT][SLOTS];
static DWORD pos, size;

static void spaces(void) {
    while (pos < size && (input[pos] == ' ' || input[pos] == '\t' || input[pos] == '\r' || input[pos] == '\n')) ++pos;
}

static BOOL take(BYTE token) {
    spaces();
    if (pos == size || input[pos] != token) return FALSE;
    ++pos;
    return TRUE;
}

void start(void) {
    size = read_input();
    if (size > JSON_LIMIT) fail(2, "expected at most 24576 bytes", 0);
    if (!take('[')) fail(2, "expected JSON rows", 0);
    DWORD count = 0;
    do {
        if (count == ROW_LIMIT) fail(2, "expected 1..256 rows", count + 1);
        if (!take('[')) fail(2, "expected row array", count + 1);
        if (!take(']')) {
            do {
                ++slot_position;
                if (slot_position > SLOTS) fail(2, "expected 0..8 slots", count + 1);
                spaces();
                DWORD begin = pos;
                while (pos < size && input[pos] >= '0' && input[pos] <= '9') ++pos;
                rows[count][slot_position - 1] = decimal(input + begin, pos - begin, count + 1);
            } while (take(','));
            if (!take(']')) fail(2, "expected comma or end of row", count + 1);
        }
        slot_position = 0;
        ++count;
    } while (take(','));
    if (!take(']')) fail(2, "expected end of rows", count);
    spaces();
    if (pos != size) fail(2, "trailing input", 0);
    emit_binary((const BYTE *)rows, count * sizeof rows[0]);
}
#else
static uint32_t word(const BYTE *p, DWORD row) {
    // Reuse the IR codec's little-endian operand path with a fixed set tag.
    uint32_t s[8] = {1, p[0], p[1], p[2], p[3], 5, row, 0};
    uint32_t length = aion_codec(s);
    if (length != 2 || s[0] != 1 || s[1] != little32(p) || s[5] != 5 || s[6] != row || s[7] != length) {
        fail(1, "state codec disagreement", row);
    }
    return s[1];
}

void start(void) {
    DWORD size = read_input();
    if (!size || size > ROW_LIMIT * ROW_BYTES || size % ROW_BYTES) fail(2, "expected 1..256 complete results", 0);
    text("{\"ok\":true,\"rows\":[");
    for (DWORD i = 0; i < size / ROW_BYTES; ++i) {
        const BYTE *p = input + i * ROW_BYTES;
        if (i) put(',');
        text("{\"result\":"); number(word(p, i + 1));
        text(",\"state\":[");
        for (DWORD j = 0; j < SLOTS; ++j) {
            if (j) put(',');
            number(word(p + (j + 1) * 4, i + 1));
        }
        text("]}");
    }
    text("]}");
    finish(0);
}
#endif
