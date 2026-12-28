#include "pe-image.h"

extern uint32_t aion_batch(uint32_t state[8]);

// Fixed Win64 pipe entry from batch-layout.cjs. Its relative call lands immediately after the entry.
static const BYTE entry[] =
    "\x48\x83\xec\x58\xb9\xf6\xff\xff\xff\xff\x15\x49\x10\x00\x00\x48\x89\x44\x24\x30"
    "\x48\x89\xc1\xff\x15\x43\x10\x00\x00\x83\xf8\x03\x0f\x85\x68\x01\x00\x00\xb9\xf5"
    "\xff\xff\xff\xff\x15\x27\x10\x00\x00\x48\x89\x44\x24\x38\x48\x89\xc1\xff\x15\x21"
    "\x10\x00\x00\x83\xf8\x03\x0f\x85\x46\x01\x00\x00\xc7\x44\x24\x40\x00\x00\x00\x00"
    "\x48\x8b\x4c\x24\x30\x48\x8d\x15\xa4\x1f\x00\x00\x8b\x44\x24\x40\x48\x01\xc2\x41"
    "\xb8\x01\x20\x00\x00\x41\x29\xc0\x4c\x8d\x4c\x24\x28\x48\xc7\x44\x24\x20\x00\x00"
    "\x00\x00\xff\x15\xe8\x0f\x00\x00\x85\xc0\x0f\x85\x14\x00\x00\x00\xff\x15\xe2\x0f"
    "\x00\x00\x83\xf8\x6d\x0f\x85\xf7\x00\x00\x00\xe9\x23\x00\x00\x00\x8b\x44\x24\x28"
    "\x85\xc0\x0f\x84\x17\x00\x00\x00\x01\x44\x24\x40\x81\x7c\x24\x40\x00\x20\x00\x00"
    "\x0f\x87\xde\x00\x00\x00\xe9\x91\xff\xff\xff\x8b\x44\x24\x40\x85\xc0\x0f\x84\xcd"
    "\x00\x00\x00\xa8\x1f\x0f\x85\xc5\x00\x00\x00\x31\xc0\x89\x44\x24\x44\x89\x44\x24"
    "\x48\x48\x8d\x0d\x1c\x1f\x00\x00\x48\x01\xc1\xe8\xc0\x00\x00\x00\x48\x8d\x15\x1d"
    "\x3f\x00\x00\x44\x8b\x44\x24\x44\x4c\x01\xc2\x89\x02\x48\x8d\x0d\xfc\x1e\x00\x00"
    "\x8b\x44\x24\x48\x48\x01\xc1\x0f\x10\x01\x0f\x10\x49\x10\x0f\x11\x42\x04\x0f\x11"
    "\x4a\x14\x83\x44\x24\x44\x24\x83\xc0\x20\x89\x44\x24\x48\x3b\x44\x24\x40\x0f\x82"
    "\xad\xff\xff\xff\x31\xc0\x89\x44\x24\x48\x48\x8b\x4c\x24\x38\x48\x8d\x15\xce\x3e"
    "\x00\x00\x48\x01\xc2\x44\x8b\x44\x24\x44\x41\x29\xc0\x4c\x8d\x4c\x24\x28\x48\xc7"
    "\x44\x24\x20\x00\x00\x00\x00\xff\x15\x17\x0f\x00\x00\x85\xc0\x0f\x84\x39\x00\x00"
    "\x00\x8b\x44\x24\x28\x85\xc0\x0f\x84\x2d\x00\x00\x00\x03\x44\x24\x48\x89\x44\x24"
    "\x48\x3b\x44\x24\x44\x0f\x82\xaf\xff\xff\xff\x31\xc0\xe9\x19\x00\x00\x00\xb8\x01"
    "\x00\x00\x00\xe9\x0f\x00\x00\x00\xb8\x02\x00\x00\x00\xe9\x05\x00\x00\x00\xb8\x03"
    "\x00\x00\x00\x48\x83\xc4\x58\xc3";

enum { ENTRY_SIZE = sizeof entry - 1, RDATA = 0x2000, BSS = 0x3000, STATE_BYTES = 256 * (32 + 36) + 16 };
struct batch_metadata {
    DWORD descriptors[10], lookup[12], iat[12];
    char dll[14], handle[16], type[14], read[12], error[16], write[12];
    BYTE padding[384 - 220];
    DWORD function[3];
    BYTE unwind[8];
};
#define META(field) (RDATA + offsetof(struct batch_metadata, field))
#define THUNKS {META(handle), 0, META(type), 0, META(read), 0, META(error), 0, META(write), 0}
static const struct batch_metadata metadata = {
    .descriptors = {META(lookup), 0, 0, META(dll), META(iat)},
    .lookup = THUNKS, .iat = THUNKS,
    .dll = "KERNEL32.dll", .handle = "\0\0GetStdHandle", .type = "\0\0GetFileType",
    .read = "\0\0ReadFile", .error = "\0\0GetLastError", .write = "\0\0WriteFile",
    .function = {RVA_TEXT, RVA_TEXT + ENTRY_SIZE, META(unwind)},
    .unwind = {1, 4, 1, 0, 4, 0xa2}
};
_Static_assert(ENTRY_SIZE == 428 && META(iat) == 0x2058 && BSS == 0x3000, "unexpected pipe ABI");
_Static_assert(sizeof metadata == 404 && META(function) == 0x2180, "unexpected batch metadata");

