# C5MK AIO UART investigation

## Observations and scope

The historical evidence directory on the bench PC is FPVGate-rc-1/.dev/uart-transitions. Run-02 recorded seqGaps increasing from 0 to 14 during LittleFS staging, before applying the C5 image. Run-03 completed five C5 OTA restarts. Run-04 completed five S3-only software restarts. The gain challenges verified both directions. Neither the subsequent SSE reconnect failure nor the final HTTP 503 demonstrates a UART wedge. These records identify the D6/D7 C5 app by SHA-256 3d58c4f27f06593f5cc94bf3a4b4cef66b6d3b33ad90cabf1661a940ae443589. There is no equivalent paired capture here demonstrating the persistent symptom on D4/D5.

The separate November 8 priority-control capture recorded a ready priority-3 C5 consumer, inherited loopTask priority 10, a 100559 us poll gap and then buffer full and FIFO overflow. Receiver starvation is demonstrated for that run. The priority-12 run still encountered unrelated network qualification failures.

The archived pre-1 app descriptors independently verify the identity collision. D4/D5 is 1.3.0-pre-1+xiaoc5 (SHA-256 55b5e54f9d14e271c8951828f4d67e4b91426a8d05844cfb80812547d632b15b). D6/D7 is 1.3.0-pre-1-d6d7+xiaoc5 (1fc660e40dbd6a7689d603b49306f3a49c26863ef09a4aba73faf883cb06ce20). Commit eb23e52 normalized only live status. Webserver::c5ImageChunk retained the raw staged identity, allowing the D6/D7 pre-release onto a legacy D4/D5 receiver. Both inputs now use the full version and the same normalization function. Direct USB installers can still bypass the S3.

## Boot and operation

1. The C5 bootloader selects the app using OTA metadata. Trial state survives ordinary application execution. On an unconfirmed reset the rollback-enabled bootloader can select a previously bootable slot.
2. C5 nodelink::begin installs UART1, configures 921600 8N1 and routes its pads. It builds the protocol core, sets identity from the app descriptor, registers the USB handler, checks trial state, loads gain, and boots the core. The image supplies both its pin map and its reported name. Neither measures PCB wiring.
3. The S3 C5Link sends Q at initialization and periodically in poll. Its dedicated consumer reads in chunks, checks framed lines and binary records, and updates online status. C5 poll feeds bytes into Core::onByte. A checksummed line marks the node active. In scan mode configured pilot slots generate binary samples. A checksum alone does not establish command recognition.
4. An RH revision probe can claim the radio before a gate command activates it. UartIo then suppresses RX polling and UART output. A recognized USB console command releases RH. Opening the dashboard can therefore change ownership before the operator sees status. The diagnostic build counts past claims. Node off also suppresses command processing.
5. Loss of valid records ages out S3 online status. A port pointer describes allocation intent. Software byte counters describe data accepted by the driver. Probe the physical pads to establish electrical activity.
6. The S3 checks the staged board against the decoded C5 identity before transfer. The C5 writes the spare app, checks its digest and selects it for boot. The trial has a 60-second deadline. Older USB command handling confirms before dispatch, including dashboard status. Confirmation changes persistent OTA state. A USB-flashed image can also boot outside the trial mechanism.

## Ranked hypotheses

