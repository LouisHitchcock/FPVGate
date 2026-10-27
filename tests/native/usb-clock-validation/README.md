# Real RH USB clock/history validation

Requires a Python environment with RotorHazard client dependencies (gevent/pyserial), C++17 g++ and Node.js. No COM port, running server, RF device or network is used.

```sh
python build.py --c5-root /path/to/C5-source --s3-root /path/to/S3-source --rh-root /path/to/RotorHazard-4.4.0 --output-dir /path/to/evidence --anchor-max 254
```

The builder copies real portable rh_usb.cpp/.h, passcore.h, level_filter.h and the existing C5 native test bridge into an isolated output directory and compiles both default and C5_TIMING_CORE_V1 diagnostic executables. The C5 source root must also provide multipilot/test/test_rh_usb.py. --anchor-max is the expected history-anchor maximum for assertions, not a source transformation or firmware setting. Use255 only to reproduce pre-cap diagnostic behavior; current default is254.

The replay extends tools/rh_usb_poll_diagnostics.py with optional phases/thresholds/evidence capture. Original callers and the original1.3ms regression assertions remain valid. The validation explicitly invokes the unchanged original test_integer_ages_can_exceed_one_ms_even_without_io_delay assertion method against its default real-client result, without invoking that test class's fixed-path setup or claiming its full suite ran.

The real RH SerialNode/RHInterface process simulated endpoint replies and generate actual history. The real marshal.js RHMarshal.processRXData method runs unchanged under Node vm with only UI race/settings supplied; no server or DOM is constructed. Its results are checked against the existing diagnostic recalculation helper. The optional first-read clock adapter remains a process-local experimental patch from the existing diagnostic; no installed client is edited. A stock second-read-clock diagnostic case is included.

Four phase vectors vary submillisecond timing of reads at1500/1900/2050/2450ms; both zero and variable simulated I/O delays are tested. Enter125/peak125 and Enter254/peak254 use gradual profiles and the same strict <=1ms plus exact-count criterion. Final packet evidence verifies counter, point peak and equal ages in the same snapshot. Enter254 remains an explicit failing guard; the tool exits nonzero rather than skipping/reclassifying it.

Outputs: per-mode compile.log, tests.log, source-sha256.json, evidence.json (raw pairs, histories, live passes and actual Marshal results) and original-regression.json. This is deterministic native/serial replay, not physical USB latency or RF accuracy evidence. No production source is rewritten to make a test pass.
