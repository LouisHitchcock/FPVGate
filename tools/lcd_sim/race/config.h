// Board pins for the touchscreen plus the race tests' Config, extended with the
// per-seat settings the touchscreen edits.
#pragma once
#include "sim_config.h"
#ifdef __cplusplus
#include "race_config.h"
#include "c5_limits.inc"
class Config : public RaceConfig {
public:
    uint8_t seatEnter[8] = {120, 120, 120, 120, 120, 120, 120, 120};
    uint8_t seatExit[8] = {100, 100, 100, 100, 100, 100, 100, 100};
    void setC5Profile(uint8_t s, uint16_t f, uint8_t en, uint8_t ex) { frequencies[s] = f; seatEnter[s] = en; seatExit[s] = ex; }
    uint8_t getC5EnterRssi(uint8_t s) { return seatEnter[s]; }
    uint8_t getC5ExitRssi(uint8_t s) { return seatExit[s]; }
    static uint16_t getFrequencyForBandChannel(uint8_t band, uint8_t channel);
    uint8_t bandIndex = 4, channelIndex = 0;
    uint16_t frequency = 5658;
    uint8_t getBandIndex() { return bandIndex; }
    uint8_t getChannelIndex() { return channelIndex; }
    uint16_t getFrequency() { return frequency; }
    void setBandIndex(uint8_t v) { bandIndex = v; }
    void setChannelIndex(uint8_t v) { channelIndex = v; }
    void setFrequency(uint16_t v) { frequency = v; }
    uint8_t getEnterRssi() { return enter; }
    uint8_t getExitRssi() { return exit; }
    void setEnterRssi(uint8_t v) { enter = v; }
    void setExitRssi(uint8_t v) { exit = v; }
    const char* getPilotName() { return "Ann"; }
    const char* getPilotCallsign() { return "Ann"; }
};
#endif
