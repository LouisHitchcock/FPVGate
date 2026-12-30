# Waveshare ESP32-S3-LCD-2 wiring

![Waveshare ESP32-S3-LCD-2 + RX5808 wiring diagram](diagrams/waveshare-s3-lcd2.svg)

| | |
| --- | --- |
| Status | **Community / custom target** (expert mode in the flasher; not a release package) |
| Firmware environment | `WaveshareESP32S3LCD2` (flasher: *Waveshare ESP32-S3-LCD-2 (16MB Flash)*) |
| Flash layout | 16 MB chip but **8 MB layout** (`custom_8mb.csv`): filesystem at `0x410000` |
| USB networking | No (Wi-Fi and USB CDC serial only) |
| Battery monitoring | Compiled in; built-in ADC on GPIO5 |

The [manufacturer's LCD-2 specification](https://docs.waveshare.com/ESP32-S3-LCD-2)
lists a 240 × 320 ST7789T3 2-inch display, 16 MB flash and 8 MB PSRAM. This is
not the S3-ETH board.

## Pin map

| Signal | GPIO |
| --- | --- |
| RX5808 RSSI | 8 |
| RX5808 CH1 / DATA | 2 |
| RX5808 CH2 / SELECT (LE) | 4 |
| RX5808 CH3 / CLOCK | 6 |
| RX5808 high-side power control (LOW = on) | 21 |
| Passive buzzer (2700 Hz PWM default) | 15 |
| Power button (active low, to GND) | 16 |
| Battery ADC (built in) | 5 |
| Built-in TF card CS / SCK / MOSI / MISO | 41 / 39 / 38 / 40 |
| LCD backlight | 1 |
| LCD / touch I2C SDA / SCL | 48 / 47 |
| Shared panel reset | 0 |
| Touch interrupt | 46 |
| QMI8658 IMU interrupt | 3 |

## Notes

- GPIO21 drives a PNP high-side stage (emitter at 3.3 V, collector to the
  receiver supply, LOW enables it). It is not a SELECT line or a direct power
  source. Match the receiver supply circuit to your module.
- No external status LED or NeoPixel (`PIN_LED=-1`, `PIN_RGB_LED=-1`,
  `NUM_LEDS=0`). GPIO19/20 are native USB.
- LCD and TF card share the SPI bus with separate chip selects.
- Do not flash a 16 MB layout at `0x610000` just because the chip is 16 MB.
- Touch controller family is CST820/CST816D; check your board revision. Browser
  C5 support does not imply full multi-pilot parity on the LCD UI.
- Power button behaviour (press/hold, sleep and wake): [Power switch](../POWER_SWITCH.md).
- microSD/TF: **up to 32 GB, formatted FAT32**.

## Build from source

```sh
pio run -e WaveshareESP32S3LCD2 -t upload
pio run -e WaveshareESP32S3LCD2 -t uploadfs
```
