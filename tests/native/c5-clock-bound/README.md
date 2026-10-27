# Native authoritative clock-bound regression

```sh
python build.py --source-root /path/to/S3-repository --expect-fixed
```

This is a regression test for real c5link.cpp/.h and c5multipilot.cpp/.h using fake HardwareSerial through public APIs, with no private-access macro. It requires Python3 and C++17 g++. Every run first compiles the real parser without the timing feature and runs all445 legacy wire assertions. It then compiles the diagnostic parser/multipilot and runs the mixed-frequency clock fixtures plus those same baseline assertions.

--expect-fixed requires the authoritative mapper to bound the latest capture at receipt and will fail on the original bug. Without that flag, the test reproduces/asserts the original observed behavior; that mode is intended for the old source and may fail after the fix. --compare-candidate reproduces original behavior and creates/tests a proposed correction only in scratch copies; it must run against the original candidate=micros()-t0 source. No source-root file is ever written. --output-dir can direct artifacts outside this folder.

Reproductions include two distinct frequencies, canonical integer-ms L timestamps, a350us M-to-L parse gap, coalesced buffered records, a later shared-frequency seat whose dt goes backwards, micros wrap, a same-frequency control and a latest slot with the failed-dump bit. CRC, SCAN/T acknowledgement, token, canonical levels, flags and sequences all pass the real parser. The D packet uses a plausible older completed-pass timestamp; the underflow finding is established by the L history/current path independently of D timing.

The failed-dump fixture retains its valid measurement timestamp in clock bounding while excluding its RSSI sample. The maximum dt is selected across every encoded mask entry, including failed measurements; the last enumerated seat is not necessarily the last capture. This relies on the C5 measurement contract assigning a timestamp even on failure.

Evidence: legacy-compile.log/legacy-tests.log (flag off), compile.log/tests.log (diagnostic), evidence.csv and source-sha256.json. The full webserver is not compiled: the exact unsigned age expressions are applied to snapshots returned by the real C5MultiPilot.takeRhPeak. The reported expanded-peak value is an illustrative interpretation of that unsigned age, not a claim that this script runs the plugin or webserver.

Limits: deterministic fake clocks/serial, no RF or hardware concurrency/latency qualification; dt is the encoded u16 (actual>65535us saturation cannot prove the true latest capture); modulo32 ordering assumes relevant differences stay below2^31us and session/reset handling detects discontinuities. The fix removes the demonstrated future-time bound violation; it does not establish absolute clock calibration or immunity to arbitrary future timestamps in untrusted D/L payloads.
