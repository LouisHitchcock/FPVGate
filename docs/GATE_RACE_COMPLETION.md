# C5 race completion on the gate

Shipped since FPVGate v1.9.0 on all six shipping boards. v1.9.1 adds Practice
Mode (no automatic history save; optional **Save Practice Session** via
`POST /api/c5/race/save`) and the **Discard & Reset** escape hatch
(`POST /api/c5/race/discard`) for a save that cannot complete. Physical
closed-browser and storage-failure testing is recorded per release.

## Behaviour

With the C5 receiver selected, the gate owns race start, stop and history saving.
`C5RaceControl` runs in `loop()`; HTTP/LCD callers queue commands and the C5 task
keeps receiving samples while history is written. Non-C5 race control keeps its
existing behaviour.

- The roster, identities, minimum lap, maximum laps, heat time and track metadata
  are captured at the start. Gate 1 is recorded but does not count towards max laps.
- Each racer finishes at their own lap limit and stops accumulating laps. The
  race ends when every racer has finished. Use a heat limit or manual Stop
  for a DNS/DNF.
- A scored race also stops when one pilot fills the 64-crossing recording
  capacity, including Gate 1 and discarded crossings. Practice rolls its
  lap buffer and can continue past that point. A start requesting more than
  63 real laps is rejected.
- A configured heat time starts the finish lap grace, when enabled. Each
  remaining racer's next qualifying lap finishes their race. The gate stops
  when everybody finishes or after a short drain for crossings whose peak
  was recorded before the cutoff. Zero disables the respective configured
  lap or time limit.
- A racer who has finished (lap limit reached, or their finish lap flown
  after the horn) is locked out: later crossings are ignored, so flying past
  the gate to a landing spot near it adds no laps while the others are still
  finishing. The lockout is applied before a lap is counted, sent to browsers
  or saved, for RF passes and manual laps alike. Discarding a finishing lap
  in the Marshal reopens that racer. Covered by `tests/native/race-control.cpp`.
- Automatic and manual stops save one history record with every racer's laps,
  including racers with no crossings. Legacy summary fields use the leader
  (most crossings, then lowest elapsed time). Stats and distance exclude Gate 1.
- The timer finalizes its RSSI capture before history attaches the sidecar.
  An entirely empty race creates no history record.
- Repeated stops do not create extra records. A failed save retains the race
  in memory, blocks Start/Clear, and can be retried with Stop. Power loss still
  loses an unsaved race; this is not a recovery journal.
- Browser lap/time auto-stops are disabled when the gate reports `gateManaged`.
  Reconnecting restores laps and the saved record ID without posting another
  race. Older browser tabs are also prevented from creating a duplicate through
  `/races/save` while the gate owns a current session.
- Browser speech and notes remain available with an open page. The gate also
  records Event results and loads the next heat; see
  [Event progression](GATE_EVENT_PROGRESSION.md).
- A failed save keeps the race in RAM and blocks Start/Clear. **Retry Save**
  re-runs it; **Discard & Reset** drops the unsaved laps and returns to idle
  (refused while a race is running or still busy).

## API

`POST /timer/start?timestamp=<unix-seconds>` queues a C5 start and returns HTTP 202.
The timestamp is optional for non-browser callers. Without a valid device clock,
IDs advance from existing history (or uptime for an empty history); those IDs are
unique but do not provide an accurate calendar date.

`POST /timer/stop` queues a stop or retries a failed save; repeated requests are
safe. `POST /timer/clearLaps` only accepts an idle, saved session.

`GET /api/c5/race` adds these fields to the existing laps/roster response:

| Field | Meaning |
|---|---|
| `gateManaged` | Gate owns this C5 race lifecycle and persistence |
| `running` | Race is running |
| `busy` | A command or stop/save is in progress |
| `timestamp` | Current session ID, zero before a start/after Clear |
| `savedTimestamp` | Successfully saved history ID, otherwise zero |
| `saveFailed` | Persistence failed; Stop retries, Start/Clear are blocked |
| `eventManaged` | Firmware supports gate-side Events; not an Event-mode switch |
| `eventFailed`, `error` | Event-specific save failure and diagnostic message |
| `stopReason` | `manual`, `maxLaps`, `heatTime`, `lapCapacity`, or empty |
| `finished` | Bitmask of racers who reached their lap limit |

Wait for `busy: false` and `running: false` before treating a stop as complete.

Saved races (`/races/download`, `/races/downloadOne`) include `heatMs`, the
heat time limit in milliseconds, and `graceMs`, the finish lap grace, when the
heat had a time limit; both are absent otherwise. Visual Marshal uses them to
draw the overtime marker. A browser-driven save (`POST /races/save`) can send
the same two fields. Races saved before v1.9.1-rc.3 do not have them.
A successful HTTP stop response acknowledges the command, not a completed save.

## Verification

Install test dependencies with `npm install --prefix tests`. Run the native
tests from the repository root in PowerShell with C++17 `g++` on PATH:

```powershell
./tests/native/build_race_control.ps1
./tests/native/build_event_director.ps1
npm test --prefix tests -- --runInBand
```

The native harness compiles the real C5 detector and race controller with stub
Arduino clocks, configuration, timer and history writer. It covers RF filtering
and minimum laps, Gate 1, one/eight racers, observer slots, finished-pilot caps,
frozen settings, heat limits including millis rollover, empty races, save failure
and retry, queued Stop and duplicate prevention. It does not exercise real SD
writes, FreeRTOS scheduling or power loss.

Frontend tests run the real page functions in a sandbox: reopening a finished
race, waiting for persistence, retry controls, duplicate stop notifications,
notes/Events and avoiding browser auto-stop/save for gate-managed races.

Before release, flash matching firmware **and filesystem** to the bench boards.
Start a C5 race, close every browser tab, finish all racers, then reconnect and
check exactly one history record with the expected laps and an accessible RSSI
trace. Repeat with a heat limit, a DNS racer, manual Stop, two open tabs and a
page reconnecting during a stop. Verify failed-write recovery on real storage
and run the existing device/load tests. Keep existing history backed up.

For the end-user flow see [Racing](USER_GUIDE.md#racing). For packaging and
matching app/filesystem requirements see [Release process](RELEASE_PROCESS.md).
