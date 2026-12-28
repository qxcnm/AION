#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

extern uint32_t aion_codec(uint32_t state[8]);
extern uint32_t aion_validate(uint32_t state[8]);

#if defined(AION_INPUT) || defined(AION_OUTPUT)
enum { ROW_LIMIT = 256, SLOTS = 8, ROW_BYTES = 36, JSON_LIMIT = 24576 };
#ifdef AION_INPUT
static BYTE input[JSON_LIMIT + 1];
static uint32_t slot_position;
#else
static BYTE input[ROW_LIMIT * ROW_BYTES + 1];
#endif
#else
enum { HEADER = 6, WIDTH = 5, CRC = 4, LIMIT = 64, MAX_BYTES = HEADER + WIDTH * LIMIT + CRC };
#ifdef AION_PACK
enum { SOURCE_LIMIT = 1024 };
static BYTE input[SOURCE_LIMIT + 1];
#elif defined(AION_OBJECT)
enum { NAME_BYTES = sizeof "aion_validate" };
static BYTE input[NAME_BYTES + MAX_BYTES + 1];
#elif defined(AION_BATCH) || defined(AION_EFFECTS)
#ifdef AION_EFFECTS
static BOOL constants, prune;
static BYTE input[2 * MAX_BYTES + 4];
#else
static BYTE input[2 * MAX_BYTES + 2];
#endif
static uint32_t batch_program;
#else
static BYTE input[MAX_BYTES + 1];
#endif
#endif
#ifdef AION_OUTPUT
static char output[ROW_LIMIT * 128 + 32];
#else
static char output[8192];
#endif
static DWORD used;
#if !defined(AION_INPUT) && !defined(AION_OUTPUT)
#if !defined(AION_LAYOUT) && !defined(AION_EFFECTS)
static const char names[][7] = {"", "set", "add", "sub", "and", "mul", "load", "store", "plus", "shr", "gt", "skipz", "skipnz"};
#endif
static struct { uint32_t id, value, target; } records[LIMIT];
#endif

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
#if defined(AION_COMPILE) || defined(AION_PACK) || defined(AION_INPUT)
    HANDLE out = GetStdHandle(STD_ERROR_HANDLE);
#elif defined(AION_OUTPUT)
    HANDLE out = GetStdHandle(status ? STD_ERROR_HANDLE : STD_OUTPUT_HANDLE);
#elif defined(AION_EFFECTS)
    HANDLE out = GetStdHandle(prune ? STD_ERROR_HANDLE : STD_OUTPUT_HANDLE);
#else
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
#endif
    put('\n');
    for (DWORD pos = 0; pos < used;) {
        DWORD n = 0;
        if (!WriteFile(out, output + pos, used - pos, &n, NULL) || !n) ExitProcess(1);
        pos += n;
    }
    ExitProcess(status);
}

#ifdef AION_PACK
#define LOCATION "line"
#define INPUT_HINT "redirect AION source to stdin"
static uint32_t table_row, table_column;
#else
#define LOCATION "row"
#if defined(AION_INPUT) || defined(AION_OUTPUT)
#define INPUT_HINT "redirect batch data to stdin"
#else
#define INPUT_HINT "redirect an AION IR file to stdin"
#endif
#endif

static void fail(UINT status, const char *reason, uint32_t row) {
    used = 0;
    text("{\"ok\":false,\"error\":\"");
    if (row) {
        text(LOCATION " "); number(row);
#ifdef AION_PACK
        if (table_row) { text(", row "); number(table_row); }
#endif
        text(": ");
    }
    text(reason);
    put('"');
    if (row) { text(",\"" LOCATION "\":"); number(row); }
#ifdef AION_PACK
    if (row && table_row) { text(",\"row\":"); number(table_row); }
    if (row && table_column) { text(",\"column\":"); number(table_column); }
#elif defined(AION_INPUT)
    if (row && slot_position) { text(",\"slot\":"); number(slot_position - 1); }
#elif defined(AION_BATCH) || defined(AION_EFFECTS)
    if (batch_program) { text(",\"program\":"); number(batch_program); }
#endif
    put('}');
    finish(status);
}

#if defined(AION_PACK) || defined(AION_COMPILE) || defined(AION_INPUT) || defined(AION_EFFECTS)
static void emit_binary(const BYTE *bytes, DWORD size) {
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    DWORD type = GetFileType(out);
    if (type != FILE_TYPE_PIPE && type != FILE_TYPE_DISK) fail(1, "redirect binary stdout", 0);
    for (DWORD pos = 0; pos < size;) {
        DWORD n = 0;
        if (!WriteFile(out, bytes + pos, size - pos, &n, NULL) || !n) fail(1, "write failed", 0);
        pos += n;
    }
    ExitProcess(0);
}
#endif

static DWORD read_input(void) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    DWORD type = GetFileType(in);
    if (type != FILE_TYPE_PIPE && type != FILE_TYPE_DISK) fail(1, INPUT_HINT, 0);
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

