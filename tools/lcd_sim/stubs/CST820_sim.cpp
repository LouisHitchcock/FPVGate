// Host implementation of CST820 (the real CST820.cpp is NOT compiled).
//
// This translation unit includes the REAL lib/LCD_UI/CST820.h so the class
// layout matches fpv_lcd_ui.cpp exactly; only the I2C access is replaced by
// the scripted touch state in sim_bridge.h.
#include "CST820.h"

#include "sim_bridge.h"

CST820::CST820(int8_t sda_pin, int8_t scl_pin, int8_t rst_pin, int8_t int_pin)
    : _sda(sda_pin), _scl(scl_pin), _rst(rst_pin), _int(int_pin) {}

void CST820::begin(void) {}

bool CST820::getTouch(uint16_t *x, uint16_t *y, uint8_t *gesture) {
    if (x) *x = sim_touch_down ? (uint16_t)sim_touch_x : 0;
    if (y) *y = sim_touch_down ? (uint16_t)sim_touch_y : 0;
    if (gesture) {
        *gesture = sim_touch_down ? (uint8_t)SingleTap : (uint8_t)None;
    }
    return sim_touch_down;
}

// Private I2C helpers from the real header: never called by the UI, but define
// them so nothing in the class is left undefined.
uint8_t CST820::i2c_read(uint8_t addr) {
    (void)addr;
    return 0;
}

uint8_t CST820::i2c_read_continuous(uint8_t addr, uint8_t *data, uint32_t length) {
    (void)addr;
    if (data) {
        for (uint32_t i = 0; i < length; ++i) data[i] = 0;
    }
    return 0;
}

void CST820::i2c_write(uint8_t addr, uint8_t data) {
    (void)addr;
    (void)data;
}

uint8_t CST820::i2c_write_continuous(uint8_t addr, const uint8_t *data, uint32_t length) {
    (void)addr;
    (void)data;
    (void)length;
    return 0;
}
