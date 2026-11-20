#include "../lib/C5LINK/c5profile.h"
#include <cassert>
int main() {
    assert(!strcmp(c5HardwareProfile("1.3.0-pre-1-d6d7", "xiaoc5"), "c5mkaio"));
    assert(!strcmp(c5HardwareProfile("1.3.0", "xiaoc5"), "xiaoc5"));
    assert(!strcmp(c5HardwareProfile("1.3.0-d6d7", "c5zero"), "c5zero"));
    assert(!strcmp(c5HardwareProfile("1.3-d6d7-test", "xiaoc5"), "xiaoc5"));
    assert(!strcmp(c5HardwareProfile("", "xiaoc5"), "xiaoc5"));
}
