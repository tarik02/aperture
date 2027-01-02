// Unit tests for protocol.h and the APG3 server framing (apg3_session.h) over loopback TCP.
// Runs on Linux in CI with ASan + UBSan, no GPU required.
#include "apg3_session.h"
#include <assert.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static const char TEST_KEY[KEY + 1] =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

static void write_u32(unsigned char out[4], uint32_t v) {
    out[0] = (unsigned char)(v >> 24);
    out[1] = (unsigned char)(v >> 16);
    out[2] = (unsigned char)(v >> 8);
    out[3] = (unsigned char)v;
}

static void write_u64(unsigned char out[8], uint64_t v) {
    write_u32(out, (uint32_t)(v >> 32));
    write_u32(out + 4, (uint32_t)v);
}

static void pack_request(unsigned char out[REQUEST], uint32_t w, uint32_t h, uint32_t fps,
                         uint32_t kbps, uint32_t keyframe, uint64_t source, uint64_t gen) {
    write_u32(out, w);
    write_u32(out + 4, h);
    write_u32(out + 8, fps);
    write_u32(out + 12, kbps);
    write_u32(out + 16, keyframe);
    write_u64(out + 20, source);
    write_u64(out + 28, gen);
}

typedef struct {
    bool owes_keyframe;
    unsigned encoded;
    unsigned missed;
} StubState;

static const unsigned char IDR_PAYLOAD[] = {0, 0, 0, 1, 0x65, 0xaa};
static const unsigned char P_PAYLOAD[] = {0, 0, 0, 1, 0x41, 0xbb};

static bool stub_encode(void *ctx, const Request *req, Apg3Frame *frame) {
    StubState *st = (StubState *)ctx;
    st->owes_keyframe |= req->keyframe;
    // Generation 2 simulates a missed texture: must answer 0 bytes and keep keyframe owed.
    if (req->texture.generation == 2) {
        ++st->missed;
        *frame = (Apg3Frame){0};
        return true;
    }
    ++st->encoded;
    if (st->owes_keyframe) {
        *frame = (Apg3Frame){IDR_PAYLOAD, (uint32_t)sizeof IDR_PAYLOAD, true};
        st->owes_keyframe = false;
    } else {
        *frame = (Apg3Frame){P_PAYLOAD, (uint32_t)sizeof P_PAYLOAD, false};
    }
    return true;
}

typedef struct {
    int listener;
    int expected_clients;
} ServerArgs;

static void *client_worker(void *arg) {
    int client = *(int *)arg;
    free(arg);
    if (apg3_handshake(client, TEST_KEY)) {
        StubState st = {.owes_keyframe = true};
        apg3_serve(client, stub_encode, &st);
    }
    close(client);
    return NULL;
}

static void *server_loop(void *arg) {
    ServerArgs *sa = (ServerArgs *)arg;
    for (int i = 0; i < sa->expected_clients; ++i) {
        int client = accept(sa->listener, NULL, NULL);
        assert(client >= 0);
        int *fd = malloc(sizeof *fd);
        assert(fd);
        *fd = client;
        pthread_t th;
        assert(pthread_create(&th, NULL, client_worker, fd) == 0);
        pthread_detach(th);
    }
    return NULL;
}

static int connect_to(uint16_t port) {
    int s = socket(AF_INET, SOCK_STREAM, 0);
    assert(s >= 0);
    struct sockaddr_in addr = {
        .sin_family = AF_INET,
        .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
        .sin_port = htons(port),
    };
    assert(connect(s, (struct sockaddr *)&addr, sizeof addr) == 0);
    return s;
}

static void expect_eof(int s) {
    char b;
    assert(recv(s, &b, 1, 0) <= 0);
    close(s);
}

