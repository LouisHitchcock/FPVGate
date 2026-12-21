# ESP32-C5 multi-pilot receiver: user guide

![XIAO ESP32S3 host + ESP32-C5 receiver wiring (c5mkaio vs xiaoc5)](wiring/diagrams/xiao-s3-c5mk.svg)

FPVGate can use an ESP32-C5 as its receiver instead of an RX5808. One C5
watches up to **eight pilot slots**, time-slicing one RF receiver and typically
reading each pilot about **1000 times a second**. That is a scan rate, not an
absolute timing-accuracy figure. FPVGate (the ESP32-S3) runs lap timing, the
web app and race history; announcements play in the browser.

Use it for one quad on one channel, or for races with up to eight pilots.

**Versions:** FPVGate **v1.9.1** is paired with FPVGate C5MK **1.3.1** (the
Diagnostics *C5 Checks* warn on any other version).

## What you need

- An FPVGate S3 timer on one of the six shipping boards: **FPVGate C5MK AIO**
  (C5 built in), FPVGate Novacore AIO, Seeed XIAO ESP32S3,
  ESP32-S3-DevKitC-1 (8 MB) or Waveshare ESP32-S3-ETH. Community targets also
  carry the C5 link pins but are not release-tested.
- An ESP32-C5 board with a 5 GHz antenna, flashed with
  [FPVGate C5MK](https://github.com/LouisHitchcock/FPVGateC5MK) **1.3.1** using
  the image for **that exact board** (see below).
- For a separate C5: four wires (TX, RX, 5 V, GND).

## Wiring

### S3 host pins

| S3 timer | Host TX → C5 RX | Host RX ← C5 TX |
| --- | --- | --- |
| XIAO S3 / XIAO S3 Plus / FPVGate Novacore AIO / C5MK AIO | D3 / GPIO4 | D4 / GPIO5 |
| ESP32-S3-DevKitC-1 (8 MB) | GPIO43 | GPIO44 |
| Waveshare ESP32-S3-ETH | GPIO43 (header pin 21) | GPIO44 (header pin 22) |

### C5 receiver pins and board images (C5MK 1.3.1)

| C5 board | C5MK image | C5 RX ← S3 TX | C5 TX → S3 RX | Notes |
| --- | --- | --- | --- | --- |
| **FPVGate C5MK AIO** (production) | **`c5mkaio`** | D7 / GPIO12 | D6 / GPIO11 | UART1 on D6/D7, routed by the PCB. No UART0 console; native USB still works. |
| Seeed XIAO ESP32-C5 (DIY, and early C5MK AIOs) | **`xiaoc5`** (legacy) | D4 / GPIO23 | D5 / GPIO24 | |
| Waveshare ESP32-C5-Zero | `c5zero` | GPIO4 | GPIO5 | Also used by the C5-DevKitC-1 / WIFI6-KIT and MINI-KIT layouts |

For example, XIAO S3 D3 connects to XIAO C5 D4, and S3 D4 connects to C5 D5.
**D-labels are board-local:** the same label is a different GPIO on each board.

Never flash an image whose board name does not match the hardware. The gate
checks this when it updates the C5 (*That firmware is for a different C5
board*), and **Run C5 Checks** prints the version and board the receiver
reports, e.g. `1.3.1 (c5mkaio)`.

Diagrams: [XIAO host](wiring/diagrams/xiao-s3-c5mk.svg) ·
[S3-ETH](wiring/diagrams/waveshare-s3-eth-c5mk.svg) ·
[DevKitC-1](wiring/diagrams/devkitc1-rx5808-c5mk.svg).

### Power and safety

**Power a C5 development board from 5 V/VUSB, not the S3's 3V3 regulator.**
Join grounds; signal pins are 3.3 V logic only. With separate USB supplies,
share ground and leave the 5 V link disconnected. Disconnect power before
changing wiring. On a XIAO, the C5 link uses the RX5808 CLOCK/DATA pins:
remove the RX5808 control wires first.

The link is UART, **921600 baud, 8N1**, no flow control.

## Setting it up

1. Open **Configuration > Receiver & battery**, set **Receiver Module** to
   **ESP32-C5 Multi-Pilot**, and **Save Configuration**. (The C5MK AIO is
   fixed to this setting.)
2. Open the **Calibration** tab. The status line should say
   *C5 online · scanning N pilots* within a few seconds.
3. Set channels on **Configuration > Pilot & channel** (the 8-pilot board) or
   on the Calibration card: pick a **Preset** (*Raceband 8P*, *IMD6 (6P)*,
   *4P Spaced*), or a **Band** and **Fill 1-8**, or a channel per slot.
4. Click **Calibrate RSSI** to set Enter/Exit thresholds for each active pilot.

5. Name each pilot, set **Phonetic (TTS)** and a colour, and tick **Race** for
   everyone racing.
6. Calibrate each pilot: **Auto-calibrate**, review the preview, **Apply
   suggestions**. Full procedure: [Calibration guide](CALIBRATION_GUIDE.md#esp32-c5-multi-pilot).
7. Run **Configuration > Diagnostics > Run C5 Checks**.

### Supported channels

The C5 tunes **5180-5917 MHz**. That covers Raceband (R1-R8), Fatshark/F, A,
B, Lowband (L) and the DJI, HDZero and Walksnail channel sets. Boscam **E7
(5925 MHz) and E8 (5945 MHz)** are above the limit. Raceband is the best
choice for multi-pilot races: its 37 MHz spacing keeps pilots apart.

## The Calibration tab

### Status line and link figures

The status line says whether the C5 is online, how it's scanning,
and what kind of race the current setup gives. **Receiver diagnostics**
(expand it) shows live link figures:

| Figure | Meaning | Healthy |
| --- | --- | --- |
| Mode | **Scan**: the C5 reads every pilot itself. **Slots**: older C5 firmware, one pilot at a time | Scan |
| Per pilot | Readings per second for each pilot | about 1 kHz with 8 pilots |
| Total | All pilots together | about 8 k/s |
| Seq gaps | Readings lost between the C5 and FPVGate | 0 (a red **+N** means new ones in the last 10 s) |
| Queue drops | Readings FPVGate couldn't process in time | 0 |
| Bad records | Damaged messages from the C5 | 0 |
| S3 poll | Longest pause in FPVGate reading the C5 over the last 10 s | a few ms |

### Pilot cards and editor

Each card is one slot: **Channel** (*Off* parks the slot), **Name** and
colour, **Spoken as**, **Race**, the live value with Enter/Exit markers, the
last 10 seconds' peak and floor, and laps while racing. Click a card to edit
it: drag its **Enter** and **Exit** lines on the chart or use the sliders.
Changes save automatically (*Synced ✓*).

A pass starts when the pilot's signal rises above **Enter** and ends when it
falls below **Exit**; the lap is timed at the **midpoint of the peak**. See
[Enter, Exit and the timing point](CALIBRATION_GUIDE.md#enter-exit-and-the-timing-point).

## Racing

With C5 selected the gate always uses **Multi** mode, even for one pilot.
Personal/Master/Slave sync is unavailable and C5 gates cannot be daisy-chained.
For RotorHazard, use the [plugin](ROTORHAZARD_INTEGRATION.md) (each slot
becomes a node), or plug the C5 straight into RotorHazard over USB.

The number of pilots with **Race** ticked decides the race:

| Pilots with Race on | Race |
| --- | --- |
| 0 | No laps are counted. The status line turns amber. |
| 1 | One pilot in the Multi race view. |
| 2 to 8 | A multi-pilot race. |

### Gate-managed completion

The S3 runs the race: max-lap and heat-time stopping and history saving happen
on the gate, **even with every browser closed**. Each racer finishes at the
lap limit; the race stops when all racers finish, the heat time runs out, or
you press Stop. Reconnect to view the saved race.

- A pilot who never reaches the lap limit (DNF) never "finishes": set a
  **Maximum Heat Time** or stop manually.
- Up to 63 real laps per pilot (Gate 1 uses the 64th slot). A scored heat
  stops when a pilot fills all 64 crossings, discarded ones included, and says
  why, so no lap is lost. Practice Mode rolls its buffer instead.
- If the save fails (SD card), the race stays in RAM and Start/Clear are
  blocked. Use **Retry Save**, or **Discard & Reset** to drop it. See
  [Troubleshooting](TROUBLESHOOTING.md#a-race-could-not-be-saved-retry-save-or-discard--reset).
- With Event Mode, the gate also records the result against the heat and can
  prepare the next heat ([Event progression](GATE_EVENT_PROGRESSION.md)).
  Speech still needs an open page.

### Practice Mode

**Configuration > User Interface > Race workflow > Practice Mode** starts
instantly (no countdown), with no lap limit and no heat timer. The gate keeps
Gate 1 plus the latest 63 laps per pilot in a fixed ring buffer, so a session
can run indefinitely without using more memory, while the total lap count,
best lap and best 3 consecutive keep counting. Stopping does **not** save to
history; press **Save Practice Session** if you want to keep it.

### Live editing during a race

- Edit any pilot's **Enter / Exit**, **Pilot Name** and the race's **Min Lap**
  while racing. Changes take effect immediately on the gate and the C5; flash
  storage is written when you press Stop.
- Automatic recalculation from the RSSI trace is available in Visual Marshal
  on a saved race.
- Delete a false lap from the race table; a middle lap merges into the next.
- Channels and race participation stay locked until Stop.

Details: [Live mid-race editing](CALIBRATION_GUIDE.md#live-mid-race-editing-c5).

### Timing rules (every pilot)

- **Gate 1**: the time from the start to the pilot's first pass. After that,
  each lap runs from one pass to the next.
- Passes quicker than the **Minimum Lap Time** are ignored.
- Each pass uses its sample-timestamped peak midpoint and closes after 300 ms
  below Exit. Timestamp resolution is not the same as measured RF accuracy.

### Multi-pilot race view

- One lap-table column per pilot in the pilot's colour, with a **G1** row;
  each pilot's fastest lap is highlighted.
- The announcer follows **Prefix Before Time** (None / Pilot Name / Channel
  "R1" / Pilot Number) and **Time Detail**; Pilot Name uses *Spoken as* when
  set. Beep, None and the 2-/3-lap modes still apply.
- **Max laps**: each pilot hears "*name* finished" at the limit.
- Reloading the page during a race picks the race up from the gate.

## History and Visual Marshal

New C5 races record all eight RSSI channels when an SD card is present. In
**Race History**, choose **Marshal**, select a pilot, adjust Enter/Exit/Min Lap,
**Recalculate Laps**, fix crossings and **Save Changes**. **Apply to Current
Pilot** writes the improved Enter/Exit to the matching pilot and channel in the
current C5 setup. See the [Visual Marshal loop](CALIBRATION_GUIDE.md#visual-marshal-feedback-loop).

## RSSI debug window

**Configuration > Diagnostics > Debug Mode** shows the debug overlay on the
race screen; its **⧉** button opens the **RSSI debug window**, which can stay
open on a second screen. It draws one line per pilot (25 updates per second,
each point the highest reading since the last), a chip per pilot (name, live
value, in-gate light, **RACE**), Enter/Exit lines for the selected pilot and a
**Racers only** filter. The small overlay on the race screen itself is for
RX5808/Novacore; use the window with a C5.

## Updating the C5

**Configuration > Firmware & backup > C5 receiver firmware** (shown once the
C5 answers): pick the version and **Update C5**. The gate sends it over the
UART link in about half a minute; laps are not timed meanwhile. To recover a
C5 that no longer boots, flash it over its own USB port with the
[C5 flasher](https://fpvgate.xyz/c5.html#flasher). Recalibrate after receiver
updates.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| "No live data from FPVGate yet" | Receiver Module is ESP32-C5 and the configuration was saved. |
| "No reply from the C5" | Wiring per the tables above (C5MK AIO: `c5mkaio` D6/D7; DIY XIAO C5: `xiaoc5` D4/D5; C5-Zero: GPIO4/5), common ground and C5 power. |
| C5 Checks: **hears** fails | The C5 is not receiving the gate (`hearsS3` false): S3 TX → C5 RX wire, or the wrong C5 image for the board. Power-cycle and recheck. |
| C5 Checks: **version** warning | Update the C5 to 1.3.1. |
| Mode shows **Slots** | Older C5 firmware with lower per-pilot rates. Update the C5. |
| Per pilot far below 1 kHz | Fewer pilots read faster; with eight it should be close to 1 kHz. Check the link figures. |
| Seq gaps rising | Occasional single gaps are harmless. Steady increases point to wiring or interference. |
| A pilot never laps | Its Race box, its Enter threshold (must be below the pass peak) and the minimum lap time. |
| Double laps | Exit too close to Enter, or minimum lap time too short. |
| A channel reacts when another pilot passes | Closely spaced channels or a high-power VTX right next to the gate. Use Raceband (37 MHz spacing) and increase the Enter threshold. |
| "frequency outside 5180-5917 MHz" | That channel can't be tuned by the C5 (for example E7/E8). |

Integration contract for developers: [C5 link/integration spec](C5_RF_NODE_AGENT_SPEC.md).
