// The encoder of one VM. Its key comes on the standard input, whose end is this program's;
// its port goes to the standard output. With `--port N`, reattaches to an existing bridge
// and binds port N so the CLI can restart a dead or hung helper without restarting the VM.
#include "apg3_session.h"
#include "encoder.h"
#include <fcntl.h>
#include <io.h>
#include <mfapi.h>
#include <process.h>
#include <stdlib.h>
#include <ws2tcpip.h>

#ifndef PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
#define PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION 0x4
#endif

enum {
    // Commit each worker's stack up front so low commit rejects only the new connection
    // instead of faulting with STATUS_STACK_OVERFLOW inside a GPU driver DLL.
    WORKER_STACK_BYTES = 1024 * 1024,
    // Keep headroom before allocating a fresh D3D11 device + hardware encoder session.
    MIN_AVAIL_COMMIT_BYTES = 256ULL * 1024 * 1024,
};

static char encoder_key[KEY];
static uint16_t requested_port;

typedef struct {
    SOCKET client;
    Gpu gpu;
    // What the encoder reads the next frame from.
    ID3D11Texture2D *input;
    Encoder *encoder;
    Settings settings;
    bool owes_keyframe;
    unsigned frames, missed;
    LONGLONG ticks;
} Connection;

static LONGLONG ticks(void) {
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    return now.QuadPart;
}

static bool has_commit_headroom(void) {
    MEMORYSTATUSEX mem = {.dwLength = sizeof mem};
    return !GlobalMemoryStatusEx(&mem) || mem.ullAvailPageFile >= MIN_AVAIL_COMMIT_BYTES;
}

static void close_encoder(Connection *connection) {
    if (connection->encoder)
        connection->encoder->kind->close(connection->encoder);
    if (connection->input)
        ID3D11Texture2D_Release(connection->input);
    connection->encoder = NULL;
    connection->input = NULL;
}

static bool prepare(Connection *connection, const Settings *settings) {
    if (connection->input && same_settings(settings, &connection->settings))
        return true;
    close_encoder(connection);
    if (!connection->gpu.device) {
        if (!has_commit_headroom() || !gpu_open(&connection->gpu))
            return false;
    }
    connection->settings = *settings;
    connection->input = gpu_make_texture(&connection->gpu, settings);
    return connection->input != NULL;
}

// NVENC first: it takes RGBA as it is. Elsewhere, and where it has no session to spare, the
// one that Windows knows.
static bool open_encoder(Connection *connection) {
    if (!has_commit_headroom())
        return false;
    const Gpu *gpu = &connection->gpu;
    const Settings *settings = &connection->settings;
    connection->encoder = nvenc_open(gpu, settings, connection->input);
    if (!connection->encoder)
        connection->encoder = media_foundation_open(gpu, settings, connection->input);
    connection->owes_keyframe = true;
    return connection->encoder != NULL;
}

// False to end the connection. A packet without data tells of a missed texture.
static bool encode_request(void *ctx, const Request *request, Apg3Frame *frame) {
    Connection *connection = (Connection *)ctx;
    LONGLONG began = ticks();
    connection->owes_keyframe |= request->keyframe;
    Presence presence = textures_wait(request->texture);
    // The texture is copied before an encoder is opened: by then it would be gone.
    if (presence == TEXTURE_THERE)
        presence = prepare(connection, &request->settings)
                       ? textures_copy(&connection->gpu, request->texture, &request->settings, connection->input)
                       : TEXTURE_UNAVAILABLE;
    if (presence == TEXTURE_MISSED)
        ++connection->missed;
    if (presence != TEXTURE_THERE)
        return presence == TEXTURE_MISSED;
    if (!connection->encoder && !open_encoder(connection))
        return false;
    Packet packet = {0};
    if (!connection->encoder->kind->encode(connection->encoder, connection->owes_keyframe, &packet) ||
        !packet.length || packet.length > LARGEST_FRAME)
        return false;
    connection->owes_keyframe &= !packet.keyframe;
    ++connection->frames;
    connection->ticks += ticks() - began;
    *frame = (Apg3Frame){.data = packet.data, .length = packet.length, .keyframe = packet.keyframe};
    return true;
}

static bool set_timeout(SOCKET client, int which, DWORD ms) {
    return !setsockopt(client, SOL_SOCKET, which, (const char *)&ms, sizeof ms);
}

