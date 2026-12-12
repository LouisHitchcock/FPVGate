# FPVGate development instructions

FPVGate is the ESP32-S3 race timer and embedded browser UI. See [architecture](docs/ARCHITECTURE.md), [development](docs/DEVELOPMENT.md) and [contributing](CONTRIBUTING.md).

- Use public GitHub `main` for contributor PRs. Keep changes focused and record actual validation and any needed bench work.
- Firmware entry point is `src/main.cpp`. Target INI files and `lib/CONFIG` define board features and pins. Select the environment explicitly. `python -m platformio run -e ESP32S3` builds firmware and `python -m platformio run -e ESP32S3 -t buildfs` builds its matching LittleFS image.
- Run `npm install --prefix tests` and `npm test --prefix tests -- --runInBand` for frontend and host checks. The suite includes C++ compilation. See the development guide for native and Python commands and toolchain details.
- Edit the uncompressed sources under `data/`. Gzip output and dependency patches are staged by PlatformIO. Keep changes to dependencies in the target files or build hooks. Use existing locale keys and add English strings with appropriate fallback checks.
- Keep C5 sample ingress and crossing detection clear of slow I/O. Preserve sample-time clock mapping, queue bounds, cross-task SSE locking, and gate-owned race persistence. Keep memory constrained on boards without PSRAM. Review EEPROM migrations, board-specific features and old UART clients when changing formats.
- Preserve HTTP, WebSocket/SSE timing APIs, C5 UART and release image compatibility. Update docs and fixtures for behaviour changes. Compiling and running host tests still leaves physical timing, RF, SD and board networking to verify on hardware.
