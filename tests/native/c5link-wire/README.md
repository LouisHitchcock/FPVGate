# Real C5Link native wire harness

Run from this directory:

```sh
python build.py --source-root /path/to/fpvgate-alpha5-integrated
```

Requires Python 3 and a C++17 compiler (`--compiler` selects it). The source root must contain `lib/C5LINK/c5link.cpp` and `.h`. The build script copies those two production files byte-for-byte into this harness's isolated `build/`, then places the minimal stub headers beside them. It does not modify production files or start hardware. Compiler output and test output go to `build/compile.log` and `build/tests.log`; copied-source hashes go to `build/source-sha256.json`.

Tests inject bytes into fake HardwareSerial and call public begin/poll/takeSample/diagnostic APIs. No private/public macro, direct parser call or production-source rewrite is used. Real c5link.cpp and c5link.h compile together, including the update code. Filesystem operations throw if unexpectedly reached. No update operations are tested.

Coverage: legacy status/R, firmware2/3 scan and downgrade fallback; M CRC and exact mask-derived lengths; fragmented, unknown and corrupt frames; 39-byte maximum payload; failed samples; SCAN acknowledgement and stale/disabled mask rejection; sample clock minimum-offset behavior and wrap; sequence gaps/wrap; oldest-drop queues and public counters; bounded polling.

Two tests deliberately pin current limitations: already queued disabled-seat samples/RSSI survive a slot change, and same-mask records cannot establish frequency identity after SCAN acknowledgement. They describe the baseline and must not be mistaken for new timing-protocol acceptance criteria. New session/revision protocol tests can be added without changing the serial injection seam.

The fake serial queue has unlimited storage and instant writes; it does not emulate real baud, UART interrupts, scheduling jitter, hardware overflow or two-core races. Deterministic fake time is frozen during each poll. Passing host tests proves parser/control-flow expectations on these fixtures, not flight timing, USB/UART throughput or target hardware correctness. No new D/L/T or timing_core_v1 behavior is implemented.

## Timing-core diagnostic acceptance

Run `python build.py --source-root /path/to/fpvgate-alpha5-integrated --timing` to compile the real parser with C5_TIMING_CORE_V1=1 and run the unchanged445-check legacy suite followed by timing acceptance cases. Logs/source hashes go to build-timing/. Default invocation still runs only the legacy suite in build/.

The added public-API cases use exact status capability/session/interval fields, atomic outbound T configuration and matching acknowledgement,27-byte D and26-byte L records from the v1 contract. They check field offsets and clock conversion, canonical full/RH levels, both L flags, validation failures, duplicate/stale/gapped/wrapped sequences, FIFO overflow, threshold renegotiation, retry, reconnect, known-clock gating, CRC/fragmentation and timeout. No production methods are mocked or made public. The baseline main adds only an explicit return0 so it can be called as a named function; all original assertions remain intact.
