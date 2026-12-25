# ELRS goggle lap times (OSD)

Show one pilot's lap times in their goggles, sent by the gate to the goggle's
ExpressLRS backpack over ESP-NOW. Off by default.

**Experimental. Not yet tested on hardware.** The wire encoder, lap statistics,
renderer and send scheduler have host tests; nothing has been checked on a real
backpack or goggle yet. Written for HDZero goggles.

It shares the binding phrase and the ESP-NOW link with
[ELRS race control](ELRS_RACE_CONTROL.md). One phrase means one pairing: the
gate shows one pilot, on the goggles bound to that phrase.

## What you need

- Goggles with an ExpressLRS backpack on the same binding phrase, and goggle
  firmware that renders `MSP_ELRS_SET_OSD` text (HDZero).
- FPVGate in hotspot mode, with no WiFi network set. The backpack talks on Wi-Fi
  channel 1, so turning this on moves the hotspot to channel 1. USB networking
  and Ethernet are unaffected.
- Either receiver. With the C5 receiver, choose which pilot slot to show. With
  the built-in RX5808 the gate's own laps are shown and the slot is ignored.

## Setup

1. Open **Configuration > ELRS Backpack**. Tick **Enable ELRS backpack** and
   enter the binding phrase if the gate is not paired yet.
2. Under **Goggle lap times (OSD, experimental)** tick **Show lap times in the
   pilot's goggles**, choose the pilot slot, the layout and the position.
   Save. The gate restarts, never during a race.
3. Reconnect and press **Send a display test**. The goggles show
   `FPVGATE OSD TEST` for three seconds. **Refresh status** shows the delivery
   counters.

## What it shows

- Between races, with **Show gate status and RSSI between races** ticked:
  `FPVGATE READY`, `NO RACE PILOT` or `FPVGATE NO RX`, then the selected pilot's
  RSSI against the enter threshold, with `*` when above it.
- During a race: the last lap and the best three consecutive laps. The first
  crossing is Gate 1, not a lap, and never counts towards the best three.
- After a race the result stays on screen until the next race, unless **Hide
  lap times when the race stops** is ticked.
- **Two rows** uses two lines up to 32 characters wide. **Narrow column** uses
  four short lines. The position is clamped to keep both on the 18 by 50 grid.

With the C5 receiver the laps come from the selected racer's own lap record,
so manual laps, multi-pilot races and final results after an automatic stop
are all included, up to the existing 64 crossing limit. Browser history
playback and Marshal edits are not sent.

## API

`GET /api/elrs` includes an `osd` object: `enabled`, `pilot` (1 to 8),
`layout` (0 rows, 1 column), `row`, `col`, `idle`, `clearOnStop`, the delivery
counters `ackOk`, `ackFail` and `sendErrors`, and the displayed `laps`,
`lastMs` and `best3Ms`. `linkStopped` is true while sending is paused after a
missing send callback, or the link failed to start (see below), with `linkStoppedAgoMs`; `linkRestarts`
counts restarts since boot. Settings shows the pause in its status text.

`POST /api/elrs` also takes `osd`, `osdIdle`, `osdClearOnStop` (each `0` or
`1`), `osdPilot` (1 to 8), `osdLayout` (0 or 1), `osdRow` and `osdCol`. An
out of range value or position returns 400.

`POST /api/elrs/osdtest` queues the display test. It returns 202, or 409 when
the OSD is off or the link is not active.

An acknowledgement proves the backpack received the packet, not that the
goggles drew it. Check the goggles.

## Implementation

`lib/ELRSBACKPACK`, in the same module as race control so there is one owner
of ESP-NOW and the station MAC. The sender emits MSPv2 `$X<` function `0x00B6`
(`MSP_ELRS_SET_OSD`) with CRC8-DVB-S2: clear `02`, write `03 row col attr text`
and display `04`. Text is upper case for the HDZero font. The goggle backpack
is added as a unicast peer at the binding UID.

- Rendering and sending run in the web task, the same task as the Wi-Fi
  transitions, never in the C5 sampling task. RX5808 laps are recorded from the
  main loop through a short critical section.
- Packets go one at a time, each after the previous one's send callback, at
  least 35 ms apart. Frames refresh every second during a race and every two
  seconds outside one, so rapid laps cannot raise airtime.
- An unconfirmed packet is sent up to five times, a little later each time.
  After that the frame is dropped and the full screen retried after 1 s, then
  2 s, then every 5 s until something gets through.
- A send callback missing for more than a second pauses sending, as a late
  callback could be mistaken for the next packet's. The radio switch is still
  received. ESP-NOW (not Wi-Fi) restarts by itself after 5 s, doubling to a
  60 s cap while faults repeat, but never while a race is running or saving. A
  Wi-Fi restart also brings it back.
- Settings are version 2 of the `elrsbp` NVS record. Version 1 records from
  race control upgrade in place with the OSD off.

The host-testable logic is in `elrs_osd_core.h`, tested by
`tests/native/elrs_osd_core_test.cpp`. `tests/elrs-osd-runtime.test.js` runs the
production renderer and scheduler against clock, radio and receiver stubs, and
`tests/elrs-osd.test.js` covers the settings form.

## Hardware checks still to do

1. Pair the gate and a goggle backpack; check the display test appears and the
   delivery counters rise.
2. Check both layouts at the default and the extreme positions.
3. Gate 1 then laps of 10, 11, 12, 9 and 8 seconds should end at lap 5, last
   8.00, best 3 29.00. Repeat with C5 solo and multi-pilot races and a manual
   lap.
4. Stop right after a crossing, including an automatic stop; check the final
   result with idle status on and off.
5. Power the backpack off mid-race: timing and the hotspot must stay
   responsive. Power it back on and check the display recovers.
6. Confirm race control still works with the OSD on.

## Credit

Feature proposal and original implementation by **renanbsantos** in
[FPVGate PR #21](https://github.com/LouisHitchcock/FPVGate/pull/21), adapted
into the shared ELRS backpack link. Wire format compatible with
[ExpressLRS Backpack](https://github.com/ExpressLRS/Backpack); no Backpack code
was copied into the sender.
