#include "server.h"
#include "encoder.h"
#include "rings.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static const char *encoder_key, *texture_key;
static int listener = -1;

typedef struct {
    bool missed;
    bool keyframe;
    uint64_t began;
} Asked;

typedef struct {
    int client;
    int wake[2];
    Encoder *encoder;
    Settings settings;
    uint64_t source;
    Asked asked[OUTSTANDING];
    unsigned requests, answers;
    bool owes_keyframe;
    unsigned char request[REQUEST];
    size_t received;
    bool ended;
    unsigned frames, missed;
    uint64_t encoding_ns;
} Connection;

static bool send_all(int client, const void *data, size_t length) {
    for (const char *at = data; length;) {
        ssize_t sent = send(client, at, length, 0);
        if (sent < 0 && errno == EINTR)
            continue;
        if (sent <= 0)
            return false;
        at += sent;
        length -= (size_t)sent;
    }
    return true;
}

static bool send_frame(int client, const unsigned char *data, uint32_t length) {
    uint32_t prefix = htonl(length);
    return send_all(client, &prefix, sizeof prefix) && send_all(client, data, length);
}

static unsigned waiting(const Connection *connection) { return connection->requests - connection->answers; }

static bool answer_encoded(Connection *connection) {
    char byte;
    if (read(connection->wake[0], &byte, 1) != 1)
        return false;
    Asked *asked = &connection->asked[connection->answers++ % OUTSTANDING];
    const unsigned char *data;
    uint32_t length;
    bool keyframe;
    if (!encoder_take(connection->encoder, &data, &length, &keyframe))
        return false;
    connection->owes_keyframe |= asked->keyframe && !keyframe;
    connection->encoding_ns += clock_gettime_nsec_np(CLOCK_MONOTONIC) - asked->began;
    ++connection->frames;
    return send_frame(connection->client, data, length);
}

static bool answer_missed(Connection *connection) {
    while (waiting(connection) && connection->asked[connection->answers % OUTSTANDING].missed) {
        ++connection->answers;
        ++connection->missed;
        if (!send_frame(connection->client, NULL, 0))
            return false;
    }
    return true;
}

static bool receive(Connection *connection) {
    ssize_t count = recv(connection->client, connection->request + connection->received,
                         REQUEST - connection->received, 0);
    if (count < 0)
        return errno == EINTR;
    connection->ended = !count;
    connection->received += (size_t)count;
    return true;
}

// False to end the connection. A request for other settings stays until what went before it
// is answered.
static bool begin(Connection *connection) {
    Request request;
    if (!read_request(connection->request, &request))
        return false;
    if (connection->encoder && !same_settings(&request.settings, &connection->settings)) {
        if (waiting(connection))
            return true;
        encoder_close(connection->encoder);
        connection->encoder = NULL;
    }
    connection->received = 0;
    if (connection->source != request.texture.source) {
        rings_leave(connection->source);
        connection->source = request.texture.source;
    }
    connection->owes_keyframe |= request.keyframe;
    Asked *asked = &connection->asked[connection->requests++ % OUTSTANDING];
    *asked = (Asked){.began = clock_gettime_nsec_np(CLOCK_MONOTONIC)};
    CVPixelBufferRef surface =
        rings_take(request.texture, request.settings.width, request.settings.height);
    if (!surface) {
        asked->missed = true;
        return true;
    }
    // Opened with the texture in hand: by the time it is, that would be gone.
    if (!connection->encoder) {
        connection->encoder = encoder_open(&request.settings, connection->wake[1]);
        connection->settings = request.settings;
        connection->owes_keyframe = true;
    }
    asked->keyframe = connection->owes_keyframe;
    connection->owes_keyframe = false;
    bool ok = connection->encoder && encoder_submit(connection->encoder, surface, asked->keyframe);
    CVPixelBufferRelease(surface);
    return ok;
}

