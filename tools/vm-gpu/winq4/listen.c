// libslirp lets one connection wait on the ports that QEMU forwards, and Windows has the others
// that come at the same moment fail or try again after half a second, as those of a browser do that
// opens a workbench. So its `listen` is replaced, before QEMU's `main` runs.
#include <winsock2.h>
#include <windows.h>

static int WSAAPI listen_for_many(SOCKET listener, int waiting) { return listen(listener, max(waiting, 128)); }

static void replace_import(BYTE *module, FARPROC theirs, FARPROC ours) {
    const IMAGE_NT_HEADERS *headers = (void *)(module + ((IMAGE_DOS_HEADER *)module)->e_lfanew);
    DWORD imports = headers->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress;
    for (const IMAGE_IMPORT_DESCRIPTOR *library = (void *)(module + imports); library->Name; ++library) {
        for (FARPROC *import = (FARPROC *)(module + library->FirstThunk); *import; ++import) {
            DWORD access;
            if (*import != theirs || !VirtualProtect(import, sizeof *import, PAGE_READWRITE, &access))
                continue;
            *import = ours;
            VirtualProtect(import, sizeof *import, access, &access);
        }
    }
}

__attribute__((constructor)) static void let_connections_wait(void) {
    HMODULE slirp = GetModuleHandleW(L"libslirp-0.dll");
    FARPROC theirs = GetProcAddress(GetModuleHandleW(L"ws2_32.dll"), "listen");
    if (slirp && theirs)
        replace_import((BYTE *)slirp, theirs, (FARPROC)listen_for_many);
}
