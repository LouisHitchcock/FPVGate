#ifndef CONFIG_H
#define CONFIG_H

#include <atomic>

#include <ArduinoJson.h>
#include <AsyncJson.h>
#include <stdint.h>
#include <memory>

/*
## Pinout ##
| ESP32 | RX5880 |
| :------------- |:-------------|
| 33 | RSSI |
| GND | GND |
| 19 | CH1 |
| 22 | CH2 |
| 23 | CH3 |
| 3V3 | +5V |

* **Led** goes to pin 21 and GND
* The optional **Buzzer** goes to pin 25 or 27 and GND

*/


//ESP32-S3 Super Mini
#if defined(ESP32S3_SUPERMINI)

#define PIN_LED 2              // External status LED (if present)
#define PIN_RGB_LED 1          // WS2812 RGB LED on GPIO1
#define NUM_LEDS 2
#define PIN_VBAT 0
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // RSSI on Pin 3
#define PIN_RX5808_DATA 6      // CH1 on Pin 6
#define PIN_RX5808_SELECT 7    // CH2 on Pin 7
#define PIN_RX5808_CLOCK 4     // CH3 on Pin 4
#define PIN_BUZZER 5
#define BUZZER_INVERTED false
// SD Card SPI pins
#define PIN_SD_CS 8
#define PIN_SD_SCK 2
#define PIN_SD_MOSI 10
#define PIN_SD_MISO 9

//LilyGO T-Energy S3
#elif defined(LILYGO_TENERGY_S3)

#define PIN_LED 2              // SAME AS DEVKITC: External LED on GPIO 2
#define PIN_RGB_LED 48         // SAME AS DEVKITC: WS2812 RGB LED
#define NUM_LEDS 2
#define PIN_VBAT 3             // DIFFERENT:
#define VBAT_SCALE 2           // 2:1 voltage divider (100K/100K)
#define VBAT_ADD 2             // Calibration offset
#define PIN_RX5808_RSSI 4      // SAME AS DEVKITC: RSSI on GPIO 4
#define PIN_RX5808_DATA 10     // SAME AS DEVKITC: CH1 on Pin 10
#define PIN_RX5808_SELECT 11   // SAME AS DEVKITC: CH2 on Pin 11
#define PIN_RX5808_CLOCK 12    // SAME AS DEVKITC: CH3 on Pin 12
#define PIN_BUZZER 5           // SAME AS DEVKITC: Buzzer on Pin 5
#define BUZZER_INVERTED false
// SD Card SPI pins (SAME AS DEVKITC)
#define PIN_SD_CS 39           // SAME AS DEVKITC
#define PIN_SD_SCK 36          // SAME AS DEVKITC
#define PIN_SD_MOSI 35         // SAME AS DEVKITC
#define PIN_SD_MISO 37         // SAME AS DEVKITC

// Waveshare ESP32-S3-LCD-2 (16MB Flash, 8MB PSRAM, built-in TF card)
#elif defined(WAVESHARE_ESP32S3_LCD2)

#define PIN_LED -1             // External status LED on header (avoid USB GPIO20)
// NOTE: Do not use GPIO19/20 for RGB on S3; those are native USB D-/D+.
#define PIN_RGB_LED -1         // Optional external WS2812 DIN on header (safe for USB)
#define NUM_LEDS 0
#define PIN_VBAT 5             // Battery voltage sense
#define VBAT_SCALE 3.3f        // Waveshare demo uses ~3x factor; calibrated closer for 1S full-scale
#define VBAT_ADD 0             // Calibration offset
#define PIN_RX5808_RSSI 8       // RSSI on GPIO8 (ADC1, breakout)
// PNP high-side (E=3V3, C=RX VCC, B=GPIO): LOW = on / RX powered; driven LOW at boot.
#define PIN_RX5808_POWER_CTRL 21
#define PIN_RX5808_DATA 2     // CH1 on GPIO2 (Data)
#define PIN_RX5808_SELECT 4   // CH2 on GPIO4 (LE)
#define PIN_RX5808_CLOCK 6    // CH3 on GPIO6 (Clk)
#define PIN_BUZZER 15           // Buzzer on GPIO15 (on header)
#define BUZZER_INVERTED false
// 1 = passive piezo (PWM tone on PIN_BUZZER). 0 = active buzzer (steady GPIO while beeping).
#ifndef BUZZER_PASSIVE
#define BUZZER_PASSIVE 1
#endif

