// QEMU's only display here with WGL is a window of SDL's. It is needed to draw with and not to
// be seen: it never becomes visible, and so has no button in the taskbar and takes no focus.
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <process.h>

static LRESULT CALLBACK refuse_focus(int code, WPARAM wparam, LPARAM lparam) {
    if (code == HCBT_ACTIVATE || code == HCBT_SETFOCUS)
        return 1;
    return CallNextHookEx(NULL, code, wparam, lparam);
}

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

// ShowWindow tells a window that it is about to be shown, and then asks it about its place.
// Any sooner SDL, which looks at the procedure of a window it has made, would call ours from
// its own and its own from ours.
static LRESULT CALLBACK take_over(int code, WPARAM wparam, LPARAM lparam) {
    const CWPSTRUCT *sent = (const CWPSTRUCT *)lparam;
    if (code == HC_ACTION && sent->message == WM_SHOWWINDOW && sent->wParam &&
        !(GetWindowLongPtrW(sent->hwnd, GWL_STYLE) & WS_CHILD) && !GetPropW(sent->hwnd, PROCEDURE)) {
        SetPropW(sent->hwnd, PROCEDURE, (HANDLE)GetWindowLongPtrW(sent->hwnd, GWLP_WNDPROC));
        SetWindowLongPtrW(sent->hwnd, GWLP_WNDPROC, (LONG_PTR)stay_hidden);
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
        SetWindowsHookExW(WH_CALLWNDPROC, take_over, NULL, GetCurrentThreadId());
        SetWindowsHookExW(WH_CBT, refuse_focus, NULL, GetCurrentThreadId());
        keep_pace();
    }
    return TRUE;
}
