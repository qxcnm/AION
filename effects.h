extern uint32_t aion_effect(uint32_t state[8]);

enum { READ_FIRST = 1, WRITE_FIRST = 2, WRITTEN = 4, UNWRITTEN = 8 };
struct effects {
    uint32_t count, reads_input, write_first, may_write, must_write;
};
static struct effects first;

static struct effects analyze(uint32_t count) {
    struct effects result = { .count = count };
    for (uint32_t slot = 0; slot < 8; ++slot) {
        uint32_t flags[LIMIT + 1];
        flags[count] = UNWRITTEN;
        for (uint32_t i = count; i-- > 0;) {
            uint32_t id = records[i].id, value = records[i].value;
            uint32_t after = flags[i + 1];
            if (records[i].target) after |= flags[records[i].target];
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

static void first_component(uint32_t count) {
    first = analyze(count);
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
    put('}');
}

static void emit_effects(uint32_t count) {
    struct effects last = analyze(count);
    text("{\"ok\":true,\"paths\":\"structural\",\"programs\":[");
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
