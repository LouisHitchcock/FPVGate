# Authoritative C5MultiPilot native acceptance

Run `python build.py --source-root /path/to/fpvgate-alpha5-integrated` with Python3 and C++17 g++ (override --compiler if needed). Build/logs stay under this folder's build/. The script copies real production c5multipilot.cpp/.h and c5timing.h unchanged, plus existing tests/native/stubs/{Arduino.h,config.h,c5link.h,freertos/semphr.h}.

Tests use the existing C5Link stub's public timingCapable/timingActive/session/timingRecords fields to inject typed D/L records. This unit seam is deliberately separate from the real-parser wire suite; it does not establish on-wire validation. The production C5MultiPilot owns all detector/history/race behavior under test.

Cases cover passStream outside races, exact current-level ingestion without a second EMA, raw M suppression/no duplicate pass or history reseeding, actual/held crossing flags, session reset and pending negotiation, Gate1/minimum-lap/manual rules, single-racer forwarding order, stop/clear, finished masks and bounded pass queue diagnostics. No real mutex concurrency, hardware or race server runs. No production changes or private-access macros are required.
