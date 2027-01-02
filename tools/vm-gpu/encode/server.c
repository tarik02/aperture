// The encoder of one VM. Its key comes on the standard input, whose end is this program's;
// its port goes to the standard output.
#include "encoder.h"
#include <fcntl.h>
#include <io.h>
#include <mfapi.h>
#include <process.h>
#include <stdlib.h>
#include <ws2tcpip.h>

static char encoder_key[KEY];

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

static bool receive_all(SOCKET client, void *into, int length) {
    for (char *at = into; length;) {
        int count = recv(client, at, length, 0);
        if (count <= 0)
            return false;
        at += count;
        length -= count;
    }
    return true;
}

static bool send_all(SOCKET client, const void *data, int length) {
    for (const char *at = data; length;) {
        int count = send(client, at, length, 0);
        if (count <= 0)
            return false;
        at += count;
        length -= count;
    }
    return true;
}

static bool send_frame(SOCKET client, const Packet *packet) {
    uint32_t prefix = htonl(packet->length);
    return send_all(client, &prefix, sizeof prefix) && send_all(client, packet->data, (int)packet->length);
}

static LONGLONG ticks(void) {
    LARGE_INTEGER now;
    QueryPerformanceCounter(&now);
    return now.QuadPart;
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
    if (!connection->gpu.device && !gpu_open(&connection->gpu))
        return false;
    connection->settings = *settings;
    connection->input = gpu_make_texture(&connection->gpu, settings);
    return connection->input != NULL;
}

// NVENC first: it takes RGBA as it is. Elsewhere, and where it has no session to spare, the
// one that Windows knows.
static bool open_encoder(Connection *connection) {
    const Gpu *gpu = &connection->gpu;
    const Settings *settings = &connection->settings;
    connection->encoder = nvenc_open(gpu, settings, connection->input);
    if (!connection->encoder)
        connection->encoder = media_foundation_open(gpu, settings, connection->input);
    connection->owes_keyframe = true;
    return connection->encoder != NULL;
}

// False to end the connection. A packet without data tells of a missed texture.
static bool encode(Connection *connection, const Request *request, Packet *packet) {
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
    if (!connection->encoder->kind->encode(connection->encoder, connection->owes_keyframe, packet) ||
        !packet->length || packet->length > LARGEST_FRAME)
        return false;
    connection->owes_keyframe &= !packet->keyframe;
    ++connection->frames;
    connection->ticks += ticks() - began;
    return true;
}

static void serve(Connection *connection) {
    unsigned char bytes[REQUEST];
    Request request;
    while (receive_all(connection->client, bytes, REQUEST) && read_request(bytes, &request)) {
        Packet packet = {0};
        if (!encode(connection, &request, &packet) || !send_frame(connection->client, &packet))
            return;
    }
}

static bool set_timeout(SOCKET client, int which, DWORD ms) {
    return !setsockopt(client, SOL_SOCKET, which, (const char *)&ms, sizeof ms);
}

static bool greet(SOCKET client) {
    char key[KEY];
    BOOL on = TRUE;
    return !setsockopt(client, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof on) &&
           set_timeout(client, SO_SNDTIMEO, 5000) && set_timeout(client, SO_RCVTIMEO, 5000) &&
           receive_all(client, key, KEY) && same_key(key, encoder_key) && send_all(client, "APG4", 4) &&
           // A window at rest asks for nothing until it changes.
           set_timeout(client, SO_RCVTIMEO, 0);
}

static unsigned __stdcall connected(void *argument) {
    Connection connection = {.client = (SOCKET)argument};
    if (greet(connection.client)) {
        CoInitializeEx(NULL, COINIT_MULTITHREADED);
        serve(&connection);
        close_encoder(&connection);
        gpu_close(&connection.gpu);
        CoUninitialize();
        LARGE_INTEGER second;
        QueryPerformanceFrequency(&second);
        double ms = connection.ticks * 1000. / second.QuadPart;
        fprintf(stderr, "APG4 closed: %u frames, %u missed, %.2f ms each\n", connection.frames,
                connection.missed, connection.frames ? ms / connection.frames : 0);
    }
    closesocket(connection.client);
    return 0;
}

static bool start_thread(unsigned(__stdcall *run)(void *), void *argument) {
    uintptr_t thread = _beginthreadex(NULL, 0, run, argument, 0, NULL);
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

static bool start(void) {
    char texture_key[KEY + 1];
    WSADATA sockets;
    _setmode(_fileno(stdin), _O_BINARY);
    if (GetEnvironmentVariableA("APERTURE_TEXTURE_KEY", texture_key, sizeof texture_key) != KEY ||
        !valid_key(texture_key) || fread(encoder_key, 1, KEY, stdin) != KEY)
        return false;
    // Threads that wait for a texture look every millisecond, not every sixteenth.
    timeBeginPeriod(1);
    return textures_start(texture_key) && !WSAStartup(MAKEWORD(2, 2), &sockets) &&
           SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE)) && start_thread(watch_parent, NULL);
}

static SOCKET listen_on_loopback(void) {
    SOCKET listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in address = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    int length = sizeof address;
    if (listener == INVALID_SOCKET || bind(listener, (struct sockaddr *)&address, length) ||
        listen(listener, 16) || getsockname(listener, (struct sockaddr *)&address, &length))
        return INVALID_SOCKET;
    printf("%u\n", ntohs(address.sin_port));
    fflush(stdout);
    return listener;
}

int main(void) {
    SOCKET listener = start() ? listen_on_loopback() : INVALID_SOCKET;
    if (listener == INVALID_SOCKET)
        return 1;
    for (;;) {
        SOCKET client = accept(listener, NULL, NULL);
        if (client != INVALID_SOCKET && !start_thread(connected, (void *)client))
            closesocket(client);
    }
}
