# Troubleshooting (FPVGate v1.9.1)

Start with **Configuration > Diagnostics > Run System Self-Test**. It runs 18
checks (plus a *C5 identity* check when the C5 receiver is selected) and
reports Pass / Fail / Skip. A Skip for hardware your board doesn't have is
normal. For bug reports, **Download log.txt** from the same page.

- [SD cards](#sd-cards)
- [Networking](#networking)
- [ESP32-C5 receiver](#esp32-c5-receiver)
- [Firmware updates and recovery](#firmware-updates-and-recovery)
- [Calibration](#calibration)
- [Audio](#audio)
- [Hardware](#hardware)

## SD cards

### Use a microSD card up to 32 GB, formatted FAT32

FPVGate's ESP32 FatFs driver expects an **SDHC card (up to 32 GB) formatted
FAT32**. 64 GB and larger cards are SDXC and ship formatted exFAT, which the
gate does not support. Even reformatted to FAT32 with a third-party tool, large
SDXC cards use big clusters and slow internal housekeeping; on the ESP32's SPI
interface that shows up as long write stalls, which can hang the stop-save of
a race. Use a good-quality 4-32 GB card (Class 10 / U1 or better) and format
it FAT32 (on Windows, cards up to 32 GB can be formatted FAT32 directly).

| Symptom | Fix |
| --- | --- |
| *SD absent* in Diagnostics / self-test *SD card* fails | Card seated? FAT32? ≤ 32 GB? On a DIY build check the board's SD pins, 3.3 V at the card and common ground. Then **Diagnostics > Retry SD mount** (works while the gate is idle). |
| No voice announcements, beeps only | Copy the `voice_*` folders to the card **root** (not inside an extra `SD_Card` folder). See [SD setup](SD_CARD_MIGRATION_GUIDE.md). |
| Card works on a PC but not in the gate | Reformat FAT32 (not exFAT/NTFS); try a smaller or different-brand card. |
| Race History says it is busy after power-on | The gate is still listing the card's races, which takes about 3 minutes per 1,000 races. Wait, or export and clear old races to shorten it. Timing is not affected. |
| An older Calibration page still offers live recalculation | Reload the page. To recalculate from a capture, stop and save the race and open it in Visual Marshal. |

### A race could not be saved: Retry Save or Discard & Reset

If the SD card stalls or fails while a C5 race is being saved, the Race tab
shows **Race history could not be saved** with two buttons:

- **Retry Save**: try the save again (fix or reseat the card first if you
  can; **Retry SD mount** in Diagnostics helps). The race stays in RAM until
  it is saved, and Start/Clear are blocked so nothing is lost.
- **Discard & Reset**: the escape hatch. After confirming *Discard unsaved
  laps from this race and reset the timer?* the gate throws away the unsaved
  laps and returns to idle so you can keep racing
  (`POST /api/c5/race/discard`). It refuses while a race is running or still
  busy saving.

Do not power off or reboot a gate with an unsaved race unless you intend to
lose it. v1.9.1 also shares one SD lock across every SD user and streams
traces without heap allocation, to keep a slow card from stalling the save.

## Networking

Full guide: [Networking](NETWORKING.md).

| Symptom | Fix |
| --- | --- |
| Can't find the `FPVGate_XXXX` network | Wait for boot; move closer; if the gate joined your home Wi-Fi it may not show the hotspot until that fails. |
| `fpvgate.local` does not load | Use the IP (`192.168.4.1` hotspot, router address in station mode). Some Android browsers have no mDNS. |
| USB shows only a COM port | Board without USB networking (Plus, Super Mini, LilyGO, LCD-2), wrong USB connector (UART bridge), charge-only cable, or the board is still in its bootloader: unplug and replug. On Windows 10, wait about 15 seconds for the gate to change to RNDIS. |
| USB adapter has no address on the S3-ETH | Expected while an Ethernet cable is linked: USB networking pauses. Unplug Ethernet or use the Ethernet address. |
| Ethernet: no address from my router | Check the link LEDs and the Ethernet status line. Without DHCP the gate falls back to `192.168.8.1` after the timeout (default 45 s). |
| Ethernet: direct cable to a laptop | Wait 45 s (or enable Use Static IP), set the laptop to `192.168.8.2` / `255.255.255.0`, open `http://192.168.8.1`. |
| Ethernet: saved a Static IP I can't reach | Connect over Wi-Fi (`192.168.4.1`) or USB with the cable unplugged (`192.168.7.1`); fix the address or untick **Use Static IP**. |
| Phone keeps dropping the hotspot | Tell the phone to stay connected without internet; turn off "switch to mobile data". |
| Gate LED controllers don't flash | Is **Light gates on race events** on, and is the event ticked for that controller? Press **Flash** next to it in Connections > LED controllers: a red dot means the gate can't reach it. Controllers must be on the gate's hotspot, the same Wi-Fi or Ethernet. A controller that keeps failing is skipped for race events for 30 s. |

## ESP32-C5 receiver

Run **Configuration > Diagnostics > Run C5 Checks** with no race running.
If the receiver stopped responding, try **Restore UART** beside it first. It
resets the link and sends the receiver its gain and channels again.

| Check / symptom | Meaning and fix |
| --- | --- |
| *No receiver telemetry arrived* / *connected* fails | The S3 hears nothing from the C5. Check C5 power (5 V/VUSB), ground, the **C5 TX → S3 RX** wire, and that **Receiver Module = ESP32-C5 Multi-Pilot** is saved. |
| **hears** fails (*The receiver is sending but not hearing the gate's commands*) | `hearsS3` is false: the C5 talks but never receives. Power-cycle the gate, then check the **S3 TX → C5 RX** wire, and that the C5 image matches the board: **`c5mkaio`** (D6/D7, UART1) on a production C5MK AIO, **`xiaoc5`** (D4/D5) on a legacy/DIY XIAO C5. |
| **version** warning | The C5 is not on C5MK **1.3.1**, the version v1.9.1 is paired with. Update it from **Firmware & backup > C5 receiver firmware**. |
| **tuning** fails | The receiver hasn't finished tuning; wait a few seconds after boot or a channel change. |
| **slots** warning | No slot with Race ticked has a frequency. Set channels on the 8-pilot board. |
| **link** warning | Sequence gaps, dropped samples or bad records during the check: check wiring length, ground and interference. Occasional single gaps are harmless. |
| Self-test **C5 identity** fails | The C5 did not report serial/firmware/board; check the link as above. |
| *That firmware is for a different C5 board* | You picked a C5 image for another board. Choose the image that matches the receiver (c5mkaio vs xiaoc5 vs c5zero). |
| A channel shows *not supported* | The C5 tunes 5180-5917 MHz only; Boscam E7/E8 (5925/5945) need an RX5808. |
| A pilot who has finished still gets laps (for example passing the gate to land during the finish lap) | From v1.9.1-rc.2 the gate locks a finished pilot out ([race completion](GATE_RACE_COMPLETION.md)). Check that the gate firmware, not just the web pages, is rc.2 or later: v1.9.1-rc.1 and earlier have no finish lap on C5 gates. Check that the heat time and finish lap are saved on the gate (Race setup), not only shown in the browser. If it still happens, export the race from Race History so the saved laps can be checked. |

More: [C5 multi-pilot guide](C5_MULTI_PILOT.md#troubleshooting).

## Firmware updates and recovery

| Symptom | Fix |
| --- | --- |
| Upgrading from 1.7.x | Flash once over USB with the [web flasher](https://fpvgate.xyz/flasher.html); 1.8 changed the partition table, so OTA from 1.7.x cannot work. Later updates can go over the air. |
| OTA failed or the page is blank after an update | App and filesystem must match: re-run **Firmware & backup > Install Update** (it installs both), or upload both files with **Use my own files**. |
| "Web interface files are incomplete" page | The firmware runs, but the web interface files failed their check at startup, usually because a filesystem update was interrupted. Choose **Open the built-in updater**, select **LittleFS / SPIFFS**, upload the `littlefs.bin` that matches the firmware, then restart. `/api/system/info` reports `filesystem.assets` as `verified`, `failed` or `unverified` (an image built before v1.9.1). |
| Gate won't boot after an update | Recover over USB: open the web flasher, hold **BOOT** while plugging in (or while pressing reset), select the exact board and flash. A full wired flash includes `boot_app0.bin` at `0xe000`, which selects the freshly flashed app. |
| Old version still running after a wired flash | `boot_app0.bin` missing: the board kept booting the previous OTA slot. Use the release's flash instructions. |
| Wrong filesystem offset | 8 MB boards `0x410000`, 16 MB boards (S3-ETH, XIAO S3 Plus) `0x610000`, Super Mini `0x290000`. The LCD-2 uses the 8 MB layout (`0x410000`). |
| C5 update stuck | Laps aren't timed during a C5 update (about half a minute). If it fails, retry; a C5 that no longer boots can be reflashed over its own USB port with the [C5 flasher](https://fpvgate.xyz/c5.html#flasher). |

Back up first: **Download Config**, and export race history (JSON does not
include the `.rssi` trace files; copy the SD card if you need them).

## Calibration

| Symptom | Fix |
| --- | --- |
| Double laps | Widen the Enter/Exit gap, raise Minimum Lap Time. |
| Missed laps | Enter is above some pass peaks: lower it; recalibrate with representative passes. |
| Laps while sitting on the pad | Enter too low or the pad too close to the gate. |
| Wizard says *Not enough peaks!* | Fewer than 3 peaks after ignore regions: Re-record with 3+ clean passes. |
| *Race ended at the recording limit of 64 crossings per pilot* | A pilot filled Gate 1 plus 63 laps (discarded laps count too). The race was saved with every lap. Raise Minimum Lap Time if false laps filled it, or use Practice Mode for long open sessions. |
| Live Visual Marshal won't save: *Reopen Visual Marshal to load the current laps* | A new lap arrived while the editor was open. Reopen it from the Race screen, or edit the saved race after Stop. |
| C5 Auto-calibrate gives *no suggestion* | Fewer than 3 distinct passes for that pilot: fly more, closer passes. |
| RX5808 never changes channel | SPI mod missing: run **Diagnostics > Run SPI Mod Test** (flat RSSI = not modded). |
| Auto-Threshold has no effect | Expected: `autoThresholdEnabled` is stored but not used by the v1.9.1 detector. |
| One short or false lap in a race | Press **✕** next to it in the race table (C5) to discard it, or use **Discard Selected** in Visual Marshal afterwards. It stops counting but stays on record; **Restore** brings it back. |
| Event changes say *Saves when the race stops* | Expected: Event edits made during a heat are held in the browser and saved after Stop. Keep that tab open until then. |

Full guide: [Calibration](CALIBRATION_GUIDE.md#field-troubleshooting).

## Audio

| Symptom | Fix |
| --- | --- |
| No speech on a phone | Turn on **Voice playback** (Audio & announcer) and press **Test Voice**: iOS needs a tap before audio. Silent switch off, media volume up. |
| Wrong words before the time | Check **Prefix Before Time** (None / Pilot Name / Channel / Pilot Number) and the **Sample Callout** preview. |
| Speech stops when the phone locks | Browsers suspend audio in the background; keep the race page in front. |
| No browser beeps | Check **Browser Beep** is not set to **Muted** (Audio & announcer). |
| Gate buzzer silent | **Diagnostics > Test buzzer**; check buzzer polarity and pin. Browser Beep Volume does not change the gate buzzer. |

## Hardware

| Symptom | Fix |
| --- | --- |
| Boot loops / brownouts | Better 5 V supply and cable; check for shorts; avoid strapping pins (GPIO0/3/45/46). |
| No RSSI from RX5808 | RSSI wire on the right ADC pin, receiver powered, SPI mod done, antenna fitted. |
| Battery reading wrong | Divider ratio must equal (R1+R2)/R2; calibrate against a meter. AIO, C5MK AIO, Super Mini and S3-ETH stock builds do not include battery monitoring. |
| Super Mini SD and LED conflict | GPIO2 is both LED and SD SCK: do not fit the LED. |

See also: [Hardware guide](HARDWARE_GUIDE.md), [Getting started](GETTING_STARTED.md).