// MLT-8530 passive: resonant ~2.7 kHz (loudest / spec SPL usually at square wave ~2700 Hz). Override if you use another part.
#ifndef BUZZER_PWM_FREQ_HZ
#define BUZZER_PWM_FREQ_HZ 2700
#endif
#define PIN_POWER_SWITCH 16     // Board: 4.7k to 3.3V on schematic; switch other pole to GND. Hold ~2s = off / wake
// SD Card SPI pins (built-in TF card slot, shared SPI bus with LCD)
#define PIN_SD_CS 41
#define PIN_SD_SCK 39
#define PIN_SD_MOSI 38
#define PIN_SD_MISO 40
// Touch I2C pins (CST816D / CST820 family)
#define LCD_I2C_SDA 48
#define LCD_I2C_SCL 47
// GPIO0: shared LCD + touch reset (schematic). ST7789 tftInit pulses this; keep -1 for CST820 to avoid double-reset after LVGL.
#define LCD_PANEL_RST 0
#define LCD_TOUCH_RST -1
#define LCD_TOUCH_INT 46   // TP_INT (touch IRQ, open-drain); MCU must use INPUT_PULLUP, not drive as output
// QMI8658 IMU (same I2C bus as touch: SDA 48 / SCL 47)
#define PIN_QMI8658_INT1 3   // IMU INT1 (input); optional for future motion wake
// If portrait auto-rotate (0°/180°) feels inverted vs physical, set to 1
#ifndef QMI8658_PORTRAIT_INVERT
#define QMI8658_PORTRAIT_INVERT 0
#endif
// LCD backlight (for power management)
#define LCD_BACKLIGHT 1

// FPVGate AIO (based on XIAO ESP32S3)
#elif defined(FPVGATE_AIO)
#define PIN_LED 21             // XIAO onboard user LED
#define PIN_RGB_LED 44         // D7 - NeoPixel signal
#define NUM_LEDS 3
#define PIN_RGB_LED 44         // D7 - NeoPixel signal
#define PIN_VBAT 1             // D0 - BATSENSE
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // D2
#define PIN_RX5808_DATA 5      // D4
#define PIN_RX5808_SELECT 6    // D5 (LE)
#define PIN_RX5808_CLOCK 4     // D3
#define PIN_BUZZER 43          // D6
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 4       // D3: S3 TX -> C5 RX
#define C5_UART_RX_PIN 5       // D4: S3 RX <- C5 TX
// SD Card SPI pins
#define PIN_SD_CS 2            // D1
#define PIN_SD_SCK 7           // D8
#define PIN_SD_MOSI 8          // D9 (GPIO8)
#define PIN_SD_MISO 9          // D10 (GPIO9)

// FPVGate C5MK AIO (XIAO ESP32S3 + XIAO ESP32C5). The C5 takes the RX5808's
// place: S3 D3 -> C5 D4 (C5 RX), S3 D4 -> C5 D5 (C5 TX), so there is no RX5808
// and the receiver is fixed to the C5 (FIXED_RECEIVER_RADIO).
#elif defined(FPVGATE_C5MK_AIO)
#define PIN_LED 21             // XIAO onboard user LED
#define PIN_RGB_LED 44         // D7 - NeoPixel signal
#define NUM_LEDS 3
#define PIN_VBAT 1             // D0 - BATSENSE
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // D2 (no RX5808 fitted)
#define PIN_RX5808_DATA 5      // D4 (C5 link, unused for the RX5808)
#define PIN_RX5808_SELECT 6    // D5 (no RX5808 fitted)
#define PIN_RX5808_CLOCK 4     // D3 (C5 link, unused for the RX5808)
#define PIN_BUZZER 43          // D6
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 4       // D3: S3 TX -> C5 D6 (GPIO11, RX)
#define C5_UART_RX_PIN 5       // D4: S3 RX <- C5 D7 (GPIO12, TX)
#define FIXED_RECEIVER_RADIO 2 // ESP32-C5 only
// SD Card SPI pins
#define PIN_SD_CS 2            // D1
#define PIN_SD_SCK 7           // D8
#define PIN_SD_MOSI 8          // D9 (GPIO8)
#define PIN_SD_MISO 9          // D10 (GPIO9)

// FPVGate Solo (based on XIAO ESP32S3)
#elif defined(FPVGATE_SOLO)

#define PIN_LED 21             // XIAO onboard user LED
#define PIN_RGB_LED 44         // D7 - WS2812/NeoPixel signal
#define NUM_LEDS 5
#define PIN_VBAT 1             // D0 - battery sense
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // D2
#define PIN_RX5808_DATA 5      // D4
#define PIN_RX5808_SELECT 6    // D5 (LE)
#define PIN_RX5808_CLOCK 4     // D3
#define PIN_BUZZER 43          // D6
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 4       // D3: S3 TX -> C5 RX
#define C5_UART_RX_PIN 5       // D4: S3 RX <- C5 TX
// SD Card SPI pins
#define PIN_SD_CS 2            // D1
#define PIN_SD_SCK 7           // D8
#define PIN_SD_MOSI 8          // D9 (GPIO8)
#define PIN_SD_MISO 9          // D10 (GPIO9)

// XIAO ESP32S3 Plus
#elif defined(XIAO_ESP32S3_PLUS)