#ifndef AION_INPUT
static uint32_t little32(const BYTE *p) {
    return p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
#endif

#if defined(AION_INPUT) || defined(AION_OUTPUT)
#include "rows.h"
#else
static uint32_t frame_crc(const BYTE *frame, DWORD end) {
    uint32_t crc = UINT32_MAX;
    for (DWORD i = 0; i < end; ++i) {
        crc ^= frame[i];
        for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ ((0u - (crc & 1u)) & 0xedb88320u);
    }
    return ~crc;
}

#ifdef AION_PACK
#include "flat-source.h"
#else
static uint32_t check_frame(const BYTE *frame, DWORD size) {
    if (size < HEADER + CRC || size > MAX_BYTES) fail(2, "invalid IR size", 0);
    if (little32(frame) != 0x4e4f4941u) fail(2, "invalid IR magic", 0);
    if (frame[4] != 1) fail(2, "unsupported IR version", 0);
    uint32_t count = frame[5];
    if (!count || count > LIMIT) fail(2, "expected 1..64 IR records", 0);
    if (size != HEADER + WIDTH * count + CRC) fail(2, "IR length mismatch", 0);
    if (frame_crc(frame, size - CRC) != little32(frame + size - CRC)) fail(2, "IR checksum mismatch", 0);
    return count;
}

static void decode(const BYTE *frame, uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) {
        const BYTE *p = frame + HEADER + WIDTH * i;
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
#endif

#ifdef AION_PACK
#define RECORD_LINE(i) record_location(i)
#else
#define RECORD_LINE(i) ((i) + 1)
#endif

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
            ((status != 0) != (reason != NULL))) fail(1, "record validator disagreement", RECORD_LINE(i));
        if (reason) fail(2, reason, RECORD_LINE(i));
        if (s[4] != (id >= 11 ? i + 1 + value : 0)) fail(1, "branch target disagreement", RECORD_LINE(i));
        records[i].target = s[4];
    }
}

#if defined(AION_PACK) || defined(AION_EFFECTS)
static DWORD pack_records(BYTE *frame, uint32_t count) {
    frame[0] = 'A'; frame[1] = 'I'; frame[2] = 'O'; frame[3] = 'N';
    frame[4] = 1;
    frame[5] = (BYTE)count;
    for (uint32_t i = 0; i < count; ++i) {
        uint32_t s[8] = {records[i].id, records[i].value, 0, 0, 0, 2, i, 0};
        uint32_t n = aion_codec(s);
        if (n != WIDTH || s[5] != 2 || s[6] != i || s[7] != n || s[0] != records[i].id) {
            fail(1, "IR codec disagreement", RECORD_LINE(i));
        }
        BYTE *p = frame + HEADER + WIDTH * i;
        for (uint32_t j = 0; j < WIDTH; ++j) {
            if (s[j] > 255) fail(1, "invalid codec byte", RECORD_LINE(i));
            p[j] = (BYTE)s[j];
        }
        if (little32(p + 1) != records[i].value) fail(1, "operand disagreement", RECORD_LINE(i));
    }
    DWORD end = HEADER + WIDTH * count;
    uint32_t crc = frame_crc(frame, end);
    for (unsigned j = 0; j < CRC; ++j) frame[end + j] = (BYTE)(crc >> (8 * j));
    return end + CRC;
}
#endif

#if defined(AION_LAYOUT) || defined(AION_EFFECTS)
static const BYTE lengths[] = {0, 5, 5, 5, 5, 6, 3, 3, 3, 3, 11, 8, 8, 1};
#endif

#ifdef AION_LAYOUT
extern uint32_t aion_width(uint32_t state[8]);
extern uint32_t aion_scan(uint32_t state[8]);
extern uint32_t aion_fixup(uint32_t state[8]);

static uint32_t offsets[LIMIT + 2], widths[LIMIT + 1], deltas[LIMIT + 1];