static void test_markers(void) {
    Texture tex = {0};
    char valid[MARKER + 1];
    snprintf(valid, sizeof valid, "APV2:%s:0000000000000001:000000000000002a", TEST_KEY);
    assert(is_marker(valid, MARKER));
    assert(read_marker(valid, MARKER, TEST_KEY, &tex));
    assert(tex.source == 1 && tex.generation == 0x2a);

    // Wrong key, uppercase hex, zero source/gen, truncated length must all fail.
    char bad[MARKER + 1];
    memcpy(bad, valid, sizeof bad);
    bad[5] = 'f';
    assert(!read_marker(bad, MARKER, TEST_KEY, &tex));

    memcpy(bad, valid, sizeof bad);
    bad[85] = 'A';
    assert(!read_marker(bad, MARKER, TEST_KEY, &tex));

    snprintf(bad, sizeof bad, "APV2:%s:0000000000000000:0000000000000001", TEST_KEY);
    assert(!read_marker(bad, MARKER, TEST_KEY, &tex));

    snprintf(bad, sizeof bad, "APV2:%s:0000000000000001:0000000000000000", TEST_KEY);
    assert(!read_marker(bad, MARKER, TEST_KEY, &tex));

    assert(!read_marker(valid, MARKER - 1, TEST_KEY, &tex));
    assert(!is_marker("OTHER:1234", 10));
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    test_markers();

    int listener = socket(AF_INET, SOCK_STREAM, 0);
    assert(listener >= 0);
    struct sockaddr_in addr = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    socklen_t len = sizeof addr;
    assert(bind(listener, (struct sockaddr *)&addr, len) == 0);
    assert(listen(listener, 16) == 0);
    assert(getsockname(listener, (struct sockaddr *)&addr, &len) == 0);
    uint16_t port = ntohs(addr.sin_port);

    ServerArgs sa = {.listener = listener, .expected_clients = 10};
    pthread_t srv;
    assert(pthread_create(&srv, NULL, server_loop, &sa) == 0);

    // 1. Wrong key closes without sending APG3.
    {
        int s = connect_to(port);
        char wrong[KEY];
        memset(wrong, '0', sizeof wrong);
        assert(apg3_send_all(s, wrong, KEY));
        expect_eof(s);
    }

    // 2. Truncated key closes cleanly.
    {
        int s = connect_to(port);
        assert(apg3_send_all(s, TEST_KEY, 17));
        shutdown(s, SHUT_WR);
        expect_eof(s);
    }

    // 3..8. Malformed requests after valid handshake must close connection cleanly.
    unsigned char bad_reqs[6][REQUEST];
    pack_request(bad_reqs[0], 1921, 1080, 60, 0, 0, 1, 1);         // odd width
    pack_request(bad_reqs[1], 1920, 1081, 60, 0, 0, 1, 1);         // odd height
    pack_request(bad_reqs[2], 0, 1080, 60, 0, 0, 1, 1);            // zero width
    pack_request(bad_reqs[3], 4098, 2160, 60, 0, 0, 1, 1);         // > 4096
    pack_request(bad_reqs[4], 1920, 1080, 241, 0, 0, 1, 1);        // fps > 240
    pack_request(bad_reqs[5], 1920, 1080, 60, 100001, 0, 1, 1);    // kbps > 100000
    for (int i = 0; i < 6; ++i) {
        int s = connect_to(port);
        char magic[4];
        assert(apg3_send_all(s, TEST_KEY, KEY));
        assert(apg3_recv_all(s, magic, 4) && memcmp(magic, "APG3", 4) == 0);
        assert(apg3_send_all(s, bad_reqs[i], REQUEST));
        expect_eof(s);
    }

    // 9. Truncated request closes cleanly.
    {
        int s = connect_to(port);
        char magic[4];
        assert(apg3_send_all(s, TEST_KEY, KEY));
        assert(apg3_recv_all(s, magic, 4) && memcmp(magic, "APG3", 4) == 0);
        assert(apg3_send_all(s, bad_reqs[0], 12));
        shutdown(s, SHUT_WR);
        expect_eof(s);
    }

    // 10. Valid session: missed frame (gen 2) with force IDR keeps IDR owed for gen 3.
    {
        int s = connect_to(port);
        char magic[4];
        assert(apg3_send_all(s, TEST_KEY, KEY));
        assert(apg3_recv_all(s, magic, 4) && memcmp(magic, "APG3", 4) == 0);

        unsigned char req[REQUEST];
        uint32_t net_len;
        unsigned char buf[16];

        // Frame 1: initial IDR
        pack_request(req, 1920, 1080, 60, 0, 0, 1, 1);
        assert(apg3_send_all(s, req, REQUEST));
        assert(apg3_recv_all(s, &net_len, 4) && ntohl(net_len) == sizeof IDR_PAYLOAD);
        assert(apg3_recv_all(s, buf, (int)sizeof IDR_PAYLOAD) &&
               memcmp(buf, IDR_PAYLOAD, sizeof IDR_PAYLOAD) == 0);

        // Frame 2: missed texture with force_idr=1 -> 0 bytes, IDR stays owed
        pack_request(req, 1920, 1080, 60, 0, 1, 1, 2);
        assert(apg3_send_all(s, req, REQUEST));
        assert(apg3_recv_all(s, &net_len, 4) && ntohl(net_len) == 0);

        // Frame 3: force_idr=0, must still emit IDR because frame 2 was missed
        pack_request(req, 1920, 1080, 60, 0, 0, 1, 3);
        assert(apg3_send_all(s, req, REQUEST));
        assert(apg3_recv_all(s, &net_len, 4) && ntohl(net_len) == sizeof IDR_PAYLOAD);
        assert(apg3_recv_all(s, buf, (int)sizeof IDR_PAYLOAD) &&
               memcmp(buf, IDR_PAYLOAD, sizeof IDR_PAYLOAD) == 0);

        // Frame 4: normal P-frame
        pack_request(req, 1920, 1080, 60, 0, 0, 1, 4);
        assert(apg3_send_all(s, req, REQUEST));
        assert(apg3_recv_all(s, &net_len, 4) && ntohl(net_len) == sizeof P_PAYLOAD);
        assert(apg3_recv_all(s, buf, (int)sizeof P_PAYLOAD) &&
               memcmp(buf, P_PAYLOAD, sizeof P_PAYLOAD) == 0);

        close(s);
    }

    pthread_join(srv, NULL);
    close(listener);
    puts("apg3 tests passed");
    return 0;
}