#define PIN_LED 21             // Onboard user LED
#define PIN_RGB_LED 44         // NeoPixel chain on D7 (GPIO44)
#define NUM_LEDS 2
#define PIN_VBAT 1             // D0 (GPIO1) - BATSENSE
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // D2 (GPIO3)
#define PIN_RX5808_DATA 5      // D4 (GPIO5)
#define PIN_RX5808_SELECT 6    // D5 (GPIO6) - LE
#define PIN_RX5808_CLOCK 4     // D3 (GPIO4)
#define PIN_BUZZER 43          // D6 (GPIO43)
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 4       // D3: S3 TX -> C5 RX
#define C5_UART_RX_PIN 5       // D4: S3 RX <- C5 TX
// SD Card SPI pins
#define PIN_SD_CS 2            // D1 (GPIO2)
#define PIN_SD_SCK 7           // D8 (GPIO7)
#define PIN_SD_MOSI 8          // D9 (GPIO8)
#define PIN_SD_MISO 9          // D10 (GPIO9)

// Seeed Studio XIAO ESP32S3
#elif defined(SEEED_XIAO_ESP32S3)

#define PIN_LED 21             // Onboard user LED
#define PIN_RGB_LED 44         // NeoPixel signal on D7 (GPIO44)
#define NUM_LEDS 2
#define PIN_VBAT 1             // D0 (GPIO1) - needs external divider, none on the XIAO
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 3      // D2
#define PIN_RX5808_DATA 5      // D4
#define PIN_RX5808_SELECT 6    // D5
#define PIN_RX5808_CLOCK 4     // D3
#define PIN_BUZZER 43          // D6 (GPIO43)
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 4       // D3: S3 TX -> C5 RX
#define C5_UART_RX_PIN 5       // D4: S3 RX <- C5 TX
// SD Card SPI pins (XIAO S3 per user wiring)
#define PIN_SD_CS 2            // D1 (CS)
#define PIN_SD_SCK 7           // D8 (SCK)
#define PIN_SD_MOSI 8          // D9 (MOSI)
#define PIN_SD_MISO 9          // D10 (MISO)

//ESP32-S3 DevKitC
#elif defined(ESP32S3)

#define PIN_LED 2
#define PIN_RGB_LED 5          // WS2812 RGB LED on GPIO5
#define NUM_LEDS 2
#define PIN_VBAT 1             // Battery voltage test pin
#define VBAT_SCALE 2           // 2:1 voltage divider (adjust based on your divider)
#define VBAT_ADD 2             // Calibration offset: +0.2V correction
#define PIN_RX5808_RSSI 4      // RSSI on Pin 4 (GPIO3 is a strapping pin - causes boot issues!)
#define PIN_RX5808_DATA 10     // CH1 on Pin 10
#define PIN_RX5808_SELECT 11   // CH2 on Pin 11
#define PIN_RX5808_CLOCK 12    // CH3 on Pin 12
#define PIN_BUZZER 6           // Buzzer on GPIO6 (GPIO5 used for RGB LED)
#define BUZZER_INVERTED false
// SD Card SPI pins (tested and working configuration)
#define PIN_SD_CS 39
#define PIN_SD_SCK 36
#define PIN_SD_MOSI 35
#define PIN_SD_MISO 37
// I2S audio output (MAX98357A DAC) — disabled. The feature was never finished,
// and this is the only board it was ever built for. The DevKitC-1 N8 has no
// PSRAM, so the RAM and flash it cost were being spent on nothing. Defining
// PIN_I2S_BCLK is what switches HAS_I2S_AUDIO on further down, so restoring
// audio means restoring these three lines and the ESP8266Audio dependency in
// targets/ESP32S3.ini.
// #define PIN_I2S_BCLK 16
// #define PIN_I2S_LRC  17
// #define PIN_I2S_DOUT 18

// Waveshare ESP32-S3-ETH (targets/WaveshareS3ETH.ini). The board uses GPIO9-14
// (W5500), GPIO4-7 (microSD), GPIO33-37 (octal PSRAM) and GPIO19/20 (USB);
// GPIO0/3/45/46 are strapping pins. Everything below is on the left header.
#elif defined(WAVESHARE_S3_ETH)

#define PIN_LED -1             // No plain user LED
#define PIN_RGB_LED 21         // Onboard WS2812 (also header pin 35)
#define NUM_LEDS 1
#define PIN_VBAT 2             // Header pin 26 (ADC1_CH1); needs an external divider
#define VBAT_SCALE 2
#define VBAT_ADD 2
#define PIN_RX5808_RSSI 1      // Header pin 25 (ADC1_CH0)
#define PIN_RX5808_DATA 15     // Header pin 29 (CH1)
#define PIN_RX5808_SELECT 16   // Header pin 32 (CH2, LE)
#define PIN_RX5808_CLOCK 17    // Header pin 34 (CH3)
#define PIN_BUZZER 18          // Header pin 31
#define BUZZER_INVERTED false
#define C5_UART_TX_PIN 43      // Header pin 21: S3 TX -> C5 RX (UART0; console is on USB)
#define C5_UART_RX_PIN 44      // Header pin 22: S3 RX <- C5 TX
// Onboard microSD (SPI)
#define PIN_SD_CS 4
#define PIN_SD_SCK 7
#define PIN_SD_MOSI 6
#define PIN_SD_MISO 5
// Onboard W5500 Ethernet (lib/ETHNET), on its own SPI controller (SPI2/FSPI;
// the SD card uses HSPI).
#define PIN_ETH_MOSI 11
#define PIN_ETH_MISO 12
#define PIN_ETH_SCLK 13
#define PIN_ETH_CS 14
#define PIN_ETH_INT 10
#define PIN_ETH_RST 9

