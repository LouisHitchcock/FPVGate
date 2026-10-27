#pragma once
#include <array>
#include <cstdint>
struct Config {
 std::array<uint16_t,8> slots{}; uint8_t gain=40;
 uint16_t getC5Frequency(uint8_t i)const{return slots.at(i);}
 uint8_t getC5Gain()const{return gain;}
};
