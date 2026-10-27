#pragma once
#include "FS.h"
struct FakeLittleFS {File open(const char*,const char*){throw std::runtime_error("Unexpected filesystem access in wire-only test");}};
inline FakeLittleFS LittleFS;