static void layout(uint32_t count) {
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

#ifndef AION_COMPILE
static void list(const uint32_t *values, uint32_t count) {
    put('[');
    for (uint32_t i = 0; i < count; ++i) {
        if (i) put(',');
        number(values[i]);
    }
    put(']');
}
#endif
#endif

#ifdef AION_ENCODE
extern uint32_t aion_imm(uint32_t state[8]);
extern uint32_t aion_slot(uint32_t state[8]);
extern uint32_t aion_flow(uint32_t state[8]);

static BYTE code[LIMIT * 11 + 1];

static BOOL matches(uint32_t id, uint32_t value, const BYTE *p) {
    static const BYTE immediate[] = {0, 0xb8, 0x05, 0x2d, 0x25};
    static const BYTE slot[] = {0x8b, 0x89, 0x03};
    switch (id) {
    case 1: case 2: case 3: case 4:
        return p[0] == immediate[id] && little32(p + 1) == value;
    case 5:
        return p[0] == 0x69 && p[1] == 0xc0 && little32(p + 2) == value;
    case 6: case 7: case 8:
        return p[0] == slot[id - 6] && p[1] == 0x41 && p[2] == 4 * value;
    case 9:
        return p[0] == 0xc1 && p[1] == 0xe8 && p[2] == value;
    case 10:
        return p[0] == 0x3d && little32(p + 1) == value &&
               p[5] == 0x0f && p[6] == 0x97 && p[7] == 0xc0 &&
               p[8] == 0x0f && p[9] == 0xb6 && p[10] == 0xc0;
    case 11: case 12:
        return p[0] == 0x85 && p[1] == 0xc0 && p[2] == 0x0f &&
               p[3] == (id == 11 ? 0x84 : 0x85) && little32(p + 4) == value;
    case 13:
        return p[0] == 0xc3 && !value;
    default:
        return FALSE;
    }
}

static void encode(uint32_t count) {
    uint32_t pos = 0;
    for (uint32_t i = 0; i <= count; ++i) {
        uint32_t id = i == count ? 13 : records[i].id;
        uint32_t value = id >= 11 ? deltas[i] : records[i].value;
        uint32_t s[8] = {id, value};
        uint32_t n = id <= 5 ? aion_imm(s) : id <= 9 ? aion_slot(s) : aion_flow(s);
        if (s[0] != id || s[1] != value || s[5] != n || s[6] || s[7] || n != widths[i] ||
            !n || n > 11 || pos != offsets[i] || n > sizeof code - pos || pos + n != offsets[i + 1]) {
            fail(1, "encoder record disagreement", i + 1);
        }
        // Win64 stores the three returned words in little-endian order.
        const BYTE *p = (const BYTE *)&s + 2 * sizeof s[0];
        if (!matches(id, value, p)) fail(1, "encoder byte disagreement", i + 1);
        for (uint32_t j = n; j < 12; ++j) {
            if (p[j]) fail(1, "nonzero encoder padding", i + 1);
        }
        for (uint32_t j = 0; j < n; ++j) code[pos++] = p[j];
    }
}

#ifdef AION_OBJECT
#include "step-coff.h"
#elif defined(AION_BATCH)
#include "batch-pe.h"
#elif defined(AION_COMPILE)
#include "integer-pe.h"

static void emit_program(uint32_t count) {
    BOOL slots = FALSE;
    for (uint32_t i = 0; i < count; ++i) {
        if (records[i].id >= 6 && records[i].id <= 8) slots = TRUE;
    }
    DWORD length = offsets[count + 1];
    if (length > sizeof code) fail(1, "code exceeds buffer", 0);
    DWORD size = build_image(code, length, slots);
    if (!size) fail(1, "invalid program size", 0);
    emit_binary((const BYTE *)&image, size);
}
#else
static void hex_code(uint32_t size) {
    static const char hex[] = "0123456789abcdef";
    for (uint32_t i = 0; i < size; ++i) {
        put(hex[code[i] >> 4]);
        put(hex[code[i] & 15]);
    }
}
#endif
#endif

#ifdef AION_EFFECTS
#include "effects.h"
#endif

#if defined(AION_BATCH) || defined(AION_EFFECTS)
static DWORD batch_offset(const BYTE *stream, DWORD size) {
    if (!size || stream[0] != 2) return 0;
    if (size < 1 + 2 * (HEADER + WIDTH + CRC) || size > 1 + 2 * MAX_BYTES) fail(2, "invalid pair size", 0);
    batch_program = 1;
    const BYTE *frame = stream + 1;
    DWORD split = 1 + HEADER + WIDTH * frame[5] + CRC;
    if (split > size || split > 1 + MAX_BYTES) fail(2, "invalid first frame length", 0);
    uint32_t count = check_frame(frame, split - 1);
    decode(frame, count);
    validate(count);
    first_component(count);
    batch_program = 2;
    return split;
}
#endif

void start(void) {
    DWORD size = read_input();
#ifdef AION_PACK
    uint32_t count = parse_source(size);
#else
    DWORD offset = 0;
#ifdef AION_OBJECT
    size = object_request(size);
#elif defined(AION_BATCH) || defined(AION_EFFECTS)
#ifdef AION_EFFECTS
    prune = size >= 2 && input[0] == 'P' && input[1] == '\n';
    constants = prune || (size >= 2 && input[0] == 'C' && input[1] == '\n');
    if (constants) offset = 2;
#endif
    offset += batch_offset(input + offset, size - offset);
#endif
    uint32_t count = check_frame(input + offset, size - offset);
    decode(input + offset, count);
#endif
    validate(count);
#ifdef AION_PACK
    emit_binary(input, pack_records(input, count));
#elif defined(AION_EFFECTS)
    emit_effects(count);
#elif defined(AION_COMPILE)
    layout(count);
    encode(count);
    emit_program(count);
#else
    text("{\"ok\":true,\"instructions\":"); number(count);
#ifdef AION_LAYOUT
    layout(count);
#ifdef AION_ENCODE
    encode(count);
    text(",\"codeHex\":\""); hex_code(offsets[count + 1]); put('"');
#endif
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
#endif
}
#endif
