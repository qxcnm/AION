#define UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>

extern uint32_t aion_init(uint32_t state[8]);
extern uint32_t aion_tick(uint32_t state[8]);
#ifdef AION_REFLECT
extern uint32_t aion_step(uint32_t state[8]);
static BOOL boost;
#define WINDOW_TITLE L"AION  /  Reflect"
#else
#define WINDOW_TITLE L"AION  /  Vector"
#endif

enum { W = 816, H = 568, X = 48, Y = 112, TRAIL = 18 };
static uint32_t state[8];
static unsigned keys, length;
static POINT trail[TRAIL];
static BOOL paused;
static HDC canvas;
static HBITMAP surface, original;
static HFONT title, label, number, small;
static const COLORREF ink = RGB(11, 16, 28), field = RGB(16, 25, 41);
static const COLORREF mint = RGB(82, 237, 206), amber = RGB(255, 174, 91);
static const COLORREF white = RGB(233, 242, 255), muted = RGB(143, 164, 193);

static void reset(void) {
#ifdef AION_REFLECT
    boost = FALSE;
#endif
    keys = length = 0;
    for (int i = 0; i < 8; ++i) state[i] = 0;
    aion_init(state);
}

static BOOL valid(void) {
    return state[0] <= 720 && state[1] <= 360 && state[5] <= 12;
}

static BOOL advance(void) {
    if (length < TRAIL) ++length;
    for (unsigned i = length - 1; i; --i) trail[i] = trail[i - 1];
    trail[0] = (POINT){ X + state[0], Y + state[1] };
    state[4] = keys;
    keys = 0;
#ifdef AION_REFLECT
    if (boost) state[4] |= 16;
    uint32_t sx = boost ? 7 : 5, sy = boost ? 11 : 4;
    if (aion_step(state) || state[4] || state[7] || !valid() ||
        (state[2] != sx && state[2] != 0u - sx) || (state[3] != sy && state[3] != 0u - sy)) return FALSE;
#endif
    aion_tick(state);
    return valid();
}

static void box(int x, int y, int w, int h, COLORREF c) {
    RECT r = { x, y, x + w, y + h };
    SetDCBrushColor(canvas, c);
    FillRect(canvas, &r, GetStockObject(DC_BRUSH));
}

static void disc(int x, int y, int r, COLORREF c) {
    SetDCBrushColor(canvas, c);
    Ellipse(canvas, x - r, y - r, x + r + 1, y + r + 1);
}

static COLORREF mix(COLORREF a, COLORREF b, int t) {
    return RGB((GetRValue(a)*(100-t) + GetRValue(b)*t)/100,
               (GetGValue(a)*(100-t) + GetGValue(b)*t)/100,
               (GetBValue(a)*(100-t) + GetBValue(b)*t)/100);
}

static void text(int x, int y, HFONT font, COLORREF color, const WCHAR *s) {
    SelectObject(canvas, font);
    SetTextColor(canvas, color);
    TextOutW(canvas, x, y, s, lstrlenW(s));
}

static void key(int x, int width, const WCHAR *symbol, const WCHAR *action) {
    box(x, 514, width, 26, RGB(36, 49, 70));
    text(x + 8, 518, small, white, symbol);
    text(x + width + 9, 517, label, muted, action);
}

static void paint(HDC dc) {
    const int x = X + state[0], y = Y + state[1];
    const COLORREF ball = state[5] ? amber : mint;
    const COLORREF status = paused ? amber : mint;
    WCHAR score[16];
    wsprintfW(score, L"%04u", (unsigned)state[6]);
    box(0, 0, W, H, ink);
    for (int i = 0; i < 3; ++i) {
        int u = 32 + i * 11;
        POINT slash[] = {{u, 60}, {u + 10, 32}, {u + 18, 32}, {u + 8, 60}};
        SetDCBrushColor(canvas, mix(mint, RGB(98, 136, 255), i * 40));
        Polygon(canvas, slash, 4);
    }
    text(86, 24, title, white, L"AION");
    box(183, 34, 1, 24, RGB(54, 68, 92));
#ifdef AION_REFLECT
    for (int i = 0; i < 2; ++i) {
        int left = 202 + i * 106;
        BOOL active = i == boost;
        box(left, 29, 100, 34, active ? mint : RGB(36, 49, 70));
        text(left + 10, 37, small, active ? ink : muted, i ? L"2" : L"1");
        text(left + 29, 36, label, active ? ink : white, i ? L"BOOST" : L"CRUISE");
    }
    disc(438, 46, 4, status);
    text(454, 36, label, status, paused ? L"PAUSED" : L"LIVE");
#else
    text(202, 36, label, muted, L"VECTOR   /   01");
    disc(400, 46, 4, status);
    text(416, 36, label, status, paused ? L"PAUSED" : L"LIVE");
#endif
    text(569, 36, label, muted, L"HITS");
    SetTextAlign(canvas, TA_RIGHT);
    text(784, 26, number, ball, score);
    SetTextAlign(canvas, TA_LEFT);

    box(30, 94, 756, 396, mix(RGB(47, 66, 91), amber, state[5] * 8));
    box(32, 96, 752, 392, field);
    for (int j = Y; j <= Y + 360; j += 24)
        for (int i = X; i <= X + 720; i += 24)
            box(i, j, 2, 2, RGB(36, 51, 72));
    for (int i = 0; i < 4; ++i) {
        int u = i & 1 ? 784 : 30, v = i & 2 ? 488 : 94;
        box(u - (i & 1 ? 24 : 0), v, 26, 2, ball);
        box(u, v - (i & 2 ? 24 : 0), 2, 26, ball);
    }
    for (int i = (int)length - 1; i >= 0; --i)
        disc(trail[i].x, trail[i].y, 12 - i * 10 / TRAIL, mix(field, ball, 49 - 46 * i / TRAIL));
    for (int i = 16; i >= 13; --i) disc(x, y, i, mix(field, ball, 15 + (16-i)*6));
    disc(x, y, 12, ball);
    disc(x - 2, y - 2, 9, mix(ball, white, 35));
    disc(x - 4, y - 5, 4, white);

    key(32, 80, L"\x2190 \x2191 \x2193 \x2192", L"Steer");
    key(208, 60, L"SPACE", paused ? L"Resume" : L"Pause");
    key(395, 26, L"N", L"Step");
    key(535, 26, L"R", L"Reset");
    key(689, 44, L"ESC", L"Exit");
    BitBlt(dc, 0, 0, W, H, canvas, 0, 0, SRCCOPY);
}