|Rank and evidence|Failure mechanism and scope|Discriminating observation|
|---|---|---|
|1. Confirmed historical identity collision and independent confirmation defect. Field attribution open.|A D6/D7 image reporting xiaoc5 can be replaced by legacy D4/D5 code. USB and RF still work. Confirmation or direct flash keeps those pins across cold boots. Correct C5 reflash restores them.|Inventory exact running app, ELF/config and slot before touching USB. Probe alternate TX pad. On an approved spare compare dashboard-connected and disconnected trials.|
|2. Confirmed RH ownership behavior, both profiles.|Early USB probe suppresses UART indefinitely during that session. Repeated probing on each boot could recreate it. A true isolated cold start clears volatile ownership.|Capture passive baseline with RH disconnected, then repeat with a deliberate revision probe. Compare boot order and RH claim count.|
|3. Unchecked UART setup or incorrect pad routing, both profiles.|USB runs independently after install/config/route failure. Deterministic build or initialization conflict could recur. No captured failed return code yet.|Correlate install/config/route results, S3 txSignal and scope. Pre-1 tracked generated sdkconfig disables the console despite missing override. The 1.3.0 c5mkaio build config also disables it. Neither establishes the field binary or proves late pad reclamation.|
|4. Supply/reset or wiring, both profiles.|USB insertion can change supply and reset order. Partial power removal can leave one MCU running. Reflashing also toggles reset and changes supply conditions.|Measure local rails and EN through complete removal and reinsertion. Verify both uptimes restart. Compare waveforms at source and destination.|
|5. Scheduling, flash or bandwidth, both profiles. Record loss reproduced.|At 921600 8N1 the wire carries at most 92160 bytes/s. Long stalls can exhaust the S3 buffer. This explains sequence gaps during staging. A permanent offline state needs additional evidence.|Compare scan records, framing/overflow, poll gaps and heartbeats during persistence, staging and controlled consumer stalls. Look for spontaneous recovery after load ends.|

## Hardware procedure

Use a labelled spare for fault injection. Record PCB revision, continuity between pads, both USB serial numbers, supply topology, app SHA, build commit, generated sdkconfig, bootloader, slot and baseline configuration. Use a separate directory per trial. Capture passive USB before issuing commands. Log /events and GET /api/c5/update with host timestamps. A flat counter requires two observations over multiple heartbeats.

Connect Rigol CH1 to S3 GPIO4, CH2 to C5 GPIO24 (legacy) or GPIO11 (AIO), CH3 to C5 local 3.3 V and CH4 to EN. Use short ground leads and record probe attenuation, sample rate and memory depth. Capture both boot-scale rail/reset traces and a short acquisition resolving 1.085 us bits. Decode 921600 8N1. Verify a checksummed Q and corresponding status at the receiving pads. Repeat CH2 on the alternate TX pad when identity is disputed.

|Exercise, on each wiring profile|Evidence and acceptance|
|---|---|
|Cold start after measured discharge, S3-only restart, C5-only reset, both resets, reversed boot order|Record uptime/boot metadata and first Q/status. Verify gain challenge with fresh telemetry after each transition.|
|Open TX then RX separately, reconnect; inject controlled framing errors and stall consumer in a bench build|Record direction-specific counters and electrical traces. Confirm parser resynchronizes and command acknowledgment resumes.|
|Stage an image during eight-pilot scanning; repeat configuration writes, race logging and high-rate scans|Measure gaps, queue drops, framing, poll delays and timing against baseline. Preserve even transient losses.|
|On an approved spare try incompatible staging, direct USB image, matching OTA and wrong-route trial with a known rollback slot|Verify stage/apply refusal where identities differ. Read slot/state before and after a full trial. A dashboard status must leave trial pending. Repeat with S3 TX disconnected, then with C5 TX disconnected to document one-way validation limitations.|
|RH connected before S3, RH after handshake, dashboard during trial, node off/on|Record owner changes and S3 command acknowledgments. Capture passive evidence before dashboard polling can release RH. Exercise explicit standalone confirmation separately.|
|Repeated 24-72 h soaks under eight-pilot load, periodic storage activity and boot transitions|Preserve first failure, raw four-channel samples, preambles, serial streams, HTTP state and SSE. Record wall time, activity and last valid exchange. Stop automation before resets.|

On first failure freeze the scope, save raw waveforms, then sample host counters twice. Inspect C5 USB only after capturing the passive state. Compare last received bytes on each end with the physical traces. A toggling TX pad and silent RX consumer localize a different failure from an idle TX pad despite accepted writes. After archiving, vary one recovery action per independently reproduced failure. Compare reset-only, verified cold cycle and separately approved same-image reflash of a single MCU. Record any bootloader, OTA metadata or filesystem changes in the flashing operation.