#endif

// Frequencies the ESP32-C5 RF node accepts (docs/C5_RF_NODE_AGENT_SPEC.md);
// it answers ERR_FREQ outside this range.
#define C5_MIN_MHZ 5180
#define C5_MAX_MHZ 5917

// Optional ESP32-C5 RF-node UART. Override in a board target when the carrier
// routes the co-processor to different pins.
#ifndef C5_UART_RX_PIN
#define C5_UART_RX_PIN 44
#endif
#ifndef C5_UART_TX_PIN
#define C5_UART_TX_PIN 43
#endif

// ====================================================================
// Board identity
// ====================================================================
// A stable, machine-readable name for the board this firmware was built for,
// reported over HTTP so an updater can pick the right binary. Flashing the
// wrong board's image bricks the device, so nothing that chooses an image
// should have to guess from the chip model.
//
// These deliberately match the PlatformIO environment names in targets/, which
// are also the directory names used for release artefacts. Keep the three in
// step: env name, release directory, and this identifier.

#if defined(FPVGATE_AIO)
    #define FPVGATE_BOARD_ID "FPVGateAIO"
#elif defined(FPVGATE_C5MK_AIO)
    #define FPVGATE_BOARD_ID "FPVGateC5MKAIO"
#elif defined(FPVGATE_SOLO)
    #define FPVGATE_BOARD_ID "FPVGateSolo"
#elif defined(ESP32S3_SUPERMINI)
    #define FPVGATE_BOARD_ID "ESP32S3SuperMini"
#elif defined(LILYGO_TENERGY_S3)
    #define FPVGATE_BOARD_ID "LilyGOTEnergyS3"
#elif defined(WAVESHARE_ESP32S3_LCD2)
    #define FPVGATE_BOARD_ID "WaveshareESP32S3LCD2"
#elif defined(XIAO_ESP32S3_PLUS)
    #define FPVGATE_BOARD_ID "XIAOS3Plus"
#elif defined(SEEED_XIAO_ESP32S3)
    #define FPVGATE_BOARD_ID "SeeedXIAOESP32S3"
#elif defined(ESP32S3)
    #define FPVGATE_BOARD_ID "ESP32S3"
#elif defined(WAVESHARE_S3_ETH)
    #define FPVGATE_BOARD_ID "WaveshareS3ETH"
#else
    // An unrecognised board must not silently claim to be something else. An
    // updater seeing this should refuse to offer an image rather than guess.
    #define FPVGATE_BOARD_ID "unknown"
#endif

// ====================================================================
// Centralized Platform Feature Defines
// Add new board defines here to automatically enable features across the codebase
// ====================================================================

// ESP32-S3 family boards (SD card support, SPI, USB CDC)
#if defined(ESP32S3) || defined(ESP32S3_SUPERMINI) || defined(LILYGO_TENERGY_S3) || defined(SEEED_XIAO_ESP32S3) || defined(WAVESHARE_ESP32S3_LCD2) || defined(FPVGATE_AIO) || defined(FPVGATE_C5MK_AIO) || defined(FPVGATE_SOLO) || defined(XIAO_ESP32S3_PLUS) || defined(WAVESHARE_S3_ETH)
    #define HAS_SD_CARD_SUPPORT 1
    #define HAS_SPI_CLASS 1
#endif

// Boards with RGB LED support (capability-based: boards with no physical NeoPixel use PIN_RGB_LED=-1 / NUM_LEDS=0)
#ifndef MAX_RGB_LEDS
#define MAX_RGB_LEDS 64
#endif
#if defined(PIN_RGB_LED) && defined(NUM_LEDS) && (PIN_RGB_LED >= 0) && (NUM_LEDS > 0)
    #define HAS_RGB_LED 1
#endif

// Boards with built-in battery monitoring
#if defined(LILYGO_TENERGY_S3) || defined(WAVESHARE_ESP32S3_LCD2) || defined(SEEED_XIAO_ESP32S3) || defined(FPVGATE_SOLO) || defined(XIAO_ESP32S3_PLUS) || defined(ENABLE_BATTERY_TEST)
    #define HAS_BATTERY_MONITOR 1
#endif

// Boards with I2S audio output (MAX98357A speaker DAC)
#if defined(ESP32S3) && defined(PIN_I2S_BCLK)
    #define HAS_I2S_AUDIO 1
#endif

#define EEPROM_RESERVED_SIZE 1280

