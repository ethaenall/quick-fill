// Adopt the socket in Node itself, preserving the executable with Mail/Messages access.
#include <launch.h>
#include <netinet/in.h>
#include <node_api.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

NAPI_MODULE_INIT() {
    (void)exports;
    int *fds = NULL;
    size_t count = 0;
    struct sockaddr_in address;
    socklen_t size = sizeof(address);
    napi_value result;

    if (launch_activate_socket("QuickFill", &fds, &count) == 0 && count == 1 &&
        getsockname(fds[0], (struct sockaddr *)&address, &size) == 0 &&
        address.sin_family == AF_INET && ntohl(address.sin_addr.s_addr) == INADDR_LOOPBACK &&
        napi_create_int32(env, fds[0], &result) == napi_ok) {
        free(fds);
        return result;
    }
    for (size_t i = 0; i < count; i++) close(fds[i]);
    free(fds);
    napi_throw_error(env, NULL, "Expected a single Quick Fill launchd socket on 127.0.0.1");
    return NULL;
}
