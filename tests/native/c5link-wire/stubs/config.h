#pragma once
#include <array>
#include <cstdint>
struct Config {
 std::array<uint8_t,8> enter{150,150,150,150,150,150,150,150};
 std::array<uint8_t,8> exit{125,125,125,125,125,125,125,125};
 uint8_t getC5EnterRssi(uint8_t i) const { return enter.at(i); }
 uint8_t getC5ExitRssi(uint8_t i) const { return exit.at(i); }
 std::array<uint16_t,8> slots{}; uint8_t gain=40;
 uint16_t getC5Frequency(uint8_t i)const{return slots.at(i);}
 uint8_t getC5Gain()const{return gain;}
};
