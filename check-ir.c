#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

extern uint32_t aion_codec(uint32_t state[8]);
extern uint32_t aion_validate(uint32_t state[8]);

enum { HEADER = 6, WIDTH = 5, CRC = 4, LIMIT = 64, MAX_BYTES = HEADER + WIDTH * LIMIT + CRC };
static BYTE input[MAX_BYTES + 1];
static char output[8192];
static DWORD used;
#ifndef AION_LAYOUT
static const char names[][7] = {"", "set", "add", "sub", "and", "mul", "load", "store", "plus", "shr", "gt", "skipz", "skipnz"};
#endif
static struct { uint32_t id, value, target; } records[LIMIT];

static void put(char c) {
    if (used >= sizeof output) ExitProcess(1);
    output[used++] = c;
}

static void text(const char *s) {
    while (*s) put(*s++);
}

static void number(uint32_t n) {
    char digits[10];
    unsigned count = 0;
    do {
        digits[count++] = (char)('0' + n % 10);
        n /= 10;
    } while (n);
    while (count) put(digits[--count]);
}

static void finish(UINT status) {
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    put('\n');
    for (DWORD pos = 0; pos < used;) {
        DWORD n = 0;
        if (!WriteFile(out, output + pos, used - pos, &n, NULL) || !n) ExitProcess(1);
        pos += n;
    }
    ExitProcess(status);
}

static void fail(UINT status, const char *reason, uint32_t row) {
    used = 0;
    text("{\"ok\":false,\"error\":\"");
    if (row) { text("row "); number(row); text(": "); }
    text(reason);
    put('"');
    if (row) { text(",\"row\":"); number(row); }
    put('}');
    finish(status);
}

static DWORD read_input(void) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    DWORD type = GetFileType(in);
    if (type != FILE_TYPE_PIPE && type != FILE_TYPE_DISK) fail(1, "redirect an AION IR file to stdin", 0);
    ULONGLONG start_time = GetTickCount64();
    DWORD size = 0;
    while (size < sizeof input) {
        DWORD available = sizeof input - size;
        if (type == FILE_TYPE_PIPE) {
            if (GetTickCount64() - start_time >= 5000) fail(1, "stdin timeout", 0);
            DWORD pending = 0;
            if (!PeekNamedPipe(in, NULL, 0, NULL, &pending, NULL)) {
                if (GetLastError() == ERROR_BROKEN_PIPE) break;
                fail(1, "pipe read failed", 0);
            }
            if (!pending) { Sleep(1); continue; }
            if (pending < available) available = pending;
        }
        DWORD n = 0;
        if (!ReadFile(in, input + size, available, &n, NULL)) {
            if (type == FILE_TYPE_PIPE && GetLastError() == ERROR_BROKEN_PIPE) break;
            fail(1, "read failed", 0);
        }
        if (!n) break;
        size += n;
    }
    return size;
}

static uint32_t little32(const BYTE *p) {
    return p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint32_t check_frame(DWORD size) {
    if (size < HEADER + CRC || size > MAX_BYTES) fail(2, "invalid IR size", 0);
    if (little32(input) != 0x4e4f4941u) fail(2, "invalid IR magic", 0);
    if (input[4] != 1) fail(2, "unsupported IR version", 0);
    uint32_t count = input[5];
    if (!count || count > LIMIT) fail(2, "expected 1..64 IR records", 0);
    if (size != HEADER + WIDTH * count + CRC) fail(2, "IR length mismatch", 0);
    uint32_t crc = UINT32_MAX;
    for (DWORD i = 0; i < size - CRC; ++i) {
        crc ^= input[i];
        for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ ((0u - (crc & 1u)) & 0xedb88320u);
    }
    if (~crc != little32(input + size - CRC)) fail(2, "IR checksum mismatch", 0);
    return count;
}

static void decode(uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) {
        const BYTE *p = input + HEADER + WIDTH * i;
        uint32_t s[8] = {p[0], p[1], p[2], p[3], p[4], WIDTH, i, 0};
        uint32_t length = aion_codec(s);
        BOOL valid = p[0] >= 1 && p[0] <= 12;
        if (s[0] != p[0] || s[5] != WIDTH || s[6] != i || s[7] != length ||
            length != (valid ? 2u : 0u) || (valid && s[1] != little32(p + 1))) {
            fail(1, "IR codec disagreement", i + 1);
        }
        if (!valid) fail(2, "invalid instruction", i + 1);
        records[i].id = s[0];
        records[i].value = s[1];
    }
}

static void validate(uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t id = records[i].id, value = records[i].value;
        uint32_t s[8] = {id, value, i, count, 0, 0, 0, 1};
        uint32_t status = aion_validate(s);
        const char *reason = NULL;
        if ((i == 0) != (id == 1)) reason = "set required only at start";
        else if (id >= 6 && id <= 8 && value > 7) reason = "expected slot 0..7";
        else if (id == 9 && value > 31) reason = "expected shift 0..31";
        else if (id >= 11 && (!value || value > count - i - 1)) reason = "invalid forward skip";
        if (s[0] != id || s[1] != value || s[2] != i || s[3] != count || s[5] != status || s[7] != 1 ||
            ((status != 0) != (reason != NULL))) fail(1, "record validator disagreement", i + 1);
        if (reason) fail(2, reason, i + 1);
        if (s[4] != (id >= 11 ? i + 1 + value : 0)) fail(1, "branch target disagreement", i + 1);
        records[i].target = s[4];
    }
}

