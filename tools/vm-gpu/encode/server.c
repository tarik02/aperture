#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <process.h>
#define CLOSE closesocket
static unsigned __stdcall watch_parent(void *unused) {
    (void)unused;
    if (getchar() == EOF) exit(0);
    return 0;
}
static double now(void) {
    LARGE_INTEGER t, freq;
    QueryPerformanceCounter(&t);
    QueryPerformanceFrequency(&freq);
    return (double)t.QuadPart / freq.QuadPart;
}
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
typedef int SOCKET;
#define INVALID_SOCKET (-1)
#define CLOSE close
static void *watch_parent(void *unused) {
    (void)unused;
    if (getchar() == EOF) exit(0);
    return NULL;
}
static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}
#endif

int encode_frame(const unsigned char *, unsigned, unsigned, unsigned, unsigned,
                 int, const unsigned char **, unsigned *);
void encoder_reset(void);

static int receive(SOCKET socket, void *target, int len) {
    char *p = target;
    while (len > 0) {
        int n = (int)recv(socket, p, len, 0);
        if (n <= 0) return 0;
        p += n;
        len -= n;
    }
    return 1;
}

static int write_all(SOCKET socket, const void *data, int len) {
    const char *p = data;
    while (len > 0) {
        int n = (int)send(socket, p, len, 0);
        if (n <= 0) return 0;
        p += n;
        len -= n;
    }
    return 1;
}

#ifdef __APPLE__
#include <errno.h>
#include <poll.h>

int encode_submit(const unsigned char *, unsigned, unsigned, unsigned, unsigned, int, int);
int encode_receive(const unsigned char **, unsigned *);

// APM2 alternates two slots. A response releases one slot, including on an idle page.
static void serve_apm2(SOCKET client, const unsigned char *mapped) {
    enum { SLOT = 32 << 20 };
    int wake[2];
    if (pipe(wake)) return;
    uint32_t previous[4] = {0}, header[5];
    size_t partial = 0;
    int eof = 0;
    unsigned submitted = 0, frames = 0;
    double start[2], elapsed = 0;
    for (;;) {
        unsigned pending = submitted - frames;
        if (eof && !pending) break;
        struct pollfd fds[] = {
            {!eof && pending < 2 && partial < sizeof header ? client : -1, POLLIN, 0},
            {wake[0], POLLIN, 0},
        };
        int ready = poll(fds, 2, pending ? 5000 : -1);
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0) break;
        if (fds[1].revents) {
            char byte;
            const unsigned char *data;
            unsigned len;
            if (read(wake[0], &byte, 1) != 1 || encode_receive(&data, &len) ||
                !data || !len || len > (16u << 20)) break;
            elapsed += now() - start[frames % 2];
            uint32_t length = htonl(len);
            if (!write_all(client, &length, 4) || !write_all(client, data, len)) break;
            if (++frames % 60 == 0)
                fprintf(stderr, "APM2 %ux%u frames=%u latency_mean_ms=%.3f\n",
                        ntohl(previous[0]), ntohl(previous[1]), frames, elapsed * 1000 / frames);
        }
        if (fds[0].revents) {
            ssize_t n = recv(client, (char *)header + partial, sizeof header - partial, 0);
            if (n < 0 && errno == EINTR) continue;
            if (n < 0) break;
            if (!n) eof = 1;
            partial += (size_t)n;
        }
        if (partial != sizeof header) continue;
        unsigned width = ntohl(header[0]), height = ntohl(header[1]);
        unsigned fps = ntohl(header[2]), kbps = ntohl(header[3]);
        int force = header[4] != 0;
        if (width < 2 || width > 8192 || height < 2 || height > 8192 ||
            width * height > SLOT / 4 || ((width | height) & 1) ||
            !fps || fps > 240 || kbps > 100000) break;
        if (memcmp(header, previous, sizeof previous)) {
            if (submitted != frames) continue;
            encoder_reset();
            memcpy(previous, header, sizeof previous);
            force = 1;
        }
        unsigned slot = submitted % 2;
        start[slot] = now();
        if (encode_submit(mapped + slot * SLOT, width, height, fps, kbps, force, wake[1])) break;
        ++submitted;
        partial = 0;
    }
    encoder_reset();
    close(wake[0]);
    close(wake[1]);
    fprintf(stderr, "APM2 stream closed: %u frames\n", frames);
}
#endif

