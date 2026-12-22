# LilyGO T-Energy S3 wiring

![LilyGO T-Energy S3 + RX5808 wiring diagram](diagrams/lilygo-tenergy-s3.svg)

| | |
| --- | --- |
| Status | **Community / custom target** (expert mode in the flasher; not a release package) |
| Firmware environment | `LilyGOTEnergyS3` (flasher: *LilyGO T-Energy S3*) |
| Flash layout | 8 MB layout (`custom_8mb.csv`), filesystem at `0x410000` |
| USB networking | No (Wi-Fi and USB CDC serial only) |
| Battery monitoring | Compiled in; built-in divider on GPIO3 |

This page is the single maintained reference for the LilyGO target. The older
compatibility, migration and verification notes are kept for history in
[engineering/LILYGO_TENERGY_S3_WIRING.md](../engineering/LILYGO_TENERGY_S3_WIRING.md),
[engineering/LILYGO_TENERGY_S3_CHANGES.md](../engineering/LILYGO_TENERGY_S3_CHANGES.md) and
[engineering/LILYGO_TENERGY_S3_VERIFICATION.md](../engineering/LILYGO_TENERGY_S3_VERIFICATION.md).

## Pin map

| Signal | GPIO |
| --- | --- |
| RX5808 RSSI | 4 |
| RX5808 CH1 / DATA | 10 |
| RX5808 CH2 / SELECT (LE) | 11 |
| RX5808 CH3 / CLOCK | 12 |
| microSD CS / SCK / MOSI / MISO | 39 / 36 / 35 / 37 |
| External status LED | 2 |
| WS2812 data (2 LEDs) | 48 |
| Active buzzer | 5 |
| Built-in battery ADC | 3 |

## Physical board vs FPVGate build

The [manufacturer's T-Energy-S3 V1.0](https://github.com/Xinyuan-LilyGO/T-Energy-S3)
has 16 MB flash, 8 MB octal PSRAM and battery ADC on GPIO3. FPVGate's target
uses an 8 MB layout and does not enable PSRAM; these are software choices.

- **Check GPIO35-37 before wiring SD.** Octal-PSRAM modules reserve pins in
  that range. Disabling PSRAM in the build does not free reserved hardware pins.
- **Battery is GPIO3, RSSI is GPIO4.** Do not connect an external RSSI lead to
  the built-in battery-sense net.
- Buzzer (GPIO5) and RGB (GPIO48) differ from the DevKitC-1 (GPIO6 and GPIO5);
  the boards are not drop-in wiring equivalents.
- The buzzer is active by default. There is no GPIO Wi-Fi/RotorHazard mode
  switch (old diagrams showing GPIO9 for this are obsolete).
- Battery: fallback scale 2.0 with `VBAT_ADD=2` (+0.2 V); the runtime divider
  setting is the primary scale. Calibrate against a meter using
  [Battery monitoring](../BATTERY_MONITORING.md#calibration).
- microSD: **up to 32 GB, formatted FAT32**, 3.3 V at the card.

## Build from source

```sh
pio run -e LilyGOTEnergyS3
pio run -e LilyGOTEnergyS3 -t buildfs
pio run -e LilyGOTEnergyS3 -t upload
pio run -e LilyGOTEnergyS3 -t uploadfs
```

After flashing: Wi-Fi AP `FPVGate_XXXX` (password `fpvgate1`), open
`http://192.168.4.1`, run **Diagnostics > Run System Self-Test**, then
[calibrate](../CALIBRATION_GUIDE.md).
