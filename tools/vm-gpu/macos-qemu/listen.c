// libslirp lets one connection wait on the ports that QEMU forwards. macOS resets the others
// that come at the same moment, as those of a browser do that opens a workbench.
#include <sys/socket.h>

static int listen_for_many(int listener, int waiting) { return listen(listener, waiting < SOMAXCONN ? SOMAXCONN : waiting); }

__attribute__((used, section("__DATA,__interpose"))) static const struct {
    const void *ours, *theirs;
} INTERPOSED = {(const void *)listen_for_many, (const void *)listen};
