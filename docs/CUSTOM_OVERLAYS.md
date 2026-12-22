# Custom overlays

You can upload your own overlay pages for OBS and serve them from the gate. Each overlay is stored on the gate's SD card. It runs on the gate, so it can read the race without any CORS or network setup.

## Uploading

1. Open **Configuration > Streaming & overlays > Custom overlays**.
2. Enter a name, or leave it blank and choose a folder; the folder's name is used.
3. Choose **Choose folder** to upload a whole folder, or **Choose files** to pick individual files.
4. Copy the overlay's URL into an OBS Browser Source (usually 1920 x 1080).

To change an overlay, press **Update** on its card and choose the changed files. Files with the same name replace the old ones. Uploads and deletes are refused while a race is running, so the SD card is not written during a race.

## Folder layout

```
/overlays/<name>/index.html   the page, required
/overlays/<name>/style.css    anything else it uses, linked with relative paths
/overlays/<name>/logo.png
```

The page is served at `http://<gate>/custom/<name>/`, and its other files at `/custom/<name>/<file>`.

- Files sit directly in the overlay folder. When you upload a folder that has subfolders, their files are flattened into it, so link them by name only (`logo.png`, not `img/logo.png`).
- File names use letters, numbers, `.`, `-` and `_`, and start with a letter or number.
- Supported types: html, htm, css, js, mjs, json, png, jpg, jpeg, gif, webp, svg, woff, woff2, ttf, otf, mp3, wav, ogg, mp4, webm and txt. Other files are skipped.
- Limits: 1 MB per file, 40 files per overlay, 16 overlays.

Pages are sent with `Cache-Control: no-cache`. After an update, refresh the Browser Source in OBS to see the changes.

## Getting race data

Start from the starter overlay at `http://<gate>/overlay-starter.html`. Its source is commented; download it from the Custom overlays page and upload it as `index.html`. It uses:

| Source | What it gives |
| --- | --- |
| `GET /api/v1/info` | Pilots: `slots[]` with `name`, `color`, `frequencyMhz`, `enabled`, `racing`. |
| `GET /api/v1/race` | `state` (idle, countdown, running, finished), `elapsedMs`, `maxLaps`, `timeLimitS`, `groupName`, and `slots[]` with `laps` (ms), `bestLapMs`, `lastLapMs`. |
| `GET /events` | Server-sent events from the web interface. `c5Lap`, `lap` and `raceState` mean the race changed; `configUpdated` means pilots or settings changed. |

Fetch `/api/v1/race` again shortly after one of those events, rather than rebuilding state from the events. A slow poll (every few seconds) covers a missed event. See [FPVGATE_API_V1.md](FPVGATE_API_V1.md) for the full timing API. Do not use `/api/v1/events` in an overlay: opening it starts an external timing lease.

## Security

An overlay is served from the gate's own address, so it can do anything the web interface can, including starting races and changing settings. This is no more than any browser on the same network can do, but only upload overlays you trust.

## API

| Request | Meaning |
| --- | --- |
| `GET /api/overlays` | `{sd, maxFileBytes, maxFiles, maxCount, overlays:[{name, files[], bytes, index}]}`. `index` is true when the overlay has an `index.html`. |
| `POST /api/overlays?name=<name>&file=<file>` | Saves one file; the body is the raw file. Returns 400 for a bad name or type, 409 during a race or when a limit is reached, 413 when the file is empty or too large, 503 without an SD card. |
| `DELETE /api/overlays?name=<name>` | Deletes the overlay and all its files. Add `&file=<file>` to delete one file. |
| `GET /custom/<name>/<file>` | Serves a file. `/custom/<name>/` serves `index.html`. |

Overlay names follow the Event template rules: 1 to 40 letters, numbers, spaces, `-` or `_`.
