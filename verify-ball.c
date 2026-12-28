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

#ifdef AION_REFLECT
extern uint32_t aion_step(uint32_t state[8]);

static int walk(int *position, int *velocity, int edge) {
    int hits = 0;
    for (int i = 0; i < abs(*velocity); ++i) {
        if ((!*position && *velocity < 0) || (*position == edge && *velocity > 0)) {
            *velocity = -*velocity;
            ++hits;
        }
        *position += *velocity > 0 ? 1 : -1;
    }
    return hits;
}

static void verify_reflect(void) {
    uint32_t buffer[10] = {0x12345678, 0, 0, 0, 0, 0, 0, 0, 0, 0xabcdef01};
    uint32_t *s = buffer + 1;
    aion_init(s);
    int x = 360, y = 180, dx = 5, dy = 4;
    unsigned flash = 0, hits = 0, masks = 0;
    for (unsigned i = 0; i < 8192; ++i) {
        unsigned boost = (i / 73) % 2;
        unsigned k = (boost << 4) | (i % 37 == 0 ? (i / 37) % 16 : 0);
        masks |= 1u << k;
        int sx = boost ? 7 : 5, sy = boost ? 11 : 4;
        dx = (k & 2) ? sx : (k & 1) || dx < 0 ? -sx : sx;
        dy = (k & 8) ? sy : (k & 4) || dy < 0 ? -sy : sy;
        s[4] = k;
        CHECK(aion_step(s) == 0);
        const uint32_t steered[] = {x, y, dx, dy, 0, flash, hits, 0};
        CHECK(!memcmp(s, steered, sizeof steered));
        if (flash) --flash;
        int collisions = walk(&x, &dx, 720) + walk(&y, &dy, 360);
        if (collisions) flash = 12;
        hits += collisions;
        CHECK(aion_tick(s) == (uint32_t)y);
        const uint32_t expected[] = {x, y, dx, dy, 0, flash, hits, 0};
        CHECK(!memcmp(s, expected, sizeof expected));
        CHECK(buffer[0] == 0x12345678 && buffer[9] == 0xabcdef01);
    }
    CHECK(masks == UINT32_MAX);
    printf("PASS Reflect: 8192 continuous frames, %u hits, both speeds and 32 masks\n", hits);
}
#endif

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
    COLORREF ball = GetPixel(dc, x + 58, y + 112);
    COLORREF shine = GetPixel(dc, x + 44, y + 107);
    COLORREF border = GetPixel(dc, 30, 94);
    if (ball != color || shine != RGB(233, 242, 255) || border != color) {
        fprintf(stderr, "frame (%d,%d): expected %06lx, ball=%06lx shine=%06lx border=%06lx background=%06lx\n",
                x, y, color, ball, shine, border, GetPixel(dc, 0, 0));
        exit(1);
    }
}

int main(int argc, char **argv) {
    verify_motion();
#ifdef AION_REFLECT
    verify_reflect();
#endif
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
#ifdef AION_REFLECT
    press('R');
    frame(360, 180, mint);
    CHECK(GetPixel(dc, 204, 31) == mint && GetPixel(dc, 310, 31) == RGB(36, 49, 70));
    press('2');
    frame(360, 180, mint);
    CHECK(GetPixel(dc, 204, 31) == RGB(36, 49, 70) && GetPixel(dc, 310, 31) == mint);
    for (int i = 0; i < 16; ++i) press('N');
    frame(472, 356, mint);
    press('N');
    frame(479, 353, amber);
    press('1');
    press('N');
    frame(484, 349, amber);
    CHECK(GetPixel(dc, 204, 31) == mint);
    press(VK_LEFT);
    press(VK_DOWN);
    press(VK_NUMPAD2);
    press('N');
    frame(477, 360, amber);
    press('N');
    frame(470, 349, amber);
    press('R');
    press('2');
    for (int i = 0; i < 29; ++i) press('N');
    frame(563, 221, mint);
    for (int i = 0; i < 22; ++i) press('N');
    frame(717, 21, amber);
    press('N');
    frame(716, 32, amber);
    press(VK_NUMPAD1);
    press('N');
    frame(711, 36, amber);
    press('2');
    puts("PASS Reflect window: speed indicators, steering, preserved signs, y=353 and x=716 rebounds");
#endif
    press('R');
    frame(360, 180, mint);
#ifdef AION_REFLECT
    CHECK(GetPixel(dc, 204, 31) == mint);
#endif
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
