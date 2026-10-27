#pragma once
#include <array>
#include <cstdint>
struct Config {
 std::array<uint16_t,8> slots{5658,5658,5658,5658,0,0,0,0};
 uint8_t gain=40,enter=125,exit=95,raceMask=15,maxLaps=0;
 uint32_t minLap=3000;
 uint16_t getC5Frequency(uint8_t i) const {return slots.at(i);}
 uint8_t getC5Gain() const {return gain;}
 uint8_t getC5EnterRssi(uint8_t) const {return enter;}
 uint8_t getC5ExitRssi(uint8_t) const {return exit;}
 uint8_t getC5RaceMask() const {return raceMask;}
 uint8_t getMaxLaps() const {return maxLaps;}
 uint32_t getMinLapMs() const {return minLap;}
};