// Per-controller race events (laptimer_config_t::webhookEvents, v26)
#define WEBHOOK_EV_START  0x01  // /RaceStart
#define WEBHOOK_EV_STOP   0x02  // /RaceStop
#define WEBHOOK_EV_LAP    0x04  // /Lap
#define WEBHOOK_EV_LEADER 0x08  // /RaceColor (race leader colour)
#define WEBHOOK_EV_ALL    0x0F
#define WEBHOOK_NAME_LEN  12  // 11 characters; the EEPROM block has little room left
#define CONFIG_MAGIC_MASK (0b11U << 30)
#define CONFIG_MAGIC (0b01U << 30)
#define CONFIG_VERSION 26U

// Race sync mode constants
#define RACE_SYNC_DISABLED 0
#define RACE_SYNC_MASTER 1
#define RACE_SYNC_SLAVE 2

#define EEPROM_CHECK_TIME_MS 1000

// Battery type constants
#define BATTERY_TYPE_LIPO 0
#define BATTERY_TYPE_LIPOHV 1
#define BATTERY_TYPE_LIION 2

typedef struct {
    uint32_t version;
    uint16_t frequency;
    uint8_t bandIndex;         // Band index (0-21) - added for accurate band/channel restoration
    uint8_t channelIndex;      // Channel index (0-7) - added for accurate band/channel restoration
    uint8_t minLap;
    uint8_t alarm;             // Legacy alarm threshold (kept for migration)
    uint8_t announcerType;
    uint8_t announcerRate;
    uint8_t enterRssi;
    uint8_t exitRssi;
    uint8_t maxLaps;
    uint8_t ledMode;           // 0=off, 1=solid, 2=pulse, 3=rainbow (legacy, kept for migration)
    uint8_t ledBrightness;     // 0-255
    uint32_t ledColor;         // RGB as 0xRRGGBB (solid color)
    uint8_t ledPreset;         // 0-9 (new preset system)
    uint8_t ledSpeed;          // 1-20 (animation speed)
    uint32_t ledFadeColor;     // RGB for COLOR_FADE preset
    uint32_t ledStrobeColor;   // RGB for STROBE preset
    uint8_t ledManualOverride; // Manual override flag (0=off, 1=on)
    uint8_t operationMode;     // 0=WiFi, 1=RotorHazard (software switch)
    uint8_t tracksEnabled;     // Track feature enabled (0=disabled, 1=enabled)
    uint32_t selectedTrackId;  // Currently selected track (0=none)
    uint8_t webhooksEnabled;   // Webhooks enabled (0=disabled, 1=enabled)
    char webhookIPs[10][16];   // Up to 10 webhook IPs (xxx.xxx.xxx.xxx format)
    uint8_t webhookCount;      // Number of configured webhooks
    uint8_t gateLEDsEnabled;   // Gate LEDs feature enabled (0=disabled, 1=enabled)
    uint8_t webhookRaceStart;  // Send /RaceStart webhook (0=disabled, 1=enabled)
    uint8_t webhookRaceStop;   // Send /RaceStop webhook (0=disabled, 1=enabled)
    uint8_t webhookLap;        // Send /Lap webhook (0=disabled, 1=enabled)
    char pilotName[21];
    char pilotCallsign[21];    // Pilot callsign (for announcements)
    char pilotPhonetic[21];    // Phonetic pronunciation
    uint32_t pilotColor;       // Pilot color (0xRRGGBB)
    char theme[21];            // UI theme name
    char selectedVoice[21];    // Voice selection (default, rachel, de/es/fr, etc)
    char lapFormat[11];        // Lap announcement format (full, laptime, timeonly)
    char ssid[33];
    char password[33];
    uint8_t batteryType;       // Battery type: 0=LiPo, 1=LiPoHV, 2=Li-Ion
    uint8_t batteryCells;      // Number of cells (1-6 for LiPo/LiPoHV, 1 for Li-Ion)
    float lowBatteryAlarmPerCell;  // Alarm voltage per cell (3.0v-4.2v)
    uint8_t batteryAlarmEnabled;   // Battery alarm enabled (0=disabled, 1=enabled)
    float batteryVoltageDivider;   // Voltage divider ratio (e.g., 2.0 for 2:1, 5.5 for 11:2)
    uint8_t timerNumber;           // LEGACY: Timer number (no longer used for hostname, kept for config compatibility)
    uint8_t raceSyncMode;          // Race sync mode: 0=personal, 1=master, 2=slave, 3=C5 multi
    char syncedTimers[5][32];      // Up to 5 synced timer hostnames (for master mode)
    uint8_t syncedTimerCount;      // Number of configured synced timers
    uint8_t beepVolume;            // Buzzer volume 0-100 (percentage)
    char masterHostname[32];       // Master hostname for slave mode (e.g., "fpvgate.local" or "192.168.1.100")
    uint8_t autoThresholdEnabled;   // Auto threshold mode: 0=manual (static enter/exit), 1=rolling baseline
    uint8_t autoThresholdOffset;    // RSSI units above rolling baseline to trigger entry (5-80, default 15)
    uint8_t receiverRadio;          // Receiver module: 0=RX5808, 1=Novacore
    // Novacore filter configuration (only used when receiverRadio=1)
    uint8_t novaFilterKalman;       // Kalman filter: 0=off, 1=on
    uint8_t novaFilterMedian;       // Median-of-3 filter: 0=off, 1=on
    uint8_t novaFilterMA;           // Moving average filter: 0=off, 1=on
    uint8_t novaFilterEMA;          // EMA low-pass filter: 0=off, 1=on
    uint8_t novaFilterStepLimiter;  // Step limiter: 0=off, 1=on
    uint16_t novaKalmanQ;           // Kalman Q * 100 (100-1500, higher = more smoothing)
    uint8_t novaEmaAlpha;           // EMA alpha * 100 (5-80, lower = more smoothing)
    uint8_t novaStepMax;            // Step limiter max per sample (5-50)
    uint8_t speakerEnabled;         // I2S speaker output enabled (0=disabled, 1=enabled)
    // Version 1 RotorHazard mode (removed in 1.9; the plugin now connects to
    // the gate). Unused, kept so the EEPROM layout doesn't change.
    uint8_t rhEnabled;
    char rhHostIP[32];
    uint8_t rhNodeIndex;
    // Pre-race countdown style: 0="Less than 5" (classic TTS + random 1-5s delay),
    // 1="10 Second Countdown" (visible 10s countdown overlay matching LCD).
    uint8_t raceCountdownMode;
    // Maximum heat time in 30-second blocks. 0 = unlimited, 1..60 = auto-stop
    // the race after (value * 30) seconds (1 = 30s, 2 = 1 min, ... 60 = 30 min).
    // Enforced client-side; mirrors the maxLaps pattern.
    uint8_t maxHeatTime30s;
    // Reserved slack where the ELRS Backpack fields used to live (kept to
    // preserve EEPROM layout for already-deployed devices). Active ELRS
    // development lives on the feature/ELRSBackpack branch; when it is
    // merged back these bytes will be re-reintroduced as typed fields.
    // ESP32-C5 single-radio multi-pilot profiles.  These fields deliberately
    // occupy the old reserved tail so the EEPROM footprint stays unchanged.
    uint8_t c5PilotCount;
    uint16_t c5Frequencies[8];
    uint8_t c5EnterRssi[8];
    uint8_t c5ExitRssi[8];
    uint8_t c5Gain;
    uint8_t _reservedELRS[2];
    // v24: who flies each ESP32-C5 slot (EEPROM grown from 832 to 1280
    // bytes; the Arduino EEPROM library keeps the old contents when it grows).
    char c5PilotName[8][21];
    char c5PilotPhonetic[8][21];   // for announcements; empty = use the name
    uint32_t c5PilotColor[8];      // 0xRRGGBB
    uint8_t c5RaceMask;            // bit i: slot i's laps count in races
    uint8_t eventMode;             // 1 = race director Event tab shown (was reserved, zero)
    uint8_t singlePilotExcluded;   // zero in older configs: single slot races
    uint8_t _reservedC5[1];
    // v25: wired Ethernet static IP / fallback, custom gate name, lap prefix, practice mode
    uint8_t ethStaticEnabled;      // 0=DHCP with fallback, 1=Static IP immediately
    uint8_t ethIp[4];              // Static / fallback IP (default 192.168.8.1)
    uint8_t ethSubnet[4];          // Subnet mask (default 255.255.255.0)
    uint8_t ethGateway[4];         // Gateway (default 0.0.0.0)
    uint8_t ethDns[4];             // DNS (default 0.0.0.0)
    uint8_t ethDhcpTimeoutSec;     // Seconds before DHCP fallback (default 45, range 5..120)
    char gateName[24];             // Custom gate display name (empty = default)
    uint8_t lapPrefix;             // 0=none, 1=pilot, 2=channel, 3=number
    uint8_t practiceMode;          // 0=race, 1=practice (unlimited laps/time, no countdown)
    uint8_t ledCount;              // Configurable WS2812 LED count (0 = board default NUM_LEDS, 1..MAX_RGB_LEDS)
    uint8_t webhookEvents[10];     // v26: WEBHOOK_EV_* bits for each controller in webhookIPs
    char webhookNames[10][WEBHOOK_NAME_LEN]; // v26: controller label, empty = show the IP
    // Added after v26 without a version bump, like ledCount, so a downgrade
    // keeps its settings. 0x80 | seconds; erased (0xFF) or zero bytes read as
    // the default. See Config::getFinishGraceS.
    uint8_t finishGrace;
} laptimer_config_t;

