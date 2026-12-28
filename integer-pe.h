#include "pe-image.h"

extern uint32_t aion_image(uint32_t state[8]);

static DWORD build_image(const BYTE *step, DWORD length, BOOL uses_slots) {
    // The Win64 entry caller reserves 32 bytes above the return address.
    static const BYTE init[] = {
        0x48, 0x8d, 0x4c, 0x24, 0x08,
        0x0f, 0x57, 0xc0,
        0x0f, 0x11, 0x01,
        0x0f, 0x11, 0x41, 0x10,
    };
    DWORD expected_prefix = uses_slots ? sizeof init : 0;
    if (length < 6 || length > 699 || length > sizeof image.body - expected_prefix || step[length - 1] != 0xc3) return 0;
    DWORD expected_size = expected_prefix + length;
    DWORD blocks = expected_size <= FILE_BLOCK ? 1 : 2;
    uint32_t s[8] = {length, uses_slots ? 1u : 0u};
    DWORD total = aion_image(s);
    if (s[0] != length || s[1] != (uses_slots ? 1u : 0u) || s[2] != expected_prefix || s[3] != expected_size ||
        s[4] != blocks || s[5] != blocks * FILE_BLOCK || s[6] != total || s[7] ||
        total != (blocks + 1) * FILE_BLOCK || total > sizeof image) fail(1, "PE layout disagreement", 0);
    DWORD prefix = s[2];
    init_headers(s[3], s[5], 2 * RVA_TEXT);
    for (DWORD i = 0; i < prefix; ++i) image.body[i] = init[i];
    for (DWORD i = 0; i < length; ++i) image.body[prefix + i] = step[i];
    return total;
}
