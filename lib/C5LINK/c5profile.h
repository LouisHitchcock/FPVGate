#pragma once
#include <string.h>

// Historical XIAO pre-releases encoded the wiring only in their version.
inline const char *c5HardwareProfile(const char *version, const char *board) {
    size_t n = strlen(version);
    if (!strcmp(board, "xiaoc5") && n >= 5 && !strcmp(version + n - 5, "-d6d7"))
        return "c5mkaio";
    return board;
}