static bool greet(SOCKET client) {
    BOOL on = TRUE;
    return !setsockopt(client, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof on) &&
           set_timeout(client, SO_SNDTIMEO, 5000) && set_timeout(client, SO_RCVTIMEO, 5000) &&
           apg3_handshake(client, encoder_key) &&
           // A window at rest asks for nothing until it changes.
           set_timeout(client, SO_RCVTIMEO, 0);
}

static unsigned __stdcall connected(void *argument) {
    Connection connection = {.client = (SOCKET)argument};
    if (greet(connection.client)) {
        CoInitializeEx(NULL, COINIT_MULTITHREADED);
        // Open the D3D11 device before the first frame request arrives so the first frame
        // does not miss its texture slot while the device initializes.
        if (textures_bridge_ready() && has_commit_headroom())
            gpu_open(&connection.gpu);
        apg3_serve(connection.client, encode_request, &connection);
        close_encoder(&connection);
        gpu_close(&connection.gpu);
        CoUninitialize();
        LARGE_INTEGER second;
        QueryPerformanceFrequency(&second);
        double ms = connection.ticks * 1000. / second.QuadPart;
        fprintf(stderr, "APG3 closed: %u frames, %u missed, %.2f ms each\n", connection.frames,
                connection.missed, connection.frames ? ms / connection.frames : 0);
    }
    closesocket(connection.client);
    return 0;
}

static bool start_thread(unsigned(__stdcall *run)(void *), void *argument, unsigned stack_size) {
    uintptr_t thread = _beginthreadex(NULL, stack_size, run, argument, 0, NULL);
    if (!thread)
        return false;
    CloseHandle((HANDLE)thread);
    return true;
}

static unsigned __stdcall watch_parent(void *unused) {
    (void)unused;
    while (getchar() != EOF) {
    }
    _exit(0);
}

static void enable_high_res_timers(void) {
    timeBeginPeriod(1);
    PROCESS_POWER_THROTTLING_STATE throttle = {
        .Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        .ControlMask = PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        .StateMask = 0,
    };
    SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &throttle, sizeof throttle);
}

static bool parse_args(int argc, char **argv) {
    if (argc == 1)
        return true;
    if (argc == 3 && !strcmp(argv[1], "--port")) {
        char *end = NULL;
        unsigned long port = strtoul(argv[2], &end, 10);
        if (end && !*end && port >= 1 && port <= 65535) {
            requested_port = (uint16_t)port;
            return true;
        }
    }
    return false;
}

static bool start(int argc, char **argv) {
    if (!parse_args(argc, argv))
        return false;
    char texture_key[KEY + 1];
    WSADATA sockets;
    _setmode(_fileno(stdin), _O_BINARY);
    if (GetEnvironmentVariableA("APERTURE_TEXTURE_KEY", texture_key, sizeof texture_key) != KEY ||
        !valid_key(texture_key) || fread(encoder_key, 1, KEY, stdin) != KEY)
        return false;
    enable_high_res_timers();
    nvenc_preload();
    return textures_start(texture_key, requested_port == 0) && !WSAStartup(MAKEWORD(2, 2), &sockets) &&
           SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE)) && start_thread(watch_parent, NULL, 0);
}

static SOCKET listen_on_loopback(void) {
    SOCKET listener = socket(AF_INET, SOCK_STREAM, 0);
    if (listener == INVALID_SOCKET)
        return INVALID_SOCKET;
    struct sockaddr_in address = {
        .sin_family = AF_INET,
        .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
        .sin_port = htons(requested_port),
    };
    int length = sizeof address;
    int bound = -1;
    // On restart the old helper's socket can take a few milliseconds to release.
    for (int attempt = 0; attempt < (requested_port ? 40 : 1); ++attempt) {
        bound = bind(listener, (struct sockaddr *)&address, length);
        if (!bound || WSAGetLastError() != WSAEADDRINUSE)
            break;
        Sleep(50);
    }
    if (bound || listen(listener, 16) || getsockname(listener, (struct sockaddr *)&address, &length)) {
        closesocket(listener);
        return INVALID_SOCKET;
    }
    printf("%u\n", ntohs(address.sin_port));
    fflush(stdout);
    return listener;
}

int main(int argc, char **argv) {
    SOCKET listener = start(argc, argv) ? listen_on_loopback() : INVALID_SOCKET;
    if (listener == INVALID_SOCKET)
        return 1;
    for (;;) {
        SOCKET client = accept(listener, NULL, NULL);
        if (client != INVALID_SOCKET && !start_thread(connected, (void *)client, WORKER_STACK_BYTES))
            closesocket(client);
    }
}