#ifdef AION_LAYOUT
extern uint32_t aion_width(uint32_t state[8]);
extern uint32_t aion_scan(uint32_t state[8]);
extern uint32_t aion_fixup(uint32_t state[8]);

static uint32_t offsets[LIMIT + 2], widths[LIMIT + 1], deltas[LIMIT + 1];

static void layout(uint32_t count) {
    static const BYTE lengths[] = {0, 5, 5, 5, 5, 6, 3, 3, 3, 3, 11, 8, 8, 1};
    uint32_t expected[LIMIT + 2];
    expected[0] = 0;
    for (uint32_t i = 0; i <= count; ++i) {
        uint32_t id = i == count ? 13 : records[i].id;
        uint32_t s[8] = {id};
        widths[i] = aion_width(s);
        if (s[0] != id || s[1] != widths[i] || widths[i] != lengths[id]) fail(1, "width disagreement", i + 1);
        expected[i + 1] = expected[i] + lengths[id];
    }

    // Boundary i is the prefix ending at instruction i-1. The final ret is outside the scan.
    uint32_t partial[LIMIT + 1], base[9];
    partial[0] = base[0] = 0;
    for (uint32_t block = 0; block < 8; ++block) {
        uint32_t first = block * 8;
        uint32_t *row = partial + first + 1;
        uint32_t stop = first + 8 < count ? first + 8 : count;
        if (first >= count) {
            base[block + 1] = 0;
            continue;
        }
        for (uint32_t j = 0; j < 8; ++j) row[j] = first + j < count ? widths[first + j] : 0;
        base[block + 1] = aion_scan(row);
        if (base[block + 1] != expected[stop] - expected[first]) fail(1, "block size disagreement", first + 1);
        for (uint32_t j = 0; j < 8; ++j) {
            uint32_t end = first + j + 1;
            if (row[j] != expected[end < stop ? end : stop] - expected[first]) fail(1, "prefix disagreement", first + 1);
        }
    }
    if (aion_scan(base + 1) != expected[count]) fail(1, "total size disagreement", 0);
    for (uint32_t i = 1; i <= 8; ++i) {
        if (base[i] != expected[8 * i < count ? 8 * i : count]) fail(1, "block offset disagreement", 0);
    }

    for (uint32_t i = 0; i <= count; ++i) {
        uint32_t target = i < count ? records[i].target : 0;
        uint32_t s[8] = {base[i ? (i - 1) / 8 : 0], partial[i], widths[i],
                         base[target ? (target - 1) / 8 : 0], partial[target], target != 0, 0, 0};
        uint32_t delta = aion_fixup(s);
        uint32_t distance = target ? expected[target] - expected[i + 1] : 0;
        if (s[6] != expected[i] || s[7] != expected[i + 1] || delta != distance) {
            fail(1, "layout disagreement", i + 1);
        }
        offsets[i] = s[6];
        offsets[i + 1] = s[7];
        deltas[i] = delta;
    }
}

static void list(const uint32_t *values, uint32_t count) {
    put('[');
    for (uint32_t i = 0; i < count; ++i) {
        if (i) put(',');
        number(values[i]);
    }
    put(']');
}
#endif

void start(void) {
    DWORD size = read_input();
    uint32_t count = check_frame(size);
    decode(count);
    validate(count);
    text("{\"ok\":true,\"instructions\":"); number(count);
#ifdef AION_LAYOUT
    layout(count);
    text(",\"stepBytes\":"); number(offsets[count + 1]);
    text(",\"offsets\":"); list(offsets, count + 1);
    text(",\"widths\":"); list(widths, count + 1);
    text(",\"branches\":[");
#else
    text(",\"expanded\":[");
    for (uint32_t i = 0; i < count; ++i) {
        if (i) put(',');
        put('"'); text(names[records[i].id]); put(' '); number(records[i].value); put('"');
    }
    text("],\"branches\":[");
#endif
    BOOL comma = FALSE;
    for (uint32_t i = 0; i < count; ++i) {
        if (!records[i].target) continue;
        if (comma) put(',');
        text("{\"instruction\":"); number(i + 1);
        text(",\"target\":"); number(records[i].target + 1);
#ifdef AION_LAYOUT
        text(",\"bytes\":"); number(deltas[i]);
#endif
        put('}');
        comma = TRUE;
    }
#ifndef AION_LAYOUT
    text("],\"version\":1,\"bytes\":"); number(size);
    text(",\"records\":[");
    for (uint32_t i = 0; i < count; ++i) {
        if (i) put(',');
        put('['); number(records[i].id); put(','); number(records[i].value); put(']');
    }
#endif
    text("]}");
    finish(0);
}
