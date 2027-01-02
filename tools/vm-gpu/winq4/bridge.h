// The memory that QEMU, which fills the textures, shares with the encoder, which reads them.
// The textures themselves are found by name; a keyed mutex guards what is in each.
#pragma once
#define COBJMACROS
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <winsock2.h>
#include <windows.h>
#include <bcrypt.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <stdio.h>
#include "protocol.h"

enum { RINGS = 16, SLOTS = 2, MUTEX_KEY = 0 };

typedef struct {
    volatile LONG64 generation;
    // Part of the texture's name, and never that of another.
    volatile LONG texture;
} Slot;

// The textures of one source.
typedef struct {
    volatile LONG64 source;
    volatile LONG64 latest;
    Slot slots[SLOTS];
} Ring;

typedef enum { BRIDGE_UNUSED, BRIDGE_READY, BRIDGE_UNAVAILABLE } BridgeState;

typedef struct {
    volatile LONG state;
    // The one the guest's graphics run on, once the bridge is ready.
    LUID adapter;
    Ring rings[RINGS];
} Shared;

typedef struct {
    Shared *shared;
    // A hash of the texture key, which names what both sides open.
    WCHAR prefix[64];
} Bridge;

static inline LONG64 load64(volatile LONG64 *value) { return InterlockedCompareExchange64(value, 0, 0); }

static inline LONG load32(volatile LONG *value) { return InterlockedCompareExchange(value, 0, 0); }

static inline void texture_name(const Bridge *bridge, LONG texture, WCHAR name[96]) {
    swprintf(name, 96, L"%ls_%ld", bridge->prefix, texture);
}

static inline bool name_bridge(Bridge *bridge, const char key[KEY]) {
    BYTE digest[32];
    if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, NULL, 0, (PUCHAR)key, KEY, digest, sizeof digest))
        return false;
    wcscpy(bridge->prefix, L"Local\\Aperture_APV2_");
    for (int i = 0; i < 16; ++i)
        swprintf(bridge->prefix + wcslen(bridge->prefix), 3, L"%02x", digest[i]);
    return true;
}

// The encoder makes the memory before QEMU starts, and both keep it for as long as they run.
static inline bool open_bridge(Bridge *bridge, const char key[KEY], bool make) {
    if (!name_bridge(bridge, key))
        return false;
    HANDLE memory = make ? CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, sizeof(Shared),
                                              bridge->prefix)
                         : OpenFileMappingW(FILE_MAP_WRITE, FALSE, bridge->prefix);
    if (!memory || (make && GetLastError() == ERROR_ALREADY_EXISTS))
        return false;
    bridge->shared = MapViewOfFile(memory, FILE_MAP_WRITE, 0, 0, sizeof(Shared));
    return bridge->shared != NULL;
}
