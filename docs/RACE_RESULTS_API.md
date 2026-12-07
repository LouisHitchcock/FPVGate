# Race results API

Use `GET /api/v1/race-results` on the gate to read saved results for
single-pilot and multi-pilot races. The API returns up to four races per
page, newest first. Follow `nextBefore` as an exclusive `before` query
parameter while `hasMore` is true. A malformed cursor returns HTTP 400.
If history is busy, the gate returns HTTP 503 with `Retry-After: 1`.

```json
{
  "schemaVersion": 1,
  "races": [{
    "timestamp": 1796169600,
    "name": "Heat 1",
    "trackName": "Club track",
    "runs": [{
      "name": "Pilot A",
      "callsign": "PilotA",
      "slot": 0,
      "frequencyMhz": 5658,
      "gate1Ms": 1400,
      "lapTimesMs": [8100, 7900]
    }]
  }],
  "hasMore": false,
  "nextBefore": 0,
  "total": 1
}
```

- `timestamp` is the saved race's Unix timestamp in seconds and its local
  history key. Scope it to the source gate in a collector. Marshal edits
  can change a saved result under the same key, so re-reading should
  update the collector's entry.
- `slot` is zero-based when available. `slot` and `frequencyMhz` are
  null when unknown. Names and callsigns may be empty on older or unnamed
  records.
- `gate1Ms` holds the first crossing's elapsed time or null if there
  were no crossings. `lapTimesMs` contains subsequent lap durations in
  order. Sum from Gate 1 to derive elapsed finish times if the target
  race format calls for it.
- Pagination reads the current saved history on each request. Newer races
  stay ahead of an older cursor. Start a fresh walk to pick up new races
  or re-read corrected results.

## FPVScores adapter

The [official FPVScores Sync exporter](https://github.com/FPVScores/FPVScores-Sync/blob/main/custom_plugins/fpvscores/fpvs_export.py)
packages pilots, heats, heat-node assignments, race classes, and
RotorHazard event results. Its sync workflow also uses an event UUID and
organization credentials. Confirm the supported ingestion contract with
FPVScores before implementing direct uploads.

An adapter can combine the saved runs from this API with the gate's
`GET /api/event` document. Event Director records the saved race timestamp
with the heat result and records the event pilot ID and slot on the result
rows. Join by timestamp and slot when available. The adapter still needs
FPVScores event and pilot mappings, format-specific rankings, and a way to
review and retry submissions. This API reads local saved results and has
no external sync or credential storage.