enum { STEP_LIMIT = 699 };
static BYTE first[STEP_LIMIT - 1];
static DWORD first_size;

static DWORD checked_length(uint32_t count) {
    DWORD length = offsets[count + 1];
    if (length < 6 || length > STEP_LIMIT || length > sizeof code || code[length - 1] != 0xc3) fail(1, "invalid step size", 0);
    return length;
}

static DWORD batch_offset(DWORD size) {
    if (!size || input[0] != 2) return 0;
    if (size < 1 + 2 * (HEADER + WIDTH + CRC) || size > 1 + 2 * MAX_BYTES) fail(2, "invalid pair size", 0);
    batch_program = 1;
    const BYTE *frame = input + 1;
    DWORD split = 1 + HEADER + WIDTH * frame[5] + CRC;
    if (split > size || split > 1 + MAX_BYTES) fail(2, "invalid first frame length", 0);
    uint32_t count = check_frame(frame, split - 1);
    decode(frame, count);
    validate(count);
    layout(count);
    encode(count);
    // Branches to the first ret now land on the second set, at the same byte offset.
    first_size = checked_length(count) - 1;
    for (DWORD i = 0; i < first_size; ++i) first[i] = code[i];
    batch_program = 2;
    return split;
}

static void emit_program(uint32_t count) {
    DWORD second_size = checked_length(count);
    DWORD length = first_size + second_size;
    if (length > STEP_LIMIT) fail(2, "combined step exceeds 699 bytes", 0);
    uint32_t s[8] = {length};
    DWORD total = aion_batch(s);
    DWORD size = length + ENTRY_SIZE;
    DWORD blocks = size <= FILE_BLOCK ? 1 : size <= 2 * FILE_BLOCK ? 2 : 3;
    if (s[0] != length || s[1] != ENTRY_SIZE || s[2] != size || s[3] != blocks || s[4] != blocks * FILE_BLOCK ||
        s[5] != (blocks + 1) * FILE_BLOCK || s[6] != total || s[7] || total != (blocks + 2) * FILE_BLOCK ||
        total > sizeof image) fail(1, "batch layout disagreement", 0);

    init_headers(s[2], s[4], BSS + ((STATE_BYTES + 4095) & ~4095u));
    IMAGE_OPTIONAL_HEADER64 *opt = &image.nt.OptionalHeader;
    opt->SizeOfInitializedData = FILE_BLOCK;
    opt->SizeOfUninitializedData = (STATE_BYTES + FILE_BLOCK - 1) / FILE_BLOCK * FILE_BLOCK;
    opt->DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT] = (IMAGE_DATA_DIRECTORY){RDATA, sizeof metadata.descriptors};
    opt->DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION] = (IMAGE_DATA_DIRECTORY){META(function), sizeof metadata.function};
    opt->DataDirectory[IMAGE_DIRECTORY_ENTRY_IAT] = (IMAGE_DATA_DIRECTORY){META(iat), sizeof metadata.iat};

    IMAGE_SECTION_HEADER *ro = &image.sections[1], *rw = &image.sections[2];
    for (DWORD i = 0; i < 6; ++i) ro->Name[i] = ".rdata"[i];
    ro->Misc.VirtualSize = sizeof metadata;
    ro->VirtualAddress = RDATA;
    ro->SizeOfRawData = FILE_BLOCK;
    ro->PointerToRawData = s[5];
    ro->Characteristics = IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ;
    for (DWORD i = 0; i < 4; ++i) rw->Name[i] = ".bss"[i];
    rw->Misc.VirtualSize = STATE_BYTES;
    rw->VirtualAddress = BSS;
    rw->Characteristics = IMAGE_SCN_CNT_UNINITIALIZED_DATA | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_WRITE;
    for (DWORD i = 0; i < ENTRY_SIZE; ++i) image.body[i] = entry[i];
    for (DWORD i = 0; i < first_size; ++i) image.body[s[1] + i] = first[i];
    for (DWORD i = 0; i < second_size; ++i) image.body[s[1] + first_size + i] = code[i];
    for (DWORD i = 0; i < sizeof metadata; ++i) image.body[s[4] + i] = ((const BYTE *)&metadata)[i];
    emit_binary((const BYTE *)&image, total);
}