static_assert(sizeof(laptimer_config_t) <= EEPROM_RESERVED_SIZE, "laptimer_config_t exceeds EEPROM_RESERVED_SIZE");

class Storage;  // Forward declaration
class BatteryMonitor;  // Forward declaration

class Config {
   public:
    void init();
    void load();
    bool write();
    void setWriteHooks(bool (*before)(), void (*after)()) { beforeWrite_ = before; afterWrite_ = after; }
    void toJson(AsyncResponseStream& destination, BatteryMonitor* batteryMonitor = nullptr);
    bool tryToJsonSnapshot(std::shared_ptr<char>& output, size_t& length, BatteryMonitor* batteryMonitor = nullptr);
    void toJsonString(AsyncResponseStream& destination);
    void fromJson(JsonObject source);
    void handleEeprom(uint32_t currentTimeMs);
    
    // SD card backup/restore
    void setStorage(Storage* stor) { storage = stor; }
    // Takes the settings from the SD card's backup, but only when this boot
    // had to fall back to defaults and nobody has changed anything since.
    bool loadFromSD();
    // Writes the backup if the card's copy differs from the current settings.
    void backupToSD();

    // getters and setters
    uint16_t getFrequency();
    uint32_t getMinLapMs();
    uint8_t getAlarmThreshold();
    uint8_t getEnterRssi();
    uint8_t getExitRssi();
    uint8_t getAnnouncerType();
    uint8_t getAutoThresholdEnabled();
    uint8_t getAutoThresholdOffset();
    uint8_t getMaxLaps();
    bool setRaceLimits(uint8_t laps, uint16_t minLapTenths, uint8_t heatBlocks);
    uint8_t getLedMode();
    uint8_t getLedBrightness();
    uint32_t getLedColor();
    uint8_t getLedPreset();
    uint8_t getLedSpeed();
    uint32_t getLedFadeColor();
    uint32_t getLedStrobeColor();
    uint8_t getLedManualOverride();
    uint8_t getLedCount();
    uint8_t getTracksEnabled();
    uint32_t getSelectedTrackId();
    uint8_t getWebhooksEnabled();
    uint8_t getWebhookCount();
    const char* getWebhookIP(uint8_t index);
    uint8_t getGateLEDsEnabled();
    uint8_t getWebhookRaceStart();
    uint8_t getWebhookRaceStop();
    uint8_t getWebhookLap();
    uint8_t getWebhookEvents(uint8_t index);
    const char* getWebhookName(uint8_t index);
    // Reuse zeroed v26 padding without moving any EEPROM fields.
    void setWifiPolicy(uint16_t value);
    uint16_t wifiPolicy() const {
        return (conf._reservedELRS[1] & 0xf0) == 0xa0 ?
            ((conf._reservedELRS[1] & 15) << 8) | conf._reservedELRS[0] : 0;
    }
    // Reuses the zeroed _reservedC5 byte; see GateWifi::decodeRegion.
    void setWifiRegion(unsigned region);
    unsigned wifiRegion() const;
    char* getSsid();
    char* getPassword();
    uint8_t getOperationMode();
    char* getPilotName();
    char* getPilotCallsign();
    char* getPilotPhonetic();
    uint32_t getPilotColor();
    char* getTheme();
    char* getSelectedVoice();
    char* getLapFormat();
    uint8_t getBatteryType();
    uint8_t getBatteryCells();
    float getLowBatteryAlarmPerCell();
    uint8_t getBatteryAlarmEnabled();
    float getBatteryVoltageDivider();
    
