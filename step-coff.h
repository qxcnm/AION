#include <stddef.h>

extern uint32_t aion_coff(uint32_t state[8]);

static const char symbol_names[][NAME_BYTES] = {
    "aion_step", "aion_init", "aion_tick", "aion_codec", "aion_validate", "aion_digit", "aion_block",
    "aion_cell", "aion_width", "aion_scan", "aion_fixup", "aion_imm", "aion_slot", "aion_flow", "aion_coff", "aion_image", "aion_batch", "aion_effect", "aion_edge"
};
static DWORD component_index;

static DWORD object_request(DWORD size) {
    if (!size || input[0] != 'a') return size;
    for (DWORD i = 1; i < sizeof symbol_names / sizeof symbol_names[0]; ++i) {
        DWORD n = 0;
        while (n < size && n + 1 < NAME_BYTES && symbol_names[i][n] && input[n] == symbol_names[i][n]) ++n;
        if (symbol_names[i][n] || n == size || input[n] != '\n') continue;
        component_index = i;
        ++n;
        for (DWORD j = n; j < size; ++j) input[j - n] = input[j];
        return size - n;
    }
    fail(2, "unknown component symbol", 0);
    return 0;
}

static void emit_program(uint32_t count) {
    static struct step_object {
        IMAGE_FILE_HEADER file;
        IMAGE_SECTION_HEADER text;
        BYTE data[sizeof code + 3 + sizeof(IMAGE_SYMBOL) + 4 + NAME_BYTES];
    } object;
    _Static_assert(offsetof(struct step_object, data) == 60, "unexpected COFF headers");
    _Static_assert(sizeof(IMAGE_SYMBOL) == 18, "unexpected COFF symbol");
    _Static_assert(4 + NAME_BYTES < 256, "string table size must fit one byte");

    DWORD length = offsets[count + 1];
    if (length < 6 || length > 699 || length > sizeof code || code[length - 1] != 0xc3) fail(1, "invalid step size", 0);
    const char *symbol_name = symbol_names[component_index];
    DWORD n = 0;
    while (n < NAME_BYTES && symbol_name[n]) ++n;
    if (n < 8 || n == NAME_BYTES) fail(1, "invalid symbol length", 0);

    uint32_t s[8] = {length, n};
    DWORD total = aion_coff(s);
    DWORD raw = offsetof(struct step_object, data);
    DWORD symbol_offset = raw + (length + 3) / 4 * 4;
    DWORD table_offset = symbol_offset + sizeof(IMAGE_SYMBOL);
    DWORD table_size = n == 8 ? 4 : n + 5;
    if (s[0] != length || s[1] != n || s[2] != symbol_offset || s[3] != table_offset ||
        s[4] != table_size || s[5] != total || s[6] || s[7] || total != table_offset + table_size ||
        total > sizeof object) fail(1, "COFF layout disagreement", 0);

    DWORD symbols = s[2] - raw, strings = s[3] - raw;
    object.file.Machine = IMAGE_FILE_MACHINE_AMD64;
    object.file.NumberOfSections = 1;
    object.file.PointerToSymbolTable = s[2];
    object.file.NumberOfSymbols = 1;
    for (DWORD i = 0; i < 5; ++i) object.text.Name[i] = ".text"[i];
    object.text.SizeOfRawData = length;
    object.text.PointerToRawData = raw;
    object.text.Characteristics = IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_EXECUTE | IMAGE_SCN_ALIGN_16BYTES;
    for (DWORD i = 0; i < length; ++i) object.data[i] = code[i];

    IMAGE_SYMBOL symbol = {0};
    if (s[4] == 4) {
        for (DWORD i = 0; i < n; ++i) symbol.N.ShortName[i] = symbol_name[i];
    } else {
        symbol.N.Name.Long = 4;
        for (DWORD i = 0; i < n; ++i) object.data[strings + 4 + i] = symbol_name[i];
    }
    symbol.SectionNumber = 1;
    symbol.Type = IMAGE_SYM_DTYPE_FUNCTION << 4;
    symbol.StorageClass = IMAGE_SYM_CLASS_EXTERNAL;
    for (DWORD i = 0; i < sizeof symbol; ++i) object.data[symbols + i] = ((const BYTE *)&symbol)[i];
    object.data[strings] = s[4];
    emit_binary((const BYTE *)&object, total);
}