The historical transition harness changes gain, stages firmware, initiates OTA and reboots. Its required --bench JSON file supplies s3_url, s3_port, c5_port, c5_serial_number, scope_host, optional scope_port, reported_version, reported_board, image_board, image_path and image_sha256. Use the normalized hardware profile for each board field. Verify the file descriptor and digest independently. Resolve the current mapping and authorization before using it. The corrected S3 can legitimately report c5mkaio for the old d6d7 image.

## Release decision

Hold C5MK AIO release qualification. A checksummed UART Q demonstrates S3 to C5 reachability; the S3's fresh response and gain challenge demonstrate the return direction. The current protocol has no S3 confirmation token for the C5 proving its TX reached the host. No automated driver reset is justified by the historical captures. During an active update, race or first-failure capture it could destroy evidence or discard timing records. A deployed binary manifest, captured persistent failure and independently repeated cold/soak tests remain necessary.

## Release artifact provenance

The published FPVGate v1.9.0 SOURCE_MANIFEST identifies 63a5bb550f63ec544755bc6eaa8bcc8b74e34a4c. The downloaded FPVGateC5MKAIO-firmware.bin matched its SHA-256, 2451f033755190fc1cf25e814d87e2db9d1ecc1b991366b8f691c27a92aafe2c. The binary contains the widened status scan format and adjacent -d6d7 and c5mkaio literals introduced by eb23e52. The remote V1.9.0 tip 352a292 adds documentation. This establishes the published baseline; a field unit needs its own build readback. The release manifest also records a failed heap qualification floor.

The downloaded v1.3.0 C5MK ZIP files contain app descriptors 1.3.0+c5mkaio (app SHA-256 52ce4d8b679ce6707d7732012b6d8b28d7f0b7c2b61fb10cfc20c402285153d9) and 1.3.0+xiaoc5 (8ffdf9346c424edf271b65cfde3af0f7c8ec0c6a0365e3a6c6162675eee623fa). The investigation uses v1.3.0 commit 8495de2. Remote main remains at ea58ae9 and release/v1.2.6 at 3265b8e. The C5's new OtaUpdate::finish checks the incoming partition descriptor after esp_ota_end and before changing the boot partition. A valid digest proves byte integrity; a compatible descriptor additionally guards accidental selection. A deliberately or accidentally mislabelled image can still pass. Keep the physical PCB revision in the bench inventory.

