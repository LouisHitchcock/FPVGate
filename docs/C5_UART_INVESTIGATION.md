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