static void serve(SOCKET client, const unsigned char *key, const unsigned char *mapped) {
    int on = 1;
    setsockopt(client, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof on);
#ifdef _WIN32
    DWORD timeout = 5000;
#else
    struct timeval timeout = {5, 0};
#endif
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, (const char *)&timeout, sizeof timeout);
    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, (const char *)&timeout, sizeof timeout);
    unsigned char token[64];
    if (!receive(client, token, sizeof token)) return;
    unsigned mismatch = 0;
    for (unsigned i = 0; i < sizeof token; ++i) mismatch |= token[i] ^ key[i];
    if (mismatch) return;
#ifdef __APPLE__
    const char *pipeline = getenv("APERTURE_ENCODER_APM2");
    if (mapped && pipeline && !strcmp(pipeline, "1")) {
        if (write_all(client, "APM2", 4)) serve_apm2(client, mapped);
        return;
    }
#endif
    if (!write_all(client, mapped ? "APM1" : "APV1", 4)) return;
    // A still page may not produce another frame until the next interaction.
    memset(&timeout, 0, sizeof timeout);
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, (const char *)&timeout, sizeof timeout);
    uint32_t previous[4] = {0};
    unsigned char *pixels = NULL;
    unsigned frames = 0;
    double elapsed = 0;
    for (;;) {
        uint32_t header[5];
        if (!receive(client, header, sizeof header)) break;
        unsigned width = ntohl(header[0]), height = ntohl(header[1]);
        unsigned fps = ntohl(header[2]), kbps = ntohl(header[3]);
        int force = header[4] != 0;
        if (width < 2 || width > 8192 || height < 2 || height > 8192 ||
            width * height > 16777216 || ((width | height) & 1) ||
            !fps || fps > 240 || kbps > 100000) break;
        unsigned bytes = width * height * 4;
        if (memcmp(header, previous, sizeof previous)) {
            encoder_reset();
            if (!mapped) {
                free(pixels);
                pixels = malloc(bytes);
                if (!pixels) break;
            }
            memcpy(previous, header, sizeof previous);
            force = 1;
        }
        if (!mapped && !receive(client, pixels, bytes)) break;
        double start = now();
        const unsigned char *data = NULL;
        unsigned len = 0;
        if (encode_frame(mapped ? mapped : pixels, width, height, fps, kbps, force, &data, &len) ||
            !data || !len || len > (16u << 20)) break;
        elapsed += now() - start;
        uint32_t length = htonl(len);
        if (!write_all(client, &length, 4) || !write_all(client, data, len)) break;
        if (++frames % 60 == 0)
            fprintf(stderr, "%ux%u frames=%u encode_mean_ms=%.3f\n", width, height, frames, elapsed * 1000 / frames);
    }
    encoder_reset();
    free(pixels);
    fprintf(stderr, "host stream closed: %u frames\n", frames);
}

int main(int argc, char **argv) {
    const unsigned char *mapped = NULL;
#ifdef _WIN32
    (void)argv;
    if (argc != 1) return 1;
    _setmode(_fileno(stdin), _O_BINARY);
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 1;
#else
    if (argc == 2) {
        int fd = open(argv[1], O_RDONLY | O_NOFOLLOW);
        struct stat st;
        if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size != (64 << 20)) return 1;
        mapped = mmap(NULL, st.st_size, PROT_READ, MAP_SHARED, fd, 0);
        close(fd);
        if (mapped == MAP_FAILED) return 1;
    } else if (argc != 1) return 1;
    signal(SIGPIPE, SIG_IGN);
#endif
    unsigned char key[64];
    if (fread(key, 1, sizeof key, stdin) != sizeof key) return 1;
#ifdef _WIN32
    uintptr_t watcher = _beginthreadex(NULL, 0, watch_parent, NULL, 0, NULL);
    if (!watcher) return 1;
    CloseHandle((HANDLE)watcher);
#else
    pthread_t watcher;
    if (pthread_create(&watcher, NULL, watch_parent, NULL)) return 1;
    pthread_detach(watcher);
#endif
    SOCKET listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t len = sizeof addr;
    if (listener == INVALID_SOCKET || bind(listener, (struct sockaddr *)&addr, len) ||
        listen(listener, 1) || getsockname(listener, (struct sockaddr *)&addr, &len)) return 1;
    printf("%u\n", (unsigned)ntohs(addr.sin_port));
    fflush(stdout);
    for (;;) {
        SOCKET client = accept(listener, NULL, NULL);
        if (client == INVALID_SOCKET) return 1;
        serve(client, key, mapped);
        CLOSE(client);
    }
}
