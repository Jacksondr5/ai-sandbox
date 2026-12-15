// Minimal guest init. Accept one integer over vsock and return one integer.
#include <sys/socket.h>
#include <linux/vm_sockets.h>
#include <stdint.h>
#include <unistd.h>

int main(void) {
  struct sockaddr_vm addr = { .svm_family = AF_VSOCK, .svm_port = 5050,
                              .svm_cid = VMADDR_CID_ANY };
  int server = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (server < 0 || bind(server, (struct sockaddr *)&addr, sizeof(addr)) < 0 ||
      listen(server, 16) < 0) return 1;
  for (;;) {
    int fd = accept(server, 0, 0);
    if (fd < 0) continue;
    uint32_t input;
    if (recv(fd, &input, sizeof(input), MSG_WAITALL) == sizeof(input)) {
      uint32_t sum = input;
      for (uint32_t i = 0; i < 64; ++i)
        if ((input+i) % 2 == 0) sum += input+i;
      send(fd, &sum, sizeof(sum), MSG_NOSIGNAL);
    }
    close(fd);
  }
}