    // Band/channel access
    uint8_t getBandIndex();
    uint8_t getChannelIndex();
    void setBandIndex(uint8_t idx);
    void setChannelIndex(uint8_t idx);
    static uint16_t getFrequencyForBandChannel(uint8_t bandIdx, uint8_t channelIdx);
    
    // Setters for RotorHazard node mode
    void setFrequency(uint16_t freq);
    void setEnterRssi(uint8_t rssi);
    void setExitRssi(uint8_t rssi);
    void setOperationMode(uint8_t mode);
    
    // LED setters
    void setLedPreset(uint8_t preset);
    void setLedBrightness(uint8_t brightness);
    void setLedSpeed(uint8_t speed);
    void setLedColor(uint32_t color);
    void setLedFadeColor(uint32_t color);
    void setLedStrobeColor(uint32_t color);
    void setLedManualOverride(uint8_t override);
    void setLedCount(uint8_t count);
    void setTracksEnabled(uint8_t enabled);
    void setSelectedTrackId(uint32_t trackId);
    void setWebhooksEnabled(uint8_t enabled);
    bool addWebhookIP(const char* ip, const char* name = nullptr, uint8_t events = WEBHOOK_EV_ALL);
    bool setWebhookMeta(const char* ip, const char* name, int16_t events);  // events < 0 = unchanged
    bool removeWebhookIP(const char* ip);
    void clearWebhookIPs();
    void setGateLEDsEnabled(uint8_t enabled);
    void setWebhookRaceStart(uint8_t enabled);
    void setWebhookRaceStop(uint8_t enabled);
    void setWebhookLap(uint8_t enabled);
    void setBatteryType(uint8_t type);
    void setBatteryCells(uint8_t cells);
    void setLowBatteryAlarmPerCell(float voltage);
    void setBatteryAlarmEnabled(uint8_t enabled);
    void setBatteryVoltageDivider(float ratio);
    
