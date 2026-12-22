# Getting started with FPVGate v1.9.1

From unboxing (or a bag of parts) to your first timed lap. For day-to-day use
see the [user guide](USER_GUIDE.md); for every control see the
[settings reference](SETTINGS_REFERENCE.md).

## 1. Choose hardware

**Prebuilt (no wiring):** [FPVGate C5MK AIO](HARDWARE_GUIDE.md#fpvgate-c5mk-aio-gold-standard)
(up to 8 pilots, receiver fixed to the built-in ESP32-C5),
[FPVGate Novacore AIO](HARDWARE_GUIDE.md#fpvgate-novacore-aio) (single pilot). Website quick
starts: [AIO](https://fpvgate.xyz/quickstart.html) ·
[C5MK AIO](https://fpvgate.xyz/c5mk-quickstart.html).

**DIY:** an ESP32-S3 timer plus either an SPI-modded RX5808 (one pilot) or an
ESP32-C5 receiver running FPVGate C5MK 1.3.1 (up to eight pilots). Prebuilt FPVGate boards are `FPVGateC5MKAIO` and `FPVGateAIO` (Novacore AIO), alongside community DIY targets
`SeeedXIAOESP32S3`, `ESP32S3` (DevKitC-1, 8 MB) and `WaveshareS3ETH`. Pick
firmware by the **exact** board, not just "ESP32-S3". Community targets (Super
Mini, LilyGO, LCD-2, XIAO S3 Plus) are listed separately in the
[hardware guide](HARDWARE_GUIDE.md#shipping-boards-vs-community-targets).

Wire it using the [diagram for your board](HARDWARE_GUIDE.md#diy-wiring-diagrams),
and print a case from [fpvgate.xyz/print-files.html](https://fpvgate.xyz/print-files.html).
Disconnect power while wiring; use 3.3 V logic and a common ground; never
connect an unscaled flight battery to an ADC pin.

## 2. Prepare the microSD card

1. Use a **microSD card up to 32 GB** and format it **FAT32**. 64 GB and
   larger SDXC cards often stall the ESP32's FatFs driver; avoid them.
2. Easiest: once the gate is running, insert the card and use **Settings >
   Firmware & backup > SD card setup**. Your browser downloads the voice packs
   and the gate installs them ([details](SD_CARD_MIGRATION_GUIDE.md#prepare-a-card)).
   The **SD Card Setup** tool on the [flasher page](https://fpvgate.xyz/flasher.html)
   writes the same folders from a computer. Or download
   `SD_Card.zip` from the [release](https://github.com/LouisHitchcock/FPVGate/releases/latest)
   and copy the **contents** of its `SD_Card/` folder to the card root (for
   example `voice_default_en/arm_your_quad.mp3`).
3. Insert the card with the gate powered off.

Old `sounds_*` folders are a compatibility path, not the current layout. See
[SD setup](SD_CARD_MIGRATION_GUIDE.md) and [voice packs](MULTI_VOICE_SETUP.md).

## 3. Flash the firmware

### Web flasher (recommended)

Open the [FPVGate web flasher](https://fpvgate.xyz/flasher.html) in desktop
Chrome or Edge (Web Serial), choose your **exact board** and the latest
**stable v1.9.1** release, connect the board's native USB data port and flash
(2-3 minutes). Firmware is served from the automated Cloudflare R2 release
store.

A separate ESP32-C5 needs its own firmware: use the
[C5 flasher](https://fpvgate.xyz/c5.html#flasher), or update it later through
the gate (**Configuration > Firmware & backup**). The C5MK AIO's C5 uses the
`c5mkaio` image; a DIY XIAO C5 uses `xiaoc5`. An S3 image cannot run on a C5.

### Downloaded files

Download your board's bootloader, partition table, firmware, LittleFS image
and the shared `boot_app0.bin` from the same release and follow its
`<BOARD>-FLASH_INSTRUCTIONS.txt`. For an 8 MB board (here `ESP32S3`):

```sh
esptool.py --chip esp32s3 --port COM3 --baud 460800 write_flash -z 0x0 ESP32S3-bootloader.bin 0x8000 ESP32S3-partitions.bin 0xe000 boot_app0.bin 0x10000 ESP32S3-firmware.bin 0x410000 ESP32S3-littlefs.bin
```

Filesystem offsets: 8 MB boards `0x410000`; 16 MB boards (S3-ETH, XIAO S3
Plus) `0x610000`; Super Mini `0x290000`. `boot_app0.bin` at `0xe000` makes the
board boot the freshly flashed app instead of an older OTA slot.

### Build from source

```sh
git clone --branch v1.9.1 https://github.com/LouisHitchcock/FPVGate.git
cd FPVGate
python -m pip install platformio
pio run -e SeeedXIAOESP32S3 -t upload
pio run -e SeeedXIAOESP32S3 -t uploadfs
```

Use your board's environment from [Development](DEVELOPMENT.md#build-targets).
On Windows run builds in PowerShell. A filesystem upload replaces the web app
partition (configuration lives in EEPROM and survives). Export saved races
first if they are stored on LittleFS.

### Upgrading

From 1.7.x, do one full wired flash (the partition table changed in 1.8).
From 1.8 or later, use **Configuration > Firmware & backup > Install Update**,
which installs the matching firmware **and** filesystem. **Download Config**
first.

## 4. Connect

| Method | How |
| --- | --- |
| Wi-Fi hotspot | Join `FPVGate_XXXX`, password `fpvgate1`, open `http://192.168.4.1` |
| USB-C (Windows/Linux, shipping boards) | Plug into the S3's native USB port, open `http://192.168.7.1` |
| Ethernet (S3-ETH) | DHCP address from your router; with a direct laptop cable `http://192.168.8.1` after 45 s (laptop `192.168.8.2` / `255.255.255.0`) |
| Your Wi-Fi | **Configuration > Connections > Wi-Fi network**, then `http://fpvgate.local` |

Details for every method: [Networking](NETWORKING.md).

## 5. First configuration

Open **Configuration** from the top bar:

1. **Receiver & battery > Receiver Module**: RX5808, Novacore or ESP32-C5
   Multi-Pilot (fixed on the C5MK AIO). Save.
2. **Pilot & channel**: your band/channel and name (single pilot), or the
   8-pilot board (C5): preset, names, phonetics, colours, Race ticks.
3. **Race & timing**: Number of Laps, Maximum Heat Time, **Minimum Lap Time**
   (start around 70 % of your fastest lap), Race Countdown, and
   and enable **Practice Mode** or **Event Mode** under **User Interface > Race workflow**.
4. **Audio & announcer**: Announcer Type, **Prefix Before Time** (None /
   Pilot Name / Channel / Pilot Number), **Time Detail**, then **Test
   Callout**. Turn on **Voice playback** in each browser that should speak.
5. **Save Configuration**, then **Diagnostics > Run System Self-Test**. Skips
   for hardware your board doesn't have are normal. With a C5, also **Run C5
   Checks**.

## 6. Calibrate

Fly or carry the quad at race power through the gate:

- **RX5808 / Novacore:** Calibration tab > **Wizard** (5 s empty-gate
  measurement, then 3+ passes), review, **Apply All**, **Save Thresholds**.
- **ESP32-C5:** Calibration tab > **Auto-calibrate** (5 s empty gate, then
  3+ passes per pilot) > **Calculate thresholds** > review the preview >
  **Apply suggestions**.

Full guide with the Enter/Exit diagram: [Calibration](CALIBRATION_GUIDE.md).

## 7. First race

Press **Start** on the Race tab. The first pass is **Gate 1** (not a lap);
laps then run pass to pass. On a C5 the gate stops and saves at the limits
even with no browser open; you can fix thresholds or delete a false lap
mid-race. Open **Race History** afterwards to review it, and **Marshal** to
check the RSSI trace.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Flasher cannot see the board | Data cable, native USB port, another app holding the port, BOOT recovery |
| Old version after flashing | Matching files and `boot_app0.bin` at `0xe000` |
| Web page missing after an update | App and filesystem must match: reinstall both |
| Only a COM port over USB | Community target without USB networking, UART-bridge port, or bootloader mode (replug) |
| C5 offline | C5 image matches the board (`c5mkaio` / `xiaoc5` / `c5zero`), TX/RX crossed, 5 V and ground |
| No voice | **Voice playback** on, browser/phone volume, `voice_*` folders on a ≤ 32 GB FAT32 card |
| C5 race could not be saved | Keep power on, **Retry Save**, or **Discard & Reset** |

More: [Troubleshooting](TROUBLESHOOTING.md) · [User guide](USER_GUIDE.md) ·
[Multi-pilot guide](C5_MULTI_PILOT.md) · [RotorHazard](ROTORHAZARD_INTEGRATION.md).
