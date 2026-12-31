#pragma once
#define COBJMACROS
#include <windows.h>
#include <bcrypt.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <stdint.h>
#include <stdio.h>

#define SLOTS 4

typedef struct {
    volatile LONG64 generation;
    volatile LONG instance;
} Published;

typedef struct {
    LONG instance;
    ID3D11Texture2D *texture;
    IDXGIKeyedMutex *lock;
    HANDLE handle;
} Slot;

static Slot slots[SLOTS];
typedef struct {
    Published entries[SLOTS];
    volatile LONG64 latest;
} Ring;

static Ring *ring;
static WCHAR prefix[64];

static void clear_slot(Slot *slot) {
    if (slot->handle) CloseHandle(slot->handle);
    if (slot->lock) IDXGIKeyedMutex_Release(slot->lock);
    if (slot->texture) ID3D11Texture2D_Release(slot->texture);
    *slot = (Slot){0};
}

static void slot_name(WCHAR name[96], unsigned n, LONG instance) {
    swprintf(name, 96, L"%ls_%u_%ld", prefix, n, instance);
}

static int connect_ring(const unsigned char key[64], int create) {
    BCRYPT_ALG_HANDLE alg;
    BYTE digest[32];
    if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, NULL, 0) != 0) return 0;
    BCRYPT_HASH_HANDLE hash = NULL;
    NTSTATUS status = BCryptCreateHash(alg, &hash, NULL, 0, NULL, 0, 0);
    if (!status) status = BCryptHashData(hash, (PUCHAR)key, 64, 0);
    if (!status) status = BCryptFinishHash(hash, digest, sizeof digest, 0);
    if (hash) BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(alg, 0);
    if (status) return 0;
    wcscpy(prefix, L"Local\\Aperture_");
    for (int i = 0; i < 16; ++i) swprintf(prefix + wcslen(prefix), 3, L"%02x", digest[i]);
    HANDLE file;
    if (create) {
        file = CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, sizeof(Ring), prefix);
        if (file && GetLastError() == ERROR_ALREADY_EXISTS) { CloseHandle(file); return 0; }
    } else {
        file = OpenFileMappingW(FILE_MAP_WRITE, FALSE, prefix);
    }
    if (!file) return 0;
    ring = MapViewOfFile(file, FILE_MAP_WRITE, 0, 0, sizeof(Ring));
    if (!create || !ring) CloseHandle(file);
    return ring != NULL;
}
