# Wi-Fi qualification checklist

Build locally from the v1.9.1 worktree. No device testing or higher ceiling is implied by a successful build.

## Host and build checks

- [ ] Run `npm install --prefix tests --no-audit --no-fund`, `npm test --prefix tests -- --runInBand`, `node --check data/script.js`, `node --check data/settings-ui.js` and `git diff --check`.
- [ ] In PowerShell run `g++ -std=c++11 tests/native/wifi_policy.cpp -o "$env:TEMP/wifi-policy.exe"` then `& "$env:TEMP/wifi-policy.exe"`.
- [ ] For each environment run `python -m platformio run -e ENV` and `python -m platformio run -e ENV -t buildfs`. Record exact package versions and binary sizes. Build platform families sequentially to avoid shared package conflicts. Check matching filesystem assets, OTA margin and the smallest RAM targets.
- [ ] Prioritise FPVGateC5MKAIO. Include its _EMAProbe, _UARTTrace, _UARTTraceHigh and _C5MK130RC variants for build coverage only.
- [ ] Cover ESP32S3, ESP32S3SuperMini, FPVGateAIO, FPVGateSolo, LilyGOTEnergyS3, SeeedXIAOESP32S3, XIAOS3Plus, WaveshareS3ETH and WaveshareESP32S3LCD2. FPVGateLCDAIO.ini is outside the active platformio.ini environment list. Verify separately with the appropriate maintainer build configuration if shipping that board.

## Local verification record

The C5MK AIO build reported 141392 bytes static RAM and 1618285 bytes flash. Static allocation does not measure free internal heap during operation. All 313 Jest tests and 14 focused Python tests passed. The native policy harness checked the full 16-bit input space and retry timer rollover. No gate was flashed.

Commands in addition to the host checks above (PowerShell) were

```powershell
python -m platformio run -e FPVGateC5MKAIO
python -m platformio run -e FPVGateC5MKAIO -t buildfs
python -m platformio run -e WaveshareESP32S3LCD2 --disable-auto-clean
python -m platformio run -e WaveshareESP32S3LCD2 -t buildfs --disable-auto-clean
python -m platformio run -e FPVGateC5MKAIO --disable-auto-clean
& ./tests/native/build_event_director.ps1
python tests/test_status_config.py
$env:PYTHONPATH='tests;.'
python -m unittest test_connection_diagnostics test_rh_link test_ethnet_timeout test_cors_preflight test_modern_sse_patch test_usb_packet_pool test_c5_storage_pause test_status_config
```

WaveshareESP32S3LCD2 compiled and linked with Arduino 3.3.5 but failed the application size guard at 2,204,767 bytes for a 2,097,152-byte slot. Do not deploy that image. There is no same-toolchain baseline size comparison. The community LCD target needs a separate size investigation. Neither partition offsets nor OTA limits were changed.

The LCD PlatformIO buildfs invocation failed to locate mklittlefs on PATH. Directly running the installed 3.2.0 utility on the staged assets succeeded. Verified the HTML and script entries in the temporary filesystem image with the following commands.

```powershell
$mk="$HOME/.platformio/packages/tool-mklittlefs@src-85280627b6242e0e954729d237d3bbd9/mklittlefs.exe"
& $mk -c ".pio/build/WaveshareESP32S3LCD2/data_gz" -s 4063232 -p 256 -b 4096 "$env:TEMP/wifi-lcd.littlefs.bin"
& $mk -l "$env:TEMP/wifi-lcd.littlefs.bin"
```

Three build compatibility adjustments were necessary. lib/WEBHOOK/devicefinder.cpp selects the available station-to-IP API. targets/WaveshareESP32S3LCD2.ini supplies missing transitive include paths for already pinned libraries. lib/EVENTDIRECTOR/eventdirector.cpp explicitly compares result IDs as uint32_t to resolve a template deduction failure. The native event director harness passed.

The disabled FPVGateLCDAIO environment returned UnknownEnvNames. A concurrent LCD build using the separate PlatformIO executable switched shared tool versions and failed to resolve the Arduino package. Rerun builds sequentially with the same PlatformIO installation.

## Bench matrix

