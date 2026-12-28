#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

extern uint32_t aion_init(uint32_t state[8]);
extern uint32_t aion_tick(uint32_t state[8]);

#define CHECK(test) do { if (!(test)) { fprintf(stderr, "line %d: %s\n", __LINE__, #test); exit(1); } } while (0)

static void verify_motion(void) {
    uint32_t buffer[10] = {0x12345678, 0, 0, 0, 0, 0, 0, 0, 0, 0xabcdef01};
    uint32_t *s = buffer + 1;
    aion_init(s);
    const uint32_t initial[] = {360, 180, 5, 4, 0, 0, 0, 0};
    CHECK(!memcmp(s, initial, sizeof initial));
    int x = 360, y = 180, dx = 5, dy = 4;
    unsigned hits = 0, flash = 0;
    for (unsigned i = 0; i < 4096; ++i) {
        unsigned k = i >= 1024 && i % 53 == 0 ? (i / 53) % 16 : 0;
        s[4] = k;
        aion_tick(s);
        if (k & 3) dx = k & 2 ? 5 : -5;
        if (k & 12) dy = k & 8 ? 4 : -4;
        if (flash) --flash;
        if (x + dx < 0 || x + dx > 720) { dx = -dx; ++hits; flash = 12; }
        if (y + dy < 0 || y + dy > 360) { dy = -dy; ++hits; flash = 12; }
        x += dx;
        y += dy;
        const uint32_t expected[] = {x, y, dx, dy, k, flash, hits, 0};
        CHECK(!memcmp(s, expected, sizeof expected));
        CHECK(buffer[0] == 0x12345678 && buffer[9] == 0xabcdef01);
    }
    for (int i = 0; i < 4; ++i) {
        uint32_t corner[] = {i & 1 ? 720 : 0, i & 2 ? 360 : 0, 5, 4,
            (i & 1 ? 2 : 1) | (i & 2 ? 8 : 4), 0, UINT32_MAX, 0};
        aion_tick(corner);
        CHECK(corner[0] == (i & 1 ? 715u : 5u) && corner[1] == (i & 2 ? 356u : 4u));
        CHECK(corner[5] == 12 && corner[6] == 1);
    }
    printf("PASS 4096 frames, %u hits, all 16 masks, 4 corners and counter wrap\n", hits);
}

static HWND target;
static DWORD pid;
static HDC dc;
static BOOL CALLBACK locate(HWND hwnd, LPARAM unused) {
    (void)unused;
    DWORD owner = 0;
    WCHAR name[40];
    GetWindowThreadProcessId(hwnd, &owner);
    if (owner == pid && IsWindowVisible(hwnd) && GetClassNameW(hwnd, name, 40) &&
            !lstrcmpW(name, L"AION.Vector")) {
        target = hwnd;
        return FALSE;
    }
    return TRUE;
}

static void press(int key) {
    DWORD_PTR reply;
    CHECK(SendMessageTimeoutW(target, WM_KEYDOWN, key, 1, SMTO_ABORTIFHUNG, 1000, &reply));
}

static void capture(void) {
    CHECK(PrintWindow(target, dc, PW_CLIENTONLY));
    CHECK(GdiFlush());
}

static void frame(int x, int y, COLORREF color) {
    capture();
    CHECK(GetPixel(dc, x + 48 + 10, y + 112) == color);
    CHECK(GetPixel(dc, x + 48 - 4, y + 112 - 5) == RGB(233, 242, 255));
    CHECK(GetPixel(dc, 30, 94) == color);
}

int main(int argc, char **argv) {
    verify_motion();
    CHECK(argc == 2 || (argc == 3 && !strcmp(argv[2], "--capture")));
    pid = strtoul(argv[1], NULL, 10);
    CHECK(pid != 0);
    for (int i = 0; !target && i < 150; ++i) {
        EnumWindows(locate, 0);
        if (!target) Sleep(20);
    }
    CHECK(target);
    press(VK_SPACE);
    press('R');
    RECT r;
    CHECK(GetClientRect(target, &r) && r.right == 816 && r.bottom == 568);
    BITMAPINFO info = {0};
    info.bmiHeader = (BITMAPINFOHEADER){ .biSize = sizeof(BITMAPINFOHEADER), .biWidth = 816,
        .biHeight = -568, .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB };
    void *pixels;
    dc = CreateCompatibleDC(NULL);
    HBITMAP image = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &pixels, NULL, 0);
    CHECK(dc && image);
    HGDIOBJ old = SelectObject(dc, image);
    CHECK(old);
    const COLORREF mint = RGB(82, 237, 206), amber = RGB(255, 174, 91);
    frame(360, 180, mint);
    Sleep(100);
    frame(360, 180, mint);
    press(VK_LEFT);
    press(VK_UP);
    press('N');
    frame(355, 176, mint);
    press(VK_RIGHT);
    press(VK_DOWN);
    press('N');
    frame(360, 180, mint);
    press('R');
    for (int i = 0; i < 45; ++i) press('N');
    frame(585, 360, mint);
    press('N');
    frame(590, 356, amber);
    for (int i = 0; i < 7; ++i) press('N');
    frame(625, 328, amber);
    if (argc == 3) {
        BITMAPFILEHEADER header = { .bfType = 0x4d42, .bfOffBits = sizeof header + sizeof info.bmiHeader };
        header.bfSize = header.bfOffBits + 816 * 568 * 4;
        FILE *snapshot = fopen("frame.bmp", "wbx");
        CHECK(snapshot && fwrite(&header, sizeof header, 1, snapshot) == 1);
        CHECK(fwrite(&info.bmiHeader, sizeof info.bmiHeader, 1, snapshot) == 1);
        CHECK(fwrite(pixels, 4, 816 * 568, snapshot) == 816 * 568);
        CHECK(!fclose(snapshot));
    }
    for (int i = 0; i < 5; ++i) press('N');
    frame(650, 308, mint);
    press('R');
    frame(360, 180, mint);
    press(VK_SPACE);
    Sleep(180);
    press(VK_SPACE);
    capture();
    int ticks = 1;
    while (ticks <= 45) {
        if (GetPixel(dc, 418 + 5*ticks, 292 + 4*ticks) == mint &&
            GetPixel(dc, 404 + 5*ticks, 287 + 4*ticks) == RGB(233, 242, 255)) break;
        ++ticks;
    }
    CHECK(ticks <= 45);
    frame(360 + 5*ticks, 180 + 4*ticks, mint);
    press(VK_ESCAPE);
    SelectObject(dc, old);
    DeleteObject(image);
    DeleteDC(dc);
    puts("PASS window: pause, arrows, step, wall, rebound, flash expiry, reset, live timer, Esc");
    return 0;
}
