#include <stddef.h>

extern uint32_t aion_image(uint32_t state[8]);

enum { FILE_BLOCK = 512, RVA_TEXT = 4096 };
static struct integer_image {
    IMAGE_DOS_HEADER dos;
    BYTE stub[128 - sizeof(IMAGE_DOS_HEADER)];
    IMAGE_NT_HEADERS64 nt;
    IMAGE_SECTION_HEADER section;
    BYTE padding[FILE_BLOCK - 128 - sizeof(IMAGE_NT_HEADERS64) - sizeof(IMAGE_SECTION_HEADER)];
    BYTE body[2 * FILE_BLOCK];
} image;
_Static_assert(offsetof(struct integer_image, nt) == 128, "unexpected NT header offset");
_Static_assert(offsetof(struct integer_image, section) == 392, "unexpected section offset");
_Static_assert(offsetof(struct integer_image, body) == FILE_BLOCK, "unexpected body offset");
_Static_assert(sizeof image == 3 * FILE_BLOCK, "unexpected PE alignment");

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
    DWORD prefix = s[2], size = s[3], raw = s[5];

    image.dos.e_magic = IMAGE_DOS_SIGNATURE;
    image.dos.e_lfanew = 128;
    image.nt.Signature = IMAGE_NT_SIGNATURE;
    IMAGE_FILE_HEADER *file = &image.nt.FileHeader;
    file->Machine = IMAGE_FILE_MACHINE_AMD64;
    file->NumberOfSections = 1;
    file->SizeOfOptionalHeader = sizeof(IMAGE_OPTIONAL_HEADER64);
    file->Characteristics = IMAGE_FILE_EXECUTABLE_IMAGE | IMAGE_FILE_LARGE_ADDRESS_AWARE;

    IMAGE_OPTIONAL_HEADER64 *opt = &image.nt.OptionalHeader;
    opt->Magic = IMAGE_NT_OPTIONAL_HDR64_MAGIC;
    opt->SizeOfCode = raw;
    opt->AddressOfEntryPoint = opt->BaseOfCode = RVA_TEXT;
    opt->ImageBase = 0x140000000ull;
    opt->SectionAlignment = RVA_TEXT;
    opt->FileAlignment = FILE_BLOCK;
    opt->MajorOperatingSystemVersion = opt->MajorSubsystemVersion = 6;
    opt->SizeOfImage = 2 * RVA_TEXT;
    opt->SizeOfHeaders = FILE_BLOCK;
    opt->Subsystem = IMAGE_SUBSYSTEM_WINDOWS_CUI;
    opt->DllCharacteristics = IMAGE_DLLCHARACTERISTICS_HIGH_ENTROPY_VA |
        IMAGE_DLLCHARACTERISTICS_DYNAMIC_BASE | IMAGE_DLLCHARACTERISTICS_NX_COMPAT;
    opt->SizeOfStackReserve = opt->SizeOfHeapReserve = 0x100000;
    opt->SizeOfStackCommit = opt->SizeOfHeapCommit = 0x1000;
    opt->NumberOfRvaAndSizes = IMAGE_NUMBEROF_DIRECTORY_ENTRIES;

    IMAGE_SECTION_HEADER *section = &image.section;
    for (DWORD i = 0; i < 5; ++i) section->Name[i] = ".text"[i];
    section->Misc.VirtualSize = size;
    section->VirtualAddress = RVA_TEXT;
    section->SizeOfRawData = raw;
    section->PointerToRawData = FILE_BLOCK;
    section->Characteristics = IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_EXECUTE;
    for (DWORD i = 0; i < prefix; ++i) image.body[i] = init[i];
    for (DWORD i = 0; i < length; ++i) image.body[prefix + i] = step[i];
    return total;
}
