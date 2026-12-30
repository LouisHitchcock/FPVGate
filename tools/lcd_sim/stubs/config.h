// Host stub for FPVGate's lib/CONFIG/config.h.
//
// The real config.h pulls in ArduinoJson etc.; the LCD UI only needs the
// board / pin macros below. Keep these values in sync with
// targets/WaveshareESP32S3LCD2.ini and lib/CONFIG/config.h.
#pragma once

#ifndef ENABLE_LCD_UI
#define ENABLE_LCD_UI 1
#endif

#ifndef WAVESHARE_ESP32S3_LCD2
#define WAVESHARE_ESP32S3_LCD2 1
#endif

#ifndef BOARD_ESP32_S3_TOUCH
#define BOARD_ESP32_S3_TOUCH 1
#endif

// Waveshare ESP32-S3-Touch-LCD-2 pin map (see lib/CONFIG/config.h)
#ifndef LCD_I2C_SDA
#define LCD_I2C_SDA 48
#endif
#ifndef LCD_I2C_SCL
#define LCD_I2C_SCL 47
#endif
#ifndef LCD_PANEL_RST
#define LCD_PANEL_RST 0
#endif
#ifndef LCD_TOUCH_RST
#define LCD_TOUCH_RST -1
#endif
#ifndef LCD_TOUCH_INT
#define LCD_TOUCH_INT 46
#endif
#ifndef LCD_BACKLIGHT
#define LCD_BACKLIGHT 1
#endif

// 0 = normal portrait orientation (matches the board default)
#ifndef QMI8658_PORTRAIT_INVERT
#define QMI8658_PORTRAIT_INVERT 0
#endif

// NOTE: HAS_I2S_AUDIO is intentionally NOT defined for this board.
