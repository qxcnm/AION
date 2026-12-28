#include <stddef.h>

enum { FILE_BLOCK = 512, RVA_TEXT = 4096 };
#ifdef AION_BATCH
enum { SECTION_COUNT = 3, BODY_BLOCKS = 4 };
#else
enum { SECTION_COUNT = 1, BODY_BLOCKS = 2 };
#endif

static struct pe_image {
    IMAGE_DOS_HEADER dos;
    BYTE stub[128 - sizeof(IMAGE_DOS_HEADER)];
    IMAGE_NT_HEADERS64 nt;
    IMAGE_SECTION_HEADER sections[3];
    BYTE body[BODY_BLOCKS * FILE_BLOCK];
} image;
_Static_assert(offsetof(struct pe_image, nt) == 128, "unexpected NT header offset");
_Static_assert(offsetof(struct pe_image, sections) == 392, "unexpected section offset");
_Static_assert(offsetof(struct pe_image, body) == FILE_BLOCK, "unexpected body offset");
_Static_assert(sizeof image == (1 + BODY_BLOCKS) * FILE_BLOCK, "unexpected PE alignment");

static void init_headers(DWORD size, DWORD raw, DWORD image_size) {
    image.dos.e_magic = IMAGE_DOS_SIGNATURE;
    image.dos.e_lfanew = 128;
    image.nt.Signature = IMAGE_NT_SIGNATURE;
    IMAGE_FILE_HEADER *file = &image.nt.FileHeader;
    file->Machine = IMAGE_FILE_MACHINE_AMD64;
    file->NumberOfSections = SECTION_COUNT;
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
    opt->SizeOfImage = image_size;
    opt->SizeOfHeaders = FILE_BLOCK;
    opt->Subsystem = IMAGE_SUBSYSTEM_WINDOWS_CUI;
    opt->DllCharacteristics = IMAGE_DLLCHARACTERISTICS_HIGH_ENTROPY_VA |
        IMAGE_DLLCHARACTERISTICS_DYNAMIC_BASE | IMAGE_DLLCHARACTERISTICS_NX_COMPAT;
    opt->SizeOfStackReserve = opt->SizeOfHeapReserve = 0x100000;
    opt->SizeOfStackCommit = opt->SizeOfHeapCommit = 0x1000;
    opt->NumberOfRvaAndSizes = IMAGE_NUMBEROF_DIRECTORY_ENTRIES;

    IMAGE_SECTION_HEADER *section = &image.sections[0];
    for (DWORD i = 0; i < 5; ++i) section->Name[i] = ".text"[i];
    section->Misc.VirtualSize = size;
    section->VirtualAddress = RVA_TEXT;
    section->SizeOfRawData = raw;
    section->PointerToRawData = FILE_BLOCK;
    section->Characteristics = IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_EXECUTE;
}
