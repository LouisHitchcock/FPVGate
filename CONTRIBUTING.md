# Contributing to FPVGate

We welcome pull requests from first-time and experienced contributors. You can help with documentation, browser behaviour, portable tests or firmware. Pick a [good first issue](https://github.com/LouisHitchcock/FPVGate/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), a [help wanted issue](https://github.com/LouisHitchcock/FPVGate/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22), or a small problem you can reproduce. Comment on an issue you’re taking so others can coordinate.

FPVGate owns the S3 timer, the embedded browser UI, race management and host-side C5 integration. Report receiver firmware, direct RotorHazard USB node and C5MK dashboard bugs in [FPVGateC5MK](https://github.com/LouisHitchcock/FPVGateC5MK/issues). For a link issue that crosses both, open one report with both firmware versions, the transport and where the symptoms first appear. Link any follow-up issue.

## Which changes can go straight to a PR?

Send focused bug fixes, documentation, small UI fixes, tests, minor performance changes and backwards-compatible improvements directly. Open an issue before substantial new features, architecture or timing algorithm changes, breaking APIs, protocol changes, new hardware targets, large dependencies or broad refactors. Early draft PRs are welcome when you want feedback on an approach or need help with validation.

## Set up a working copy

Fork the repository on GitHub. Replace `YOUR-GITHUB-NAME` with your account.

```sh
git clone https://github.com/YOUR-GITHUB-NAME/FPVGate.git
cd FPVGate
git remote add upstream https://github.com/LouisHitchcock/FPVGate.git
git fetch upstream
git switch -c fix/short-description upstream/main
```

Use a short branch name that describes the work. Prefixes such as `docs/` and `fix/` are useful. Keep commits focused and use subjects that describe the change.

Start with [Development](docs/DEVELOPMENT.md) for Python, PlatformIO, Node.js, target selection and wiring. PlatformIO installs the firmware dependencies for the selected target. From the root, a first compile without hardware is:

```sh
python -m pip install platformio==6.1.18
python -m platformio run -e ESP32S3
python -m platformio run -e ESP32S3 -t buildfs
```

Use the environment that matches your connected board for [flashing and serial monitoring](docs/DEVELOPMENT.md#building-from-source). Build application and LittleFS images from the same checkout. Edit the uncompressed files in `data/`. See [architecture](docs/ARCHITECTURE.md) and [repository layout](docs/REPOSITORY_LAYOUT.md) for the firmware modules, assets and tests.

## Code style, comments and documentation

- **Match nearby style:** Follow the conventions of the file you are editing and respect `.editorconfig`. Do not reformat untouched lines in a functional pull request.
- **Comments explain why, not what:** Add concise comments to explain why non-obvious code exists (hardware quirks, timing or ISR invariants, clock-domain assumptions, lock ordering, EEPROM or protocol compatibility). Avoid narrating obvious code or leaving commented-out dead code.
- **Plain, clean prose:** Do not use emojis or em dashes in code, comments or documentation. Use British English in newly written documentation.
- **Keep docs in sync:** Update the relevant guide and test fixtures in the same pull request when changing behaviour, HTTP/SSE/WebSocket routes, UART framing, build targets or user-facing UI. Link to existing guides rather than duplicating command lists.

## Validate and submit

1. Follow the style of nearby source and keep the change scoped. Update the current guide or contract if behaviour changes. Use locale keys for new user-visible text and verify fallback behaviour.
2. Run the relevant [hardware-free checks](docs/DEVELOPMENT.md#testing). Documentation, UI logic and portable code can all be reviewed without a board. For UI changes, include screenshots or describe keyboard/mobile checks as applicable.
3. For hardware testing, record board, receiver, firmware version or commit, and expected versus observed results. **Need a bench test?** Say so in the PR and describe one reproducible case, the equipment needed and what would count as a pass.
4. Push your branch to your fork and open a PR against GitHub `main` unless a maintainer names a different base. Link the issue, describe the change and list checks run and outstanding. Select **Create draft pull request** if it still needs feedback or testing.
5. Respond to review on the relevant thread. Push follow-up commits to the same branch, mention what changed and mark a draft ready when it’s ready for review.

[Report a bug or propose an enhancement](https://github.com/LouisHitchcock/FPVGate/issues/new/choose) with a short reproduction or use case. For a regression, include the last working version if known. For documentation, link the page and say where you got stuck. Remove credentials and identifying details from logs and screenshots. [Discord](https://discord.gg/XwammuWCCj) is available for informal questions and tester coordination. Record technical decisions and results in the GitHub issue or PR.

## AI-assisted contributions

AI-assisted work is welcome. Understand and review the changes yourself, validate the behaviour you can check, and take responsibility for the submission. Follow the existing architecture, keep the scope focused and justify dependency changes. Avoid unreviewed generated work, speculative fixes and automated bulk submissions. Document what you actually tested and where you need help.

Contributions are made under the repository’s [existing licence](LICENSE).
