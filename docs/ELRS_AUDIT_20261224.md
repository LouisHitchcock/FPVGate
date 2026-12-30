# ELRS audit, 24 December 2026

Prompted by a report on 22 December: "I turned ELRS on and it stopped
broadcasting WiFi". Covers the radio switch, the goggle OSD and the hotspot
they share, on v1.9.1-rc.3.

**Nothing here has been checked on hardware.** Findings come from reading the
source, the pinned Arduino core (2.0.17, IDF 4.4) and the projects below. The
fixes have host tests against a fake Wi-Fi driver.

## Compared with

- [ExpressLRS/Backpack](https://github.com/ExpressLRS/Backpack) at `37f7b45`:
  the transmitter, goggle and race timer backpacks.
- [i-am-grub/VRxC_ELRS](https://github.com/i-am-grub/VRxC_ELRS) at `0d971a0`:
  the RotorHazard plugin, which drives a race timer backpack.

| | ExpressLRS timer backpack + RotorHazard | FPVGate rc.3 | Now |
| --- | --- | --- | --- |
| Radio | Dedicated ESP, station only | Shared with the hotspot | Shared, hotspot has priority |
| Long Range (LR) on the station | On | On | Off |
| Transmit power | 19.5 dBm | 11 dBm, or the region's on the C5MK AIO | Unchanged |
| Unconfirmed OSD packet | Up to 5 attempts | Frame dropped, 5 s wait | Up to 5 attempts, then 1, 2, 5 s |
| Send callback missing | Not handled | OSD and radio switch both stop | OSD pauses, switch keeps working |
| ESP-NOW fails to start | Restarts | Not retried | Retried between races |

The binding ID, channel 1, source check, message format and switch meaning all
match.

## Findings

1. **Lost hotspot, probable cause.** `afterModeSet()` copied
   `WIFI_PROTOCOL_LR` on the station from the ExpressLRS backpacks. They run no
   hotspot while it is on. The same setup, LR on the station and then
   `softAP()`, was reported to hide the hotspot from phones in
   [arduino-esp32 #1529](https://github.com/espressif/arduino-esp32/issues/1529).
   Espressif documents that an LR access point sends its beacons in LR, which
   ordinary devices cannot receive, but also that LR mixed with b/g/n on a
   station is compatible. So this fits the report without being proven.
   LR gained nothing: no backpack changes the ESP-NOW rate from its 1 Mbps
   default, and the ESP8266 ones have no LR.
2. **No way back.** Any failure to start the hotspot with ELRS on was retried
   every 5 s for ever, still with ELRS on. The switch to turn it off is on the
   page the hotspot serves.
3. **An OSD fault disabled the Stop switch** until the race was stopped some
   other way.
4. **A link that failed to start was never retried**, and recovery only ran with
   the OSD on.
5. **One lost OSD packet cost the whole frame and 5 s.**
6. **A lost switch message was silent.** The next flip looks like a repeat and
   was ignored with nothing in the status.

## Limits that remain

- **The transmitter sends each switch change once** (ExpressLRS `devBackpack.cpp`). Its backpack does not keep
  or resend the recording state, so the gate cannot ask for it again. ESP-NOW
  retries only until something acknowledges, and goggles on the same phrase
  share the gate's address: theirs can satisfy the radio when the gate missed
  the message.
- **Transmit power.** Boards other than the C5MK AIO are held at 11 dBm until
  their supply and antenna are qualified (`FPVGATE_VALIDATED_TX_QDBM`). This
  limits hotspot and OSD range. It is the largest range gain left, and needs
  bench work rather than code.
- **ELRS needs hotspot mode.** On a joined network the router picks the channel.

## Hardware checks

1. rc.3 with ELRS on: is the hotspot missing on a phone? Then this build. That
   settles finding 1.
2. `GET /api/wifi`: `staProtocols` and `apProtocols` should both be 7, channel 1.
3. Flip the switch 20 times at the pilot line, with and without goggles
   powered, and compare with `switchMessages`.
4. Walk away with the OSD test running and note where `ackFail` starts to rise.
5. Turn the goggles off mid-race: the switch must still stop the race.

## Bench result, 28 December 2026

One C5MK AIO, scanned from a Windows 11 PC. Each scan counted only beacons
received after it started. ELRS was on with a test binding phrase and no
backpack nearby.

| Firmware | ELRS off | ELRS on |
| --- | --- | --- |
| rc.3 with the USB DHCP fix | Hotspot seen in 2 of 2 scans | 0 of 3, while the gate reported it active |
| rc.4 candidate | 2 of 2 | 3 of 3 |

This confirms the lost hotspot on this board. The radio switch, goggles and
phones were not part of the test.
