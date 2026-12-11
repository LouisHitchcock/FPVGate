"""Bench routine for the FPVScores review export and local uploader.

Nothing here contacts FPVScores. Gate checks are read-only GETs to a private
or local address; upload scenarios use the uploader's mock transports.
See .dev/FPVSCORES_BENCH.md for the operator steps.

  gate    --host H [--prefix P]           fresh test event exists, every heat confirmed, race idle
  export  EXPORT --host H                 re-join the downloaded export to the gate by timestamp
                                          and slot and re-rank it independently
  mock    EXPORT --mapping M --workdir D  payload review, error outcomes and an explicit retry
  synth   --workdir D                     write a synthetic export and mapping (fake UUIDs) for
                                          an offline run of `mock`
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import socket
import sys
import time
import urllib.parse
import urllib.request
from functools import cmp_to_key
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fpvscores_uploader as up  # noqa: E402



class BenchFailure(AssertionError):
    pass


def check(condition, message):
    if not condition:
        raise BenchFailure(message)


# ---- gate access (read-only, local only) ---------------------------------------------------------

def local_base(host: str) -> str:
    name = host.split("//")[-1].split("/")[0]
    bare = name.rsplit(":", 1)[0] if name.count(":") == 1 else name
    if bare != "localhost" and not bare.endswith(".local"):
        try:
            addresses = {ipaddress.ip_address(bare)}
        except ValueError:
            addresses = {ipaddress.ip_address(info[4][0]) for info in socket.getaddrinfo(bare, 80)}
        check(all(a.is_private or a.is_loopback or a.is_link_local for a in addresses),
              f"{host} is not a private/local address; the bench only reads a gate on the local network")
    return f"http://{name}"


def get_json(base: str, path: str, timeout: float = 5.0):
    req = urllib.request.Request(base + path, method="GET", headers={"Cache-Control": "no-store"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def history_by_timestamp(base: str, wanted: set[int]) -> dict[int, dict]:
    found, pending = {}, set(wanted)
    before = max(pending) + 1
    while pending:
        page = get_json(base, f"/api/v1/race-results?before={before}")
        for race in page.get("races", []):
            if race["timestamp"] in pending:
                pending.discard(race["timestamp"])
                found[race["timestamp"]] = race
        if not page.get("hasMore") or page.get("nextBefore", before) >= before:
            break
        before = page["nextBefore"]
    check(not pending, f"saved races missing from Race History: {sorted(pending)}")
    return found


# ---- independent ranking oracle ------------------------------------------------------------------

def metrics(laps: list[int], max_laps: int) -> dict:
    valid = laps[1:]
    best3 = None
    if len(valid) >= 3:
        best3 = min(sum(valid[i:i + 3]) for i in range(len(valid) - 2))
    count = len(valid)
    return {"lapCount": count, "totalMs": sum(laps),
            "toTargetMs": sum(laps[:max_laps + 1]) if max_laps > 0 and count >= max_laps else None,
            "bestLapMs": min(valid) if valid else None, "best3Ms": best3}


def rank(rows: list[dict], win: str) -> list[dict]:
    def asc(a, b):
        if a is None:
            return 0 if b is None else 1
        return -1 if b is None else (a > b) - (a < b)

    def by_laps(a, b):
        return (b["lapCount"] - a["lapCount"]) or ((a["totalMs"] > b["totalMs"]) - (a["totalMs"] < b["totalMs"]))

    key = {"first_to": "toTargetMs", "fastest_lap": "bestLapMs", "fastest_consecutive": "best3Ms"}.get(win)
    cmp = (lambda a, b: asc(a[key], b[key]) or by_laps(a, b)) if key else by_laps
    return sorted(rows, key=cmp_to_key(cmp))   # stable, like Array.prototype.sort


# ---- steps -------------------------------------------------------------------------------------------

def step_gate(base: str, prefix: str) -> dict:
    info = get_json(base, "/api/v1/info")
    event = get_json(base, "/api/event")
    check(str(event.get("name", "")).startswith(prefix), f"event name must start with {prefix!r} (fresh test event)")
    races = event.get("races") or []
    check(races, "the test event has no recorded heats; run and confirm a race first")
    check(not (event.get("schedule") or {}).get("reviewRaceId"), "a heat is still awaiting review; confirm it in Event")
    state = (info.get("race") or {}).get("state")
    check(state in ("idle", "finished"), f"race state is {state!r}; stop the race first")
    history_by_timestamp(base, {r["timestamp"] for r in races})
    return {"gateId": info.get("gateId"), "event": event.get("name"), "heats": len(races), "raceState": state}


def step_export(export_path: str, base: str) -> dict:
    export = up.validate_export(up.load_json(export_path))
    info = get_json(base, "/api/v1/info")
    check(info.get("gateId") == export["gateId"], "export came from a different gate")
    event = get_json(base, "/api/event")
    races = {r["timestamp"]: r for r in event.get("races") or []}
    saved = history_by_timestamp(base, {h["timestamp"] for h in export["heats"]})
    for heat in export["heats"]:
        ts = heat["timestamp"]
        check(ts in races, f"heat {ts} is not in the gate's event")
        check(races[ts]["id"] == heat["eventRaceId"], f"heat {ts}: event race id differs")
        result_slots = {r["slot"]: r["pilotId"] for r in races[ts]["results"]}
        order = list(result_slots)
        rows = []
        for p in heat["pilots"]:
            check(result_slots.get(p["slot"]) == p["eventPilotId"], f"heat {ts}: slot {p['slot']} is not pilot {p['eventPilotId']}")
            runs = [r for r in saved[ts]["runs"] if r.get("slot") == p["slot"]]
            check(len(runs) == 1, f"heat {ts}: slot {p['slot']} does not map to exactly one saved run")
            laps = [] if runs[0]["gate1Ms"] is None else [runs[0]["gate1Ms"], *runs[0]["lapTimesMs"]]
            check(laps == p["lapsMs"], f"heat {ts}: slot {p['slot']} laps differ from Race History")
            m = metrics(laps, heat["format"]["maxLaps"])
            for k, v in m.items():
                check(p.get(k) == v, f"heat {ts}: slot {p['slot']} {k} {p.get(k)} != {v}")
            rows.append({**m, "eventPilotId": p["eventPilotId"], "_order": order.index(p["slot"])})
        # Event result order is the tie-breaker (stable sort over results order).
        rows.sort(key=lambda r: r["_order"])
        expected = [r["eventPilotId"] for r in rank(rows, heat["format"]["win"])]
        check([p["eventPilotId"] for p in heat["pilots"]] == expected, f"heat {ts}: ranking differs from oracle {expected}")
    return {"heats": len(export["heats"]), "gateId": export["gateId"], "exportSha256": up.payload_sha256(export)}


def step_mock(export_path: str, mapping_path: str, workdir: Path) -> dict:
    workdir.mkdir(parents=True, exist_ok=True)
    payload, warnings = up.build_payload(up.load_json(export_path), up.load_json(mapping_path))
    up.check_payload(payload)
    sha = up.payload_sha256(payload)
    (workdir / "candidate-payload.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (workdir / "review.txt").write_text(up.render_review(payload, warnings) + "\n", encoding="utf-8")
    typed = lambda _prompt: sha[:up.CONFIRM_CHARS]
    results = {}

    def scenario(name, transports, fn):
        journal = up.Journal(workdir / f"journal-{name}.jsonl")
        if journal.path.exists():
            journal.path.unlink()
        results[name] = fn(journal, transports)

    def real_unavailable(journal, _):
        try:
            up.upload(payload, up.HttpTransport(), journal, typed)
        except up.UploadUnavailable as e:
            check(not journal.entries(), "refused upload was journalled as sent")
            return {"status": "unavailable", "detail": str(e)}
        raise BenchFailure("real transport did not refuse")

    def cancelled(journal, _):
        t = up.MOCKS["mock-accept"]()
        out = up.upload(payload, t, journal, lambda _p: "no")
        check(out.status == "cancelled" and not t.calls, "unconfirmed upload was sent")
        return {"status": out.status, "sends": len(t.calls)}

    def single(name):
        def run(journal, _):
            t = up.MOCKS[name]()
            out = up.upload(payload, t, journal, typed)
            check(len(t.calls) == 1, f"{name}: sent {len(t.calls)} times")
            return {"status": out.status, "http": out.http_status, "sends": len(t.calls), "detail": out.detail}
        return run

    def timeout_then_retry(journal, _):
        first = up.MOCKS["mock-timeout"]()
        out = up.upload(payload, first, journal, typed)
        check(out.status == "ambiguous", "timeout was not ambiguous")
        attempt = journal.attempts(sha)[-1]["attemptId"]
        second = up.MOCKS["mock-accept"]()
        try:
            up.upload(payload, second, journal, typed)
            raise BenchFailure("blind re-send after ambiguous outcome was allowed")
        except up.UploadRefused:
            pass
        check(not second.calls, "refused re-send still reached the transport")
        retry = up.upload(payload, second, journal, typed, retry_of=attempt)
        check(retry.status == "accepted" and len(second.calls) == 1, "explicit retry did not send exactly once")
        try:
            up.upload(payload, up.MOCKS["mock-accept"](), journal, typed)
            raise BenchFailure("accepted payload was sent again")
        except up.UploadRefused:
            pass
        return {"first": out.status, "blindResend": "refused", "explicitRetry": retry.status, "afterAccepted": "refused",
                "journal": [e["status"] for e in journal.entries()]}

    scenario("real-transport", None, real_unavailable)
    scenario("operator-declines", None, cancelled)
    expected = {"mock-accept": "accepted", "mock-reject": "rejected", "mock-app-error": "rejected",
                "mock-5xx": "ambiguous", "mock-unclear": "ambiguous", "mock-not-sent": "not_sent"}
    for name in expected:
        scenario(name, None, single(name))
    scenario("timeout-then-explicit-retry", None, timeout_then_retry)
    for name, status in expected.items():
        check(results[name]["status"] == status, f"{name}: expected {status}, got {results[name]['status']}")
    return {"payloadSha256": sha, "scenarios": results}


def synth(workdir: Path) -> tuple[Path, Path]:
    workdir.mkdir(parents=True, exist_ok=True)
    rows = [(2, 1, "Bea", [1200, 8000, 8000, 8000]), (1, 0, "Ann", [1400, 9000, 9000])]
    heat_pilots = []
    for pos, (pid, slot, name, laps) in enumerate(rows, 1):
        heat_pilots.append({"position": pos, "eventPilotId": pid, "slot": slot, "name": name, "historyCallsign": name,
                            "frequencyMhz": [5658, 5695][slot], "lapsMs": laps, **metrics(laps, 3), "result": ""})
    export = {"format": up.EXPORT_FORMAT, "schemaVersion": 1, "gateId": "synthetic", "eventName": "FPVScores bench (synthetic)",
              "eventRevision": 1, "preparedAt": "1970-01-01T00:00:00.000Z",
              "pilots": [{"eventPilotId": 1, "name": "Ann"}, {"eventPilotId": 2, "name": "Bea"}],
              "heats": [{"eventRaceId": 20, "timestamp": 1796169600, "label": "Heat 1", "step": 0, "group": "Group A",
                         "groupId": 3, "changedSinceConfirm": False,
                         "format": {"name": "3 laps", "win": "first_to", "maxLaps": 3, "timeLimitS": 0}, "pilots": heat_pilots}]}
    mapping = {"fpvscoresEventUuid": "00000000-0000-4000-8000-00000000e7e7",
               "pilots": {"1": {"name": "Ann", "fpvscoresPilotUuid": "00000000-0000-4000-8000-000000000001"},
                          "2": {"name": "Bea", "fpvscoresPilotUuid": "00000000-0000-4000-8000-000000000002"}}}
    e, m = workdir / "synthetic-export.json", workdir / "synthetic-mapping.json"
    e.write_text(json.dumps(export, indent=2) + "\n", encoding="utf-8")
    m.write_text(json.dumps(mapping, indent=2) + "\n", encoding="utf-8")
    return e, m


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    g = sub.add_parser("gate"); g.add_argument("--host", required=True); g.add_argument("--prefix", default="FPVScores bench")
    e = sub.add_parser("export"); e.add_argument("export"); e.add_argument("--host", required=True)
    m = sub.add_parser("mock"); m.add_argument("export"); m.add_argument("--mapping", required=True); m.add_argument("--workdir", required=True)
    s = sub.add_parser("synth"); s.add_argument("--workdir", required=True)
    args = parser.parse_args(argv)
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:
        if args.command == "gate":
            result = step_gate(local_base(args.host), args.prefix)
        elif args.command == "export":
            result = step_export(args.export, local_base(args.host))
        elif args.command == "mock":
            result = step_mock(args.export, args.mapping, Path(args.workdir))
            (Path(args.workdir) / "bench-report.json").write_text(json.dumps({"started": started, **result}, indent=2) + "\n", encoding="utf-8")
        else:
            ex, mp = synth(Path(args.workdir))
            result = {"export": str(ex), "mapping": str(mp)}
    except (BenchFailure, up.InputError) as error:
        print(f"FAIL {args.command}: {error}")
        return 1
    print(f"PASS {args.command}: {json.dumps(result, indent=2)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
