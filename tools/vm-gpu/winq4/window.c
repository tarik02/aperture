// QEMU draws with WGL, for which it needs a window, and nobody needs to see that. With
// OMARCHY_SDL_HOLD_WINDOWS_MS it makes the window hidden and marks it as held for a launcher to
// show. It shows a held window itself after a minute, unless SDL reports that it was shown.
#include "producer.h"
#include <windows.h>

static BOOL CALLBACK say_shown(HWND window, LPARAM unused) {
    (void)unused;
    // SDL believes this message, which ShowWindow sends before it shows a window. Showing it
    // where nobody sees it would not do: Windows 11 then gives the process timers of 15 ms.
    if (GetPropW(window, L"TryOmarchy.HeldWindow"))
        SendMessageW(window, WM_SHOWWINDOW, TRUE, 0);
    return TRUE;
}

void apv_keep_window_hidden(void) { EnumThreadWindows(GetCurrentThreadId(), say_shown, 0); }
