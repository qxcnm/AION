extern uint32_t aion_effect(uint32_t state[8]);
extern uint32_t aion_edge(uint32_t state[8]);

enum { READ_FIRST = 1, WRITE_FIRST = 2, WRITTEN = 4, UNWRITTEN = 8 };
enum { NEXT = 1, JUMP = 2, ACC = 8 };
struct effects {
    uint32_t count, reads_input, write_first, may_write, must_write;
    uint64_t unreachable, exit_slots[8];
};
static struct effects first;

// Every u32 is a valid constant, so unknown needs a distinct value outside that range.
#define UNKNOWN_VALUE UINT64_MAX
static uint64_t at[LIMIT + 1][9];

static void merge(BYTE *seen, uint32_t dest, const uint64_t *values) {
    for (uint32_t j = 0; j <= ACC; ++j) {
        if (!seen[dest]) at[dest][j] = values[j];
        else if (at[dest][j] != values[j]) at[dest][j] = UNKNOWN_VALUE;
    }
    seen[dest] = 1;
}

static uint64_t evaluate(uint32_t id, uint32_t n, uint64_t *v) {
    if (id == 1) return n;
    if (id == 6) return v[n];
    if (id == 7) v[n] = v[ACC];
    if (((id == 4 || id == 5) && !n) || (id == 10 && n == UINT32_MAX)) return 0;
    if (v[ACC] == UNKNOWN_VALUE) return UNKNOWN_VALUE;
    uint32_t a = (uint32_t)v[ACC];
    switch (id) {
    case 2: return (uint32_t)(a + n);
    case 3: return (uint32_t)(a - n);
    case 4: return a & n;
    case 5: return (uint32_t)(a * n);
    case 8: return v[n] == UNKNOWN_VALUE ? UNKNOWN_VALUE : (uint32_t)(a + v[n]);
    case 9: return a >> n;
    case 10: return a > n;
    default: return a;
    }
}

static void propagate(struct effects *result, BYTE *edges) {
    BYTE seen[LIMIT + 1] = {1};
    for (uint32_t j = 0; j < ACC; ++j) at[0][j] = first.count ? first.exit_slots[j] : UNKNOWN_VALUE;
    at[0][ACC] = UNKNOWN_VALUE;
    for (uint32_t i = 0; i < result->count; ++i) {
        if (!seen[i]) {
            result->unreachable |= UINT64_C(1) << i;
            edges[i] = 0;
            continue;
        }
        uint32_t id = records[i].id;
        uint64_t *v = at[i];
        v[ACC] = evaluate(id, records[i].value, v);
        uint32_t known = v[ACC] != UNKNOWN_VALUE, value = known ? (uint32_t)v[ACC] : 0;
        uint32_t s[8] = {id, known, value};
        uint32_t edge = aion_edge(s), expected = NEXT;
        if (records[i].target) {
            if (!known) expected = NEXT | JUMP;
            else if ((id == 11) == (value == 0)) expected = JUMP;
        }
        if (edge != expected || s[0] != id || s[1] != known || s[2] != value || s[3] != edge ||
            s[4] || s[5] || s[6] || s[7]) fail(1, "branch effect disagreement", i + 1);
        edges[i] = (BYTE)edge;
        if (edge & NEXT) merge(seen, i + 1, v);
        if (edge & JUMP) merge(seen, records[i].target, v);
    }
    if (!seen[result->count]) fail(1, "missing exit", 0);
    for (uint32_t j = 0; j < ACC; ++j) result->exit_slots[j] = at[result->count][j];
}

static struct effects analyze(uint32_t count) {
    struct effects result = { .count = count };
    BYTE edges[LIMIT];
    if (constants) propagate(&result, edges);
    else for (uint32_t i = 0; i < count; ++i) edges[i] = records[i].target ? NEXT | JUMP : NEXT;
    for (uint32_t slot = 0; slot < 8; ++slot) {
        uint32_t flags[LIMIT + 1];
        flags[count] = UNWRITTEN;
        for (uint32_t i = count; i-- > 0;) {
            if (!edges[i]) { flags[i] = 0; continue; }
            uint32_t id = records[i].id, value = records[i].value;
            uint32_t after = edges[i] & NEXT ? flags[i + 1] : 0;
            if (edges[i] & JUMP) after |= flags[records[i].target];
            uint32_t s[8] = {id, value, slot, after};
            uint32_t before = aion_effect(s);
            uint32_t expected = after;
            if (value == slot && id == 7) expected = WRITE_FIRST | WRITTEN;
            if (value == slot && (id == 6 || id == 8)) expected = READ_FIRST | (after & (WRITTEN | UNWRITTEN));
            if (s[0] != id || s[1] != value || s[2] != slot || s[3] != after || s[4] != before ||
                s[5] || s[6] || s[7] || before != expected) fail(1, "slot effect disagreement", i + 1);
            flags[i] = before;
        }
        uint32_t bit = 1u << slot;
        if (flags[0] & READ_FIRST) result.reads_input |= bit;
        if (flags[0] & WRITE_FIRST) result.write_first |= bit;
        if (flags[0] & WRITTEN) result.may_write |= bit;
        if (!(flags[0] & UNWRITTEN)) result.must_write |= bit;
    }
    return result;
}

