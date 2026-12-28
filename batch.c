#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

extern uint32_t aion_step(uint32_t state[8]);

enum { LIMIT = 256 };
static uint32_t inputs[LIMIT + 1][8];
static uint32_t outputs[LIMIT][9];

void start(void) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetFileType(in) != FILE_TYPE_PIPE || GetFileType(out) != FILE_TYPE_PIPE) ExitProcess(1);

    DWORD size = 0;
    for (;;) {
        DWORD n = 0;
        if (!ReadFile(in, (BYTE *)inputs + size, sizeof inputs - size, &n, NULL)) {
            if (GetLastError() == ERROR_BROKEN_PIPE) break;
            ExitProcess(1);
        }
        if (!n) break;
        size += n;
        if (size > LIMIT * sizeof inputs[0]) ExitProcess(2);
    }
    if (!size || size % sizeof inputs[0]) ExitProcess(2);
    const DWORD count = size / sizeof inputs[0];
    for (DWORD i = 0; i < count; ++i) {
        outputs[i][0] = aion_step(inputs[i]);
        for (int j = 0; j < 8; ++j) outputs[i][j + 1] = inputs[i][j];
    }
    const DWORD total = count * sizeof outputs[0];
    for (DWORD pos = 0; pos < total;) {
        DWORD n = 0;
        if (!WriteFile(out, (BYTE *)outputs + pos, total - pos, &n, NULL) || !n) ExitProcess(3);
        pos += n;
    }
    ExitProcess(0);
}
