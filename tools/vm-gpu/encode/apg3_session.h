// Portable APG3 connection framing: handshake, request parsing, and frame reply loop.
// Used by host-encoder.exe (Windows) and test_apg3.c (Linux CI).
#pragma once
#include "protocol.h"
#ifdef _WIN32
#include <winsock2.h>
typedef SOCKET Apg3Socket;
#else
#include <arpa/inet.h>
#include <sys/socket.h>
typedef int Apg3Socket;
#endif

typedef struct {
    const unsigned char *data;
    uint32_t length;
    bool keyframe;
} Apg3Frame;

typedef bool (*Apg3EncodeFn)(void *ctx, const Request *request, Apg3Frame *frame);

static inline bool apg3_recv_all(Apg3Socket client, void *into, int length) {
    for (char *at = (char *)into; length;) {
        int count = (int)recv(client, at, length, 0);
        if (count <= 0)
            return false;
        at += count;
        length -= count;
    }
    return true;
}

static inline bool apg3_send_all(Apg3Socket client, const void *data, int length) {
    for (const char *at = (const char *)data; length;) {
        int count = (int)send(client, at, length, 0);
        if (count <= 0)
            return false;
        at += count;
        length -= count;
    }
    return true;
}

static inline bool apg3_handshake(Apg3Socket client, const char expected_key[KEY]) {
    char key[KEY];
    return apg3_recv_all(client, key, KEY) && same_key(key, expected_key) &&
           apg3_send_all(client, "APG3", 4);
}

static inline bool apg3_send_frame(Apg3Socket client, const Apg3Frame *frame) {
    if (frame->length > LARGEST_FRAME)
        return false;
    uint32_t prefix = htonl(frame->length);
    return apg3_send_all(client, &prefix, (int)sizeof prefix) &&
           (!frame->length || apg3_send_all(client, frame->data, (int)frame->length));
}

static inline void apg3_serve(Apg3Socket client, Apg3EncodeFn encode, void *ctx) {
    unsigned char bytes[REQUEST];
    Request request;
    while (apg3_recv_all(client, bytes, REQUEST) && read_request(bytes, &request)) {
        Apg3Frame frame = {0};
        if (!encode(ctx, &request, &frame) || !apg3_send_frame(client, &frame))
            return;
    }
}