[FPVGate release and manifest](https://github.com/LouisHitchcock/FPVGate/releases/tag/v1.9.0) · [C5MK release assets](https://github.com/LouisHitchcock/FPVGateC5MK/releases/tag/v1.3.0)

## Reading a fault on the diagnostic firmware

1. Read GET /api/c5/update twice, several seconds apart. Archive the whole response. In link, driverInstalled reports the IDF driver, portAssigned the host object, and txSignal the selected output signal. Compare with expectedTxSignal. lastPollUs and maxPollGapUs describe the consumer, lastHeartbeatMs a complete Q accepted for transmission, rxBytes and lastRxMs the drained RX bytes, and lastValidMs a protocol-layer timestamp. TX and RX counts and microsecond clocks are unsigned 32-bit; use modulo differences across wrap. Carry c5.online alongside the cached firmware identity.
2. Check c5Rssi SSE for per-pilot loss/queue and parser/error counters. A positive lastHeartbeatMs alone cannot establish voltage transitions. A rising rxBytes with stale lastValidMs implicates framing, parser input or stream identity. Compare both counters with saved waveforms before intervention.
3. Once passive evidence is saved, C5 USB command **node diag** prints driver installation/configuration/routing outcomes, configured pins, buffered-driver and event faults, traffic, latest gate input, RH claims, mode flags, uptime, reset reason, loop steps, the running slot/state and ELF digest. Event counts are lower bounds if the IDF event queue fills. A zero rxBytes can also mean RH prevented the consumer from draining the buffer. The separate **status** command includes scan state. **node confirm-standalone** is a deliberate operator override for standalone trial operation and changes OTA state. Never send it while testing rollback.
4. Mark the session if any USB console command was sent. The RH endpoint in usbByte explicitly calls releaseRh before dispatching a recognized console line. Older images also validated a trial at this point. A read-only S3 HTTP query and a C5 dashboard connection have different effects on the experiment.

## Timing and recovery audit

In src/main.cpp, parallelTask runs at priority 0 on core 0 without a fixed delay, services web/config/peripherals, and disables that core's watchdog. The priority-12 c5Task runs on core 1 and yields a tick after draining backlog. A busy parallelTask alone does not explain the demonstrated core-1 starvation trace. Core::step and the S3 parser have finite record states; a validated change in bytes, error counts or Q/status at each stage is needed before attributing a persistent fault to either parser. UART1 TX on the C5 uses the buffered IDF write API; no CTS bounds peer acceptance, and writes may wait for local buffer space. USB still serving commands argues against a permanently blocked call on the same main loop.

S3 C5Link::begin ends the driver and clears port_ when FIFO threshold setup fails. c5Task can retry initial setup on its next pass. Arduino-ESP32 2.0.17 HardwareSerial::end clears both callbacks, tears down UART and its pins, then destroys the event task. Any future in-service recovery must run on the owning task, coordinate web/update and lap state, collect a pre-recovery snapshot, re-register callbacks, and re-establish protocol and pilot configuration. An offline timeout alone also fires when the other side legitimately owns the radio. No automatic in-service restart or new watchdog reset policy is included.

GPIO11/12 have UART0 default IO-MUX functions. UART1 routes there using GPIO configuration. A ROM boot burst before application startup does not prove runtime contention. In the tracked pre-1 generated config the UART console is disabled; the tag lacks the referenced defaults override. A clean reproduction should record the SDK config used by both bootloader and app, then probe the pad from EN assertion through live status. ESP-IDF rollback state resides in otadata; erasing NVS does not correct a selected wrong-profile app.

[ESP32-C5 technical reference manual](https://documentation.espressif.com/esp32-c5_technical_reference_manual_en.pdf) · [ESP-IDF 5.5.1 UART driver](https://docs.espressif.com/projects/esp-idf/en/v5.5.1/esp32c5/api-reference/peripherals/uart.html) · [ESP-IDF 5.5.1 rollback state transitions](https://docs.espressif.com/projects/esp-idf/en/v5.5.1/esp32c5/api-reference/system/ota.html)

## Existing fault capture

For a board already exhibiting the fault, use a fresh output directory and a bench JSON file containing s3_url and scope_host. Run from the S3 worktree:

    python tools/uart_transition_repro.py --capture-only --bench bench.json --out first-fault-001

This mode stops and reads the scope before taking two host snapshots. It does not open USB, stage firmware, change gain or reboot. With --no-scope only s3_url is required. Keep raw response bodies even for non-200 replies. A missing route, scope timeout or failed HTTP response makes the capture incomplete.

## Software verification

PlatformIO built FPVGateC5MKAIO (app SHA-256 8c136c33b5f9ac7ab2246aa5e73e8135111e5fb2c382e16e2c07088997fbc14c), c5mkaio (d0bc775ae2c5174b01612aa812b274bdca9cd2b9803d27424e9653b937e469a3) and legacy xiaoc5 (9f34e06fe388e2dabfe3eaa99d72c21c59e6486eaa01548f3343eb7db81b8940). Disassembly of the diagnostic C5 begin function showed the actual uart_set_pin arguments UART1/TX11/RX12 and UART1/TX24/RX23 respectively. The C5 portable suite passed, including 1263 node checks and 428 RH checks. S3 storage-pause and trial timeline tests, the C++ profile test, C5 trial entry-point checks and the simulated observe-only capture test passed. The latter tests do not exercise IDF bootloader state transitions on hardware.

The published AIO S3 configuration fixes receiverRadio to 2, skips RX5808 initialization and starts UART after peripheral setup. Both the normal frequency-change path and web SPI test guard C5 mode. GPIO4/5 are shared with legacy SPI in source; the audited normal AIO paths do not establish a competing owner. No serial ports were enumerated during the investigation. There is no new hardware acceptance result.
