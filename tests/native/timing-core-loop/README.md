# Native timing-core closed-loop baseline

```sh
python build.py --c5-root /path/to/FPVGateC5MK --s3-root /path/to/fpvgate-alpha5-integrated
```

Requires Python 3 and C++17 g++ (override with `--compiler`). Build and run output is kept under this directory's `build/`. The script copies the exact requested production sources into that isolated build directory without rewriting their contents or modifying either repository. It compiles real C5 node_core.cpp, meter.cpp and rh_usb.cpp together with real S3 c5link.cpp and c5multipilot.cpp. Fake headers live beside the copied production headers so quoted includes cannot accidentally select a production Config/Arduino dependency. SHA256 source identities are recorded in build/source-sha256.json.

No private/public macro, direct private parser call, replacement detector or additional filter is used. Fake RadioPort.measure converts a deterministic analytic level profile into dB at its original timestamp. node_core applies its real median3/EMA and sends real framed M records. Its successful onScanSample callback tees the exact same C5-filtered sample and dump timestamp to the real RH USB endpoint. C5 Io bytes go into fake S3 HardwareSerial RX; S3 TX XOR command bytes go back through C5 onByte. The real S3 parser queues samples and the real C5MultiPilot adds its usual S3 EMA and detects passes with passStream enabled outside races.

This tee is a native comparison seam, not a claim that the hardware node.cpp enables both runtime transports simultaneously: rhActive suppresses its ordinary S3 stream on real hardware. The native test intentionally compares the detector paths using identical input samples and configuration. It does not compile node.cpp or exercise hardware mode selection.

Configuration: seats0?3 all R1/5658 MHz, seats4?7 off; Enter125/Exit95 (RH units), merge300 ms; normal production alpha/filtering and default USB rejection behavior; no local S3 race. USB configuration and reads go through real Core.feed commands with checksummed replies. USB counters/times are read every20 ms; S3 passes are drained each1 ms; takeRhPeak snapshots are taken every50 ms. Assertions check four-seat equality, complete pass counts, normal SCAN/control acknowledgement, no bad frames/commands, no sample gaps/drops and disabled-seat silence.

Profiles are triangle, Gaussian, ripple and competing tops, each repeated three times with centres2/6/10 seconds in a14-second run. A fifth triangle run starts3 seconds before the32-bit micros wrap. Fake uptime uses uint64_t, micros truncates to32 bits and millis derives independently from the full uptime. The callback extends the original C5 micros timestamp relative to current uptime before converting to USB milliseconds, so it does not reset USB time at a micros wrap. No cross-route equality assertion is made: the baseline routes have different filtering and time/level quantization.

Outputs:

- build/compile.log and build/tests.log: compiler/test diagnostics.
- build/passes.csv: route/seat/pass, reconstructed crossing, S3 level timestamp, raw or USB-quantized peak and report time.
- build/peaks.csv: actual takeRhPeak windows and USB READ_LAP_STATS history extrema, including raw/level timestamps. The routes have different20/50 ms polling windows; these rows are observations, not matched parity samples. USB raw peak values are8-bit levels multiplied by4 and therefore quantized.
- build/summary.csv: paired seat0 differences, with all other shared-frequency seats asserted equal. These duplicate seats are not independent trials.
- build/source-sha256.json: byte identities for every copied production header/source.

Limitations: deterministic noiseless scalar profiles, ideal shared clock/no UART latency, instant unbounded fake serial storage, fake no-op mutexes, no real RF, DMA, transport overflow, multicore scheduling or race lifecycle. Filesystem access throws if reached. The synthetic differences are route diagnostics, not camera-truth errors or field accuracy evidence. No timing_core_v1/T/D/L feature, threshold negotiation or four-way old/new matrix is assumed or implemented. Future tests can choose source roots for alternate source snapshots and extend the public serial/callback seam; baseline results must remain separately identified.
