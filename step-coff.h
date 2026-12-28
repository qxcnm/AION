#include <stddef.h>

static void emit_program(uint32_t count) {
    static const char name[] = "aion_step";
    enum { STRINGS = 4 + sizeof name };
    static struct step_object {
        IMAGE_FILE_HEADER file;
        IMAGE_SECTION_HEADER text;
        BYTE data[sizeof code + 3 + sizeof(IMAGE_SYMBOL) + STRINGS];
    } object;
    _Static_assert(offsetof(struct step_object, data) == 60, "unexpected COFF headers");
    _Static_assert(sizeof(IMAGE_SYMBOL) == 18, "unexpected COFF symbol");
    _Static_assert(STRINGS < 256, "string table size must fit one byte");

    DWORD length = offsets[count + 1];
    if (!length || length > sizeof code || code[length - 1] != 0xc3) fail(1, "invalid step size", 0);
    DWORD raw = offsetof(struct step_object, data);
    DWORD symbols = (length + 3u) & ~3u;
    object.file.Machine = IMAGE_FILE_MACHINE_AMD64;
    object.file.NumberOfSections = 1;
    object.file.PointerToSymbolTable = raw + symbols;
    object.file.NumberOfSymbols = 1;
    for (DWORD i = 0; i < 5; ++i) object.text.Name[i] = ".text"[i];
    object.text.SizeOfRawData = length;
    object.text.PointerToRawData = raw;
    object.text.Characteristics = IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_EXECUTE | IMAGE_SCN_ALIGN_16BYTES;
    for (DWORD i = 0; i < length; ++i) object.data[i] = code[i];

    // A COFF symbol longer than eight bytes uses an offset into the trailing string table.
    IMAGE_SYMBOL symbol = {0};
    symbol.N.Name.Long = 4;
    symbol.SectionNumber = 1;
    symbol.Type = IMAGE_SYM_DTYPE_FUNCTION << 4;
    symbol.StorageClass = IMAGE_SYM_CLASS_EXTERNAL;
    for (DWORD i = 0; i < sizeof symbol; ++i) object.data[symbols + i] = ((const BYTE *)&symbol)[i];
    DWORD strings = symbols + sizeof symbol;
    object.data[strings] = STRINGS;
    for (DWORD i = 0; i < sizeof name; ++i) object.data[strings + 4 + i] = name[i];
    emit_binary((const BYTE *)&object, raw + strings + STRINGS);
}