- [ ] Load an existing v26 EEPROM image, a migrated pre-v26 image, a blank unit and an SD backup. Preserve credentials, pilots and timing settings. Verify Compatibility on first upgrade. Save all profiles, reboot, export/import, reset and confirm the readback. Reject malformed and over-limit requests. Try all channels and verify the driver country and channel.
- [ ] Exercise cold boot, explicit stack reinitialisation, STA to AP fallback, recovery from bad credentials and restored SD credentials. Inspect /api/wifi after each transition. Confirm HT20, masks, power, STA sleep and null/unavailable readings. Check recovery after failed setup and a brownout reset with protection enabled.
- [ ] Compare automatic selection against known overlapping APs, an empty environment and a forced survey failure. Time startup. Exercise ELRS AP+STA on channel 1 with a bound backpack, ordinary phones, repeated reinitialisation and backpack disabled again. Check the interface MAC and confirm no LR on AP.
- [ ] With two same-SSID access points vary signal, remove one, cycle the router, interrupt DHCP, introduce weak coverage and try incorrect credentials. Record reasons and elapsed retry intervals. Verify short interruptions cancel fallback and long outages yield a usable hotspot. Check DNS, mDNS and HTTP after recovery.
- [ ] Test Safari on iOS/macOS, Chrome on Android and Edge on Windows. Use 1, 2 and 4 clients including a slow reader. Force over ten SSE reconnect failures. Verify one stream after recovery and compare each C5 lap array and race state against the authoritative snapshot. Include discarded laps, new heats and a stop during outage. Check legacy single-receiver live display separately.
- [ ] Start a race via each supported control path. Attempt a settings change, reboot and reinit, then remove the router beyond the retry deadline. Confirm uninterrupted race history, no host scans or channel switches and recovery after stop. Verify simultaneous USB, Ethernet, RotorHazard timing stream, sequence recovery, webhooks and gate discovery. Capture event IDs and timestamps independently.
- [ ] Record minimum internal heap, largest free block, queue depth, task stack margin, C5 UART framing/overflow/stale counters and peak poll gap. Repeat with live charts, storage writes, eight pilots and an overnight soak. Compare to the unchanged build under equal load. Require no introduced lost or duplicate passes, resets, UART errors, sustained heap decline or timing regression. Investigate any change before qualification.

## Physical range comparison

1. Identify PCB and module revision, antenna gain, feed losses, enclosure, supply, permitted channels, local EIRP limit and module approval. Derive the maximum conducted ceiling including gain, losses and tolerance. Exclude every disallowed combination. Do not infer RF output from the API.
2. Start at 11 dBm. In isolated qualification builds only, evaluate 13, 15, 16 and 18 dBm in ascending order where permitted. The IDF table for nominal 11/13/14/15/16/18/20 uses 44/52/56/60/66/72/80. Keep 66 as the SDK bucket for nominal 16, not 64. The board build flag FPVGATE_VALIDATED_TX_QDBM must stay at 44 in production pending validation. A higher test ceiling requires setup after 30 s via stack reinitialisation with no race active. No automatic upward ramp occurs. Confirm the actual ceiling before every trial. A brownout reset or startup failure inhibits higher settings. Stop on an unexpected readback.
3. Scope the input and 3.3 V rail at the module during association, simultaneous traffic and UART bursts. Exercise the weakest supported supply, low battery, long cable, LEDs and audio. Run at least 50 cold starts per configuration. Test reset recovery on a controlled bench. Stop at the first instability, return to baseline and retain logs.
4. Fix channel, orientation, height, client, bandwidth and traffic. Walk marked distances in both directions, first line of sight and then with representative obstructions. Repeat at least three times per level with an interleaved 11 dBm control. Compare busy and quiet sites, single and multiple clients, AP and STA. Test automatic selection separately.
5. At each mark run a fixed sequence of at least 100 timestamped passes plus control actions. Log distance, driver ceiling, client and gate RSSI, request success, reconnect duration, SSE backlog, p50/p95/p99 control and event latency, missing/duplicate IDs, timing error versus a wired reference, rail minimum, current and resets. Distinguish live delivery from eventual snapshot recovery. Report the last distance meeting the predeclared event and latency requirements in every repeat. Check the reverse link. Higher gate output cannot increase phone transmit power.

See [IDF power mapping](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32s3/api-reference/network/esp_wifi.html).
