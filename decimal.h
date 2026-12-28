extern uint32_t aion_digit(uint32_t state[8]);

static uint32_t decimal(const BYTE *p, uint32_t n, uint32_t line) {
#ifdef AION_INPUT
    const char *invalid = "expected decimal u32";
#else
    const char *invalid = "invalid instruction";
#endif
    if (!n || n > 10 || (n > 1 && p[0] == '0')) fail(2, invalid, line);
    uint32_t value = 0;
    for (uint32_t i = 0; i < n; ++i) {
        uint32_t s[8] = {value, p[i]};
        uint32_t status = aion_digit(s);
        BOOL digit = p[i] >= '0' && p[i] <= '9';
        uint64_t next = digit ? (uint64_t)value * 10 + (p[i] - '0') : 0;
        uint32_t expected = !digit ? 1 : next > UINT32_MAX ? 2 : 0;
        if (s[0] != value || s[1] != p[i] || s[3] != status || status != expected ||
            s[2] != (expected ? 0 : (uint32_t)next)) fail(1, "decimal disagreement", line);
        if (status) fail(2, status == 1 ? invalid : "outside u32", line);
        value = s[2];
    }
    return value;
}