    // Race sync getters and setters
    uint8_t getTimerNumber();
    void setTimerNumber(uint8_t number);
    uint8_t getRaceSyncMode();
    void setRaceSyncMode(uint8_t mode);
    uint8_t getSyncedTimerCount();
    const char* getSyncedTimer(uint8_t index);
    uint32_t getVersion() { return conf.version; }
    bool addSyncedTimer(const char* hostname);
    bool removeSyncedTimer(const char* hostname);
    void clearSyncedTimers();
    
    // Beep volume
    uint8_t getBeepVolume();
    void setBeepVolume(uint8_t volume);
    
    // Master hostname for slave mode
    char* getMasterHostname();
    void setMasterHostname(const char* hostname);
    
    // Auto threshold (rolling baseline)
    void setAutoThresholdEnabled(uint8_t enabled);
    void setAutoThresholdOffset(uint8_t offset);
    
    // Receiver radio
    uint8_t getReceiverRadio();
    void setReceiverRadio(uint8_t radio);
    
    // Speaker output
    uint8_t getSpeakerEnabled();
    void setSpeakerEnabled(uint8_t enabled);

    // Pre-race countdown mode (0=Less than 5, 1=10 Second Countdown)
    uint8_t getRaceCountdownMode();
    void setRaceCountdownMode(uint8_t mode);

    // Maximum heat time in 30-second blocks (0 = unlimited)
    uint8_t getMaxHeatTime30s();
    // Seconds after the heat time in which each pilot may finish their lap.
    static constexpr uint8_t FINISH_GRACE_DEFAULT_S = 30, FINISH_GRACE_MAX_S = 120;
    uint8_t getFinishGraceS() const;
    void setFinishGraceS(uint8_t seconds);
    void setMaxHeatTime30s(uint8_t blocks);

    // ESP32-C5 multi-pilot receiver profiles
    struct TimingSlot {
        uint16_t frequency;
        uint8_t enter, exit;
        char name[21], phonetic[21];
        uint32_t color;
        bool racing;
    };
    TimingSlot timingSlot(uint8_t slot);
    struct TimingProfile {
        uint16_t frequency;
        uint8_t enter, exit;
    };
    void readC5TimingProfiles(TimingProfile (&out)[8]);
    void applyTimingBatch(const TimingSlot (&slots)[8], uint8_t mask, int gain, bool persist);
    uint8_t getC5PilotCount();
    uint16_t getC5Frequency(uint8_t pilot);
    uint8_t getC5EnterRssi(uint8_t pilot);
    uint8_t getC5ExitRssi(uint8_t pilot);
    uint8_t getC5Gain();
    void setC5PilotCount(uint8_t count);
    void setC5Profile(uint8_t pilot, uint16_t frequency, uint8_t enterRssi, uint8_t exitRssi);
    const char* getC5PilotName(uint8_t pilot);
    const char* getC5PilotPhonetic(uint8_t pilot);
    uint32_t getC5PilotColor(uint8_t pilot);
    uint8_t getC5RaceMask();
    uint8_t getEventMode();
    uint8_t getEthStaticEnabled();
    void getEthIp(uint8_t out[4]);
    void getEthSubnet(uint8_t out[4]);
    void getEthGateway(uint8_t out[4]);
    void getEthDns(uint8_t out[4]);
    uint8_t getEthDhcpTimeoutSec();
    const char* getGateName();
    uint8_t getLapPrefix();
    uint8_t getPracticeMode();
    void setPracticeMode(uint8_t enabled);
    void setC5PilotIdentity(uint8_t pilot, const char* name, const char* phonetic, uint32_t color, bool races);
    void setC5Gain(uint8_t gain);
    
    // Novacore filter config
    uint8_t getNovaFilterKalman();
    uint8_t getNovaFilterMedian();
    uint8_t getNovaFilterMA();
    uint8_t getNovaFilterEMA();
    uint8_t getNovaFilterStepLimiter();
    uint16_t getNovaKalmanQ();
    uint8_t getNovaEmaAlpha();
    uint8_t getNovaStepMax();

   private:
    void writeConfigDocument(JsonDocument& config, BatteryMonitor* batteryMonitor);
    portMUX_TYPE timingMux_ = portMUX_INITIALIZER_UNLOCKED;
    void applyTimingSlot(uint8_t slot, const TimingSlot& settings, bool persist);
    TimingSlot timingOverlay_[9] = {};
    bool timingActive_[9] = {};
    int16_t timingGain_ = -1;
    laptimer_config_t conf;
    std::atomic<bool> modified{false};
    volatile uint32_t checkTimeMs = 0;
    Storage* storage = nullptr;
    bool (*beforeWrite_)() = nullptr;
    void (*afterWrite_)() = nullptr;
    void setDefaults();
    bool saveToSD(const laptimer_config_t& snapshot);
    void sanitize();   // puts out-of-range settings back to something usable
    bool restoreWanted_ = false;
    // v24 C5 pilot fields: empty names, the Calibration tab's slot colours,
    // and the slot on the main frequency racing (all slots if none is).
    void initC5PilotIdentity();
    void initV25Fields();
    void initV26Fields();
};

#endif // CONFIG_H