static LRESULT CALLBACK handle(HWND hwnd, UINT msg, WPARAM keycode, LPARAM data) {
    switch (msg) {
    case WM_KEYDOWN:
        if (data & (1L << 30)) return 0;
        switch (keycode) {
        case VK_ESCAPE: DestroyWindow(hwnd); return 0;
        case VK_SPACE: paused = !paused; break;
        case 'R': reset(); break;
#ifdef AION_REFLECT
        case '1': case VK_NUMPAD1: boost = FALSE; break;
        case '2': case VK_NUMPAD2: boost = TRUE; break;
#endif
        case 'N': if (paused && !advance()) ExitProcess(3); break;
        case VK_LEFT:  keys = (keys & 12) | 1; break;
        case VK_RIGHT: keys = (keys & 12) | 2; break;
        case VK_UP:    keys = (keys & 3) | 4; break;
        case VK_DOWN:  keys = (keys & 3) | 8; break;
        default: return DefWindowProcW(hwnd, msg, keycode, data);
        }
        if (!valid()) ExitProcess(3);
        InvalidateRect(hwnd, NULL, FALSE);
        return 0;
    case WM_TIMER:
        if (keycode == 1 && !paused && !IsIconic(hwnd)) {
            if (!advance()) ExitProcess(3);
            InvalidateRect(hwnd, NULL, FALSE);
        }
        return 0;
    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(hwnd, &ps);
        paint(dc);
        EndPaint(hwnd, &ps);
        return 0;
    }
    case WM_PRINTCLIENT: paint((HDC)keycode); return 0;
    case WM_DESTROY: KillTimer(hwnd, 1); PostQuitMessage(0); return 0;
    default: return DefWindowProcW(hwnd, msg, keycode, data);
    }
}

static HFONT font(int height, int weight, const WCHAR *face) {
    return CreateFontW(-height, 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, face);
}

void start(void) {
    reset();
    if (!valid()) ExitProcess(3);
    WNDCLASSW wc = {0};
    wc.hInstance = GetModuleHandleW(NULL);
    wc.lpfnWndProc = handle;
    wc.lpszClassName = L"AION.Vector";
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    RECT r = {0, 0, W, H};
    DWORD style = WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    if (!RegisterClassW(&wc) || !AdjustWindowRect(&r, style, FALSE)) ExitProcess(1);
    HDC screen = GetDC(NULL);
    if (!screen) ExitProcess(2);
    canvas = CreateCompatibleDC(screen);
    surface = CreateCompatibleBitmap(screen, W, H);
    ReleaseDC(NULL, screen);
    if (!canvas || !surface) ExitProcess(2);
    original = SelectObject(canvas, surface);
    SelectObject(canvas, GetStockObject(DC_BRUSH));
    SelectObject(canvas, GetStockObject(NULL_PEN));
    SetBkMode(canvas, TRANSPARENT);
    title = font(32, 700, L"Segoe UI");
    label = font(15, 600, L"Segoe UI");
    number = font(32, 700, L"Consolas");
    small = font(14, 600, L"Consolas");
    if (!original || !title || !label || !number || !small) ExitProcess(2);
    HWND hwnd = CreateWindowW(wc.lpszClassName, WINDOW_TITLE, style, CW_USEDEFAULT,
        CW_USEDEFAULT, r.right - r.left, r.bottom - r.top, NULL, NULL, wc.hInstance, NULL);
    if (!hwnd || !SetTimer(hwnd, 1, 16, NULL)) ExitProcess(1);
    ShowWindow(hwnd, SW_SHOWNORMAL);
    MSG msg;
    int result;
    while ((result = GetMessageW(&msg, NULL, 0, 0)) > 0) DispatchMessageW(&msg);
    SelectObject(canvas, original);
    DeleteObject(surface);
    DeleteDC(canvas);
    DeleteObject(title);
    DeleteObject(label);
    DeleteObject(number);
    DeleteObject(small);
    ExitProcess(result < 0 ? 1 : 0);
}