static void serve(Connection *connection) {
    while (!connection->ended || waiting(connection)) {
        bool takes_more = !connection->ended && connection->received < REQUEST &&
                          waiting(connection) < OUTSTANDING;
        struct pollfd fds[] = {
            {connection->wake[0], POLLIN, 0},
            {takes_more ? connection->client : -1, POLLIN, 0},
        };
        int ready = poll(fds, 2, waiting(connection) || connection->received ? 5000 : -1);
        if (ready < 0 && errno == EINTR)
            continue;
        if (ready <= 0)
            return;
        if (fds[0].revents && !answer_encoded(connection))
            return;
        if (fds[1].revents && !receive(connection))
            return;
        if (connection->received == REQUEST && waiting(connection) < OUTSTANDING && !begin(connection))
            return;
        if (!answer_missed(connection))
            return;
    }
}

static bool greet(int client) {
    int on = 1;
    struct timeval timeout = {5, 0};
    char key[KEY];
    return !setsockopt(client, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on) &&
           !setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on) &&
           !setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout) &&
           !setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout) &&
           recv(client, key, KEY, MSG_WAITALL) == KEY && same_key(key, encoder_key) &&
           send_all(client, "APG3", 4);
}

static void *connected(void *argument) {
    Connection connection = {.client = (int)(intptr_t)argument};
    if (greet(connection.client) && !pipe(connection.wake)) {
        serve(&connection);
        encoder_close(connection.encoder);
        rings_leave(connection.source);
        close(connection.wake[0]);
        close(connection.wake[1]);
        fprintf(stderr, "APG3 closed: %u frames, %u missed, %.2f ms each\n", connection.frames,
                connection.missed, connection.frames ? connection.encoding_ns / 1e6 / connection.frames : 0);
    }
    close(connection.client);
    return NULL;
}

static bool start_thread(void *(*run)(void *), void *argument) {
    pthread_t thread;
    if (pthread_create(&thread, NULL, run, argument))
        return false;
    pthread_detach(thread);
    return true;
}

static void *accept_all(void *unused) {
    for (;;) {
        int client = accept(listener, NULL, NULL);
        if (client >= 0) {
            fcntl(client, F_SETFD, FD_CLOEXEC);
            if (!start_thread(connected, (void *)(intptr_t)client))
                close(client);
        } else if (errno == EMFILE || errno == ENFILE) {
            usleep(100000);
        } else if (errno != EINTR && errno != ECONNABORTED) {
            fprintf(stderr, "APG3 accepts no more: %s\n", strerror(errno));
            return unused;
        }
    }
}

// The descriptor in `fd:N`, kept from programs this one starts; -1 when it names none.
static int inherited(const char *address) {
    if (!address || strncmp(address, "fd:", 3))
        return -1;
    char *end;
    long fd = strtol(address + 3, &end, 10);
    if (*end || fd < 3 || fd > INT_MAX || fcntl((int)fd, F_SETFD, FD_CLOEXEC))
        return -1;
    return (int)fd;
}

static bool is_loopback(int fd) {
    struct sockaddr_in address;
    socklen_t length = sizeof address;
    return !getsockname(fd, (struct sockaddr *)&address, &length) && address.sin_family == AF_INET &&
           address.sin_addr.s_addr == htonl(INADDR_LOOPBACK);
}

static void *watch_parent(void *argument) {
    int fd = (int)(intptr_t)argument;
    char byte;
    ssize_t count;
    while ((count = read(fd, &byte, 1)) > 0 || (count < 0 && errno == EINTR)) {
    }
    _exit(0);
}

const char *server_texture_key(void) { return texture_key; }

void server_start(void) {
    const char *parent = getenv("APERTURE_PARENT"), *address = getenv("APERTURE_HOST_ENCODER");
    if (parent) {
        int fd = inherited(parent);
        if (fd < 0 || !start_thread(watch_parent, (void *)(intptr_t)fd)) {
            fprintf(stderr, "APERTURE_PARENT is not a descriptor\n");
            _exit(1);
        }
    }
    if (!address)
        return;
    const char *key = getenv("APERTURE_TEXTURE_KEY");
    encoder_key = getenv("APERTURE_ENCODER_KEY");
    listener = inherited(address);
    if (!valid_key(key) || !valid_key(encoder_key) || listener < 0 || !is_loopback(listener) ||
        fcntl(listener, F_SETFL, 0) || listen(listener, 16) || !start_thread(accept_all, NULL)) {
        fprintf(stderr, "APG3 is not served: bad keys or listener\n");
        return;
    }
    texture_key = key;
    fprintf(stderr, "APG3 listens on loopback\n");
}
