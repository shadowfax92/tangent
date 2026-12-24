/* Node's rename cannot atomically replace a nonempty directory. Ask macOS
 * to exchange both names in one operation, or fail without moving either. */
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    unsigned flags = strcmp(argv[1], "replace") == 0 ? RENAME_SWAP : RENAME_EXCL;
    if (renamex_np(argv[2], argv[3], flags) == 0) return 0;
    perror("Cannot install Tangent atomically");
    return 1;
}