extern uint32_t aion_block(uint32_t state[8]);
static BYTE compact[1 + 2 * MAX_BYTES];
static DWORD compact_size, original_size;

static void compact_program(const struct effects *analysis) {
    uint32_t suffix[LIMIT + 1];
    uint32_t count = analysis->count;
    suffix[count] = 0;
    // A branch with no retained instruction before its target is itself a no-op.
    for (uint32_t i = count; i-- > 0;) {
        original_size += lengths[records[i].id];
        suffix[i] = suffix[i + 1];
        if (analysis->unreachable & (UINT64_C(1) << i)) continue;
        uint32_t target = records[i].target;
        if (target && suffix[i + 1] == suffix[target]) continue;
        ++suffix[i];
    }
    if (original_size + lengths[13] > 699) fail(2, "original step exceeds 699 bytes", 0);
    uint32_t out = 0;
    for (uint32_t i = 0; i < count; ++i) {
        if (suffix[i] == suffix[i + 1]) continue;
        uint32_t id = records[i].id, value = records[i].value;
        if (records[i].target) {
            uint32_t end = suffix[0] - suffix[records[i].target];
            uint32_t s[8] = {out, end, id == 11};
            value = aion_block(s);
            if (s[0] != out || s[1] != end || s[2] != (id == 11) || s[3] != id || s[4] != value ||
                end <= out + 1 || value != end - out - 1) fail(1, "branch remap disagreement", i + 1);
        }
        records[out].id = id;
        records[out++].value = value;
    }
    if (!out || out != suffix[0] || out > count) fail(1, "invalid retained length", 0);
    validate(out);
    if (compact_size + HEADER + out * WIDTH + CRC > sizeof compact) fail(1, "invalid compact size", 0);
    compact_size += pack_records(compact + compact_size, out);
}

static void first_component(uint32_t count) {
    first = analyze(count);
    if (prune) {
        compact[compact_size++] = 2;
        compact_program(&first);
    }
}

static void slots(const char *key, uint32_t mask) {
    text(key);
    put('[');
    BOOL comma = FALSE;
    for (uint32_t i = 0; i < 8; ++i) {
        if (!(mask & (1u << i))) continue;
        if (comma) put(',');
        number(i);
        comma = TRUE;
    }
    put(']');
}

static void describe(struct effects e) {
    text("{\"instructions\":"); number(e.count);
    slots(",\"readsInput\":", e.reads_input);
    slots(",\"writeFirst\":", e.write_first);
    slots(",\"mayWrite\":", e.may_write);
    slots(",\"mustWrite\":", e.must_write);
    slots(",\"preserves\":", ~e.may_write);
    if (constants) {
        text(",\"exitSlots\":[");
        for (uint32_t i = 0; i < ACC; ++i) {
            if (i) put(',');
            if (e.exit_slots[i] == UNKNOWN_VALUE) text("null");
            else number((uint32_t)e.exit_slots[i]);
        }
        text("],\"unreachable\":[");
        BOOL comma = FALSE;
        for (uint32_t i = 0; i < e.count; ++i) {
            if (!(e.unreachable & (UINT64_C(1) << i))) continue;
            if (comma) put(',');
            number(i + 1);
            comma = TRUE;
        }
        put(']');
    }
    put('}');
}

static void emit_effects(uint32_t count) {
    struct effects last = analyze(count);
    if (prune) {
        compact_program(&last);
        emit_binary(compact, compact_size);
    }
    text("{\"ok\":true,\"paths\":\"");
    text(constants ? "constants" : "structural");
    text("\",\"programs\":[");
    if (first.count) { describe(first); put(','); }
    describe(last);
    put(']');
    if (first.count) {
        text(",\"pair\":{");
        slots("\"external\":", first.reads_input | (last.reads_input & ~first.must_write));
        slots(",\"provided\":", first.must_write & last.reads_input);
        slots(",\"conditional\":", first.may_write & ~first.must_write & last.reads_input);
        slots(",\"mayDiscard\":", first.may_write & last.write_first);
        slots(",\"mustDiscard\":", first.must_write & last.must_write & ~last.reads_input);
        put('}');
    }
    put('}');
    finish(0);
}
