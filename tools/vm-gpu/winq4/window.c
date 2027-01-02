// QEMU's only display here with WGL is a window of SDL's. It is needed to draw with and not to
// be seen: it never becomes visible, and so has no button in the taskbar and takes no focus.
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <process.h>

static const WCHAR PROCEDURE[] = L"Aperture.WindowProcedure";

static LRESULT CALLBACK stay_hidden(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    WNDPROC theirs = (WNDPROC)GetPropW(window, PROCEDURE);
    if (message == WM_WINDOWPOSCHANGING) {
        WINDOWPOS *position = (WINDOWPOS *)lparam;
        position->flags = (position->flags & ~SWP_SHOWWINDOW) | SWP_NOACTIVATE;
    }
    if (message == WM_NCDESTROY) {
        SetWindowLongPtrW(window, GWLP_WNDPROC, (LONG_PTR)theirs);
        RemovePropW(window, PROCEDURE);
    }
    return CallWindowProcW(theirs, window, message, wparam, lparam);
}

static LRESULT CALLBACK watch(int code, WPARAM wparam, LPARAM lparam) {
    if (code == HCBT_ACTIVATE || code == HCBT_SETFOCUS)
        return 1;
    HWND window = (HWND)wparam;
    WCHAR class[16];
    if (code == HCBT_CREATEWND && GetClassNameW(window, class, ARRAYSIZE(class)) &&
        !wcscmp(class, L"SDL_app") && !(((CBT_CREATEWNDW *)lparam)->lpcs->style & WS_CHILD)) {
        SetPropW(window, PROCEDURE, (HANDLE)GetWindowLongPtrW(window, GWLP_WNDPROC));
        SetWindowLongPtrW(window, GWLP_WNDPROC, (LONG_PTR)stay_hidden);
    }
    return CallNextHookEx(NULL, code, wparam, lparam);
}

// Windows gives a process whose windows are hidden less of the processor, and coarser timers.
static void keep_pace(void) {
    PROCESS_POWER_THROTTLING_STATE state = {
        .Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        .ControlMask =
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
    };
    SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &state, sizeof state);
}

// QEMU is linked to this library: it is loaded on the thread that makes the window, before it
// does.
BOOL WINAPI DllMain(HINSTANCE library, DWORD reason, void *reserved) {
    (void)library, (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        SetWindowsHookExW(WH_CBT, watch, NULL, GetCurrentThreadId());
        keep_pace();
    }
    return TRUE;
}
