// Minimal Arduino_GFX shim for the FPVGate LCD simulator.
//
// Only the surface used by lib/LCD_UI/fpv_lcd_ui.{h,cpp} is provided:
// Arduino_ESP32SPI (bus), Arduino_ST7789 (panel), fillScreen(),
// draw16bitBeRGBBitmap() and setRotation(). Pixel output is ignored by the
// host sim: the framebuffer is read straight from LVGL's draw buffer.
#pragma once

#include <cstddef>
#include <cstdint>

#ifndef GFX_NOT_DEFINED
#define GFX_NOT_DEFINED -1
#endif

class Arduino_DataBus {
public:
    virtual ~Arduino_DataBus() = default;

    virtual bool begin(int32_t speed = GFX_NOT_DEFINED) {
        (void)speed;
        return true;
    }
    virtual void beginWrite() {}
    virtual void endWrite() {}
    virtual void writeCommand(uint8_t c) { (void)c; }
    virtual void write(uint8_t c) { (void)c; }

    // Non-virtual helpers used by the UI for panel sleep commands.
    void sendCommand(uint8_t c) { writeCommand(c); }
    void sendCommand16(uint16_t c) { (void)c; }
};

class Arduino_ESP32SPI : public Arduino_DataBus {
public:
    Arduino_ESP32SPI(int8_t dc = GFX_NOT_DEFINED, int8_t cs = GFX_NOT_DEFINED,
                     int8_t sck = GFX_NOT_DEFINED, int8_t mosi = GFX_NOT_DEFINED,
                     int8_t miso = GFX_NOT_DEFINED, uint8_t spi_num = 0,
                     bool is_shared_interface = true) {
        (void)dc; (void)cs; (void)sck; (void)mosi; (void)miso;
        (void)spi_num; (void)is_shared_interface;
    }
};

class Arduino_GFX {
public:
    virtual ~Arduino_GFX() = default;

    virtual bool begin(int32_t speed = GFX_NOT_DEFINED) {
        (void)speed;
        return true;
    }
    virtual void fillScreen(uint16_t color) { (void)color; }
    virtual void draw16bitBeRGBBitmap(int16_t x, int16_t y, uint16_t *bitmap,
                                      int16_t w, int16_t h) {
        (void)x; (void)y; (void)bitmap; (void)w; (void)h;
    }
    virtual void setRotation(uint8_t r) { (void)r; }
    virtual void invertDisplay(bool i) { (void)i; }
    virtual void displayOn() {}
    virtual void displayOff() {}
};

class Arduino_ST7789 : public Arduino_GFX {
public:
    Arduino_ST7789(Arduino_DataBus *bus, int8_t rst = GFX_NOT_DEFINED,
                   uint8_t r = 0, bool ips = false, int16_t w = 240,
                   int16_t h = 320) {
        (void)bus; (void)rst; (void)r; (void)ips; (void)w; (void)h;
    }

    bool begin(int32_t speed = GFX_NOT_DEFINED) override {
        (void)speed;
        return true;
    }
    void setRotation(uint8_t r) override { (void)r; }
};
