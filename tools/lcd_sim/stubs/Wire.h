// Minimal Wire shim (only needed so the real CST820.h header compiles).
#pragma once

#include <cstddef>
#include <cstdint>

class TwoWire {
public:
    bool begin(int sda = -1, int scl = -1, uint32_t frequency = 0) {
        (void)sda; (void)scl; (void)frequency;
        return true;
    }
    void setClock(uint32_t frequency) { (void)frequency; }
    void beginTransmission(uint8_t addr) { (void)addr; }
    uint8_t endTransmission(bool stop = true) { (void)stop; return 0; }
    uint8_t requestFrom(uint8_t addr, uint8_t len) { (void)addr; (void)len; return 0; }
    size_t write(uint8_t v) { (void)v; return 1; }
    int read() { return -1; }
    int available() { return 0; }
};

extern TwoWire Wire;
