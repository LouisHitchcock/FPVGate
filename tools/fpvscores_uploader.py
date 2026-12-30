"""Local FPVScores uploader for FPVGate Event Director review exports.

Event Director > FPVScores preview downloads a reviewed file
(format "fpvgate-fpvscores-review"). This tool runs on the operator's
computer, never on the gate:

  template  write a mapping file to fill in: the FPVScores event UUID and one
            FPVScores pilot UUID per event pilot. Nothing is guessed from names.
  review    build the FPVScores "full_manual_import" document (the shape the
            FPVScores Sync RotorHazard plugin sends) and write it with its
            SHA-256 for review. Nothing is sent.
  upload    send one reviewed payload file once, after the operator types the
            start of its SHA-256. No automatic retry: a timeout or unclear
            reply is recorded as "ambiguous" and the same payload is refused
            until the operator has checked FPVScores and passes --retry-of.
  status    show the local attempt journal.

FPVScores Sync v3.0.1 sends full_manual_import with only the static header
"Authorization: rhconnect"; the event is chosen by fpvscores_event_uuid in
GlobalSettings. No organisation key or secret is needed, so none is asked for.
Treat the event UUID as private: it is all that is needed to write results.

Sending to api.fpvscores.com stays off (FPVSCORES_APPROVED) until FPVScores
confirms that FPVGate may use this action and whether a repeated import
replaces or duplicates the event's data. The "http" transport sends the same
request to a local or private test server only.
"""
from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fpvscores_rh as rh  # noqa: E402

EXPORT_FORMAT = "fpvgate-fpvscores-review"
FPVSCORES_API = "https://api.fpvscores.com"
API_VERSION = "1.0.1"
ACTION = "full_manual_import"
TIMEOUT_S = 120.0  # what FPVScores Sync uses for full_manual_import
USER_AGENT = "FPVGate-FPVScores-Uploader/1.0"
# Flip only after FPVScores confirms FPVGate may use full_manual_import and
# how a repeated import behaves. Until then real sends go to a local server only.
FPVSCORES_APPROVED = False
UNAPPROVED_REASON = ("Uploading to api.fpvscores.com is off until FPVScores confirms that FPVGate may use "
                     "full_manual_import and whether a repeated import replaces or duplicates the event's data. "
                     "Use 'review' to check the payload, or --transport http with a local test server.")
WIN_CONDITIONS = {"most_laps", "first_to", "fastest_lap", "fastest_consecutive"}
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
CONFIRM_CHARS = 12

EXIT_OK, EXIT_CANCELLED, EXIT_INPUT, EXIT_UNAVAILABLE, EXIT_REJECTED, EXIT_AMBIGUOUS, EXIT_REFUSED, EXIT_NOT_SENT = 0, 1, 2, 3, 4, 5, 6, 7


class InputError(ValueError):
    """The export, mapping, payload or journal is not usable."""


class UploadUnavailable(RuntimeError):
    """The requested transport may not send anything."""


class UploadRefused(RuntimeError):
    """A previous attempt makes sending this payload unsafe without operator action."""


# ---- export and mapping -------------------------------------------------------------------

def _int(value, what, minimum=0):
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise InputError(f"{what} must be an integer >= {minimum}")
    return value


def load_json(path) -> dict:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise InputError(f"cannot read {path}: {error}") from error
    if not isinstance(data, dict):
        raise InputError(f"{path} must hold a JSON object")
    return data


def validate_export(data: dict) -> dict:
    if data.get("format") != EXPORT_FORMAT or data.get("schemaVersion") != 1:
        raise InputError(f"not an FPVGate FPVScores review export ({EXPORT_FORMAT} v1)")
    if not isinstance(data.get("gateId"), str) or not data["gateId"]:
        raise InputError("export has no gateId")
    heats = data.get("heats")
    if not isinstance(heats, list) or not heats:
        raise InputError("export has no heats")
    roster = {p.get("eventPilotId") for p in data.get("pilots") or []}
    seen_timestamps = set()
    for heat in heats:
        ts = _int(heat.get("timestamp"), "heat timestamp", 1)
        if ts in seen_timestamps:
            raise InputError(f"duplicate heat timestamp {ts}")
        seen_timestamps.add(ts)
        fmt = heat.get("format") or {}
        if fmt.get("win") not in WIN_CONDITIONS:
            raise InputError(f"heat {ts}: unknown win condition {fmt.get('win')!r}")
        pilots = heat.get("pilots")
        if not isinstance(pilots, list) or not pilots:
            raise InputError(f"heat {ts} has no pilots")
        positions = [p.get("position") for p in pilots]
        if positions != list(range(1, len(pilots) + 1)):
            raise InputError(f"heat {ts}: positions must be 1..{len(pilots)} in order")
        slots, ids = set(), set()
        for p in pilots:
            slot = _int(p.get("slot"), f"heat {ts} slot")
            pid = _int(p.get("eventPilotId"), f"heat {ts} eventPilotId", 1)
            if slot in slots or pid in ids:
                raise InputError(f"heat {ts}: duplicate slot or pilot")
            slots.add(slot)
            ids.add(pid)
            if pid not in roster:
                raise InputError(f"heat {ts}: pilot {pid} is not in the export's pilot list")
            laps = p.get("lapsMs")
            if not isinstance(laps, list):
                raise InputError(f"heat {ts}: lapsMs missing")
            for ms in laps:
                _int(ms, f"heat {ts} lap time")
    return data


def mapping_template(export: dict) -> dict:
    return {
        "fpvscoresEventUuid": "",
        "pilots": {str(p["eventPilotId"]): {"name": p.get("name", ""), "fpvscoresPilotUuid": ""}
                   for p in export["pilots"]},
    }


def validate_mapping(mapping: dict, export: dict) -> tuple[str, dict[int, str]]:
    event_uuid = mapping.get("fpvscoresEventUuid")
    if not isinstance(event_uuid, str) or not UUID_RE.match(event_uuid):
        raise InputError("fpvscoresEventUuid must be the FPVScores event UUID")
    entries = mapping.get("pilots")
    if not isinstance(entries, dict):
        raise InputError("mapping has no pilots object")
    raced = {p["eventPilotId"] for heat in export["heats"] for p in heat["pilots"]}
    known = {str(p["eventPilotId"]) for p in export["pilots"]}
    unknown = set(entries) - known
    if unknown:
        raise InputError(f"mapping names event pilots not in this export: {sorted(unknown)}")
    result: dict[int, str] = {}
    for pid in sorted(raced):
        entry = entries.get(str(pid))
        value = entry.get("fpvscoresPilotUuid") if isinstance(entry, dict) else entry
        if not isinstance(value, str) or not UUID_RE.match(value):
            raise InputError(f"event pilot {pid} has no FPVScores pilot UUID")
        result[pid] = value.lower()
    if len(set(result.values())) != len(result):
        raise InputError("two event pilots are mapped to the same FPVScores pilot UUID")
    return event_uuid.lower(), result


# ---- payload ----------------------------------------------------------------------------------

def canonical(payload: dict) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def payload_sha256(payload: dict) -> str:
    return hashlib.sha256(canonical(payload)).hexdigest()


def build_payload(export: dict, mapping: dict, **kw) -> tuple[dict, list[str]]:
    """The full_manual_import document and any warnings for the reviewer."""
    export = validate_export(export)
    event_uuid, pilots = validate_mapping(mapping, export)
    return rh.build_document(export, event_uuid, pilots, **kw)


def event_uuid_of(payload: dict) -> str:
    for option in payload.get("GlobalSettings") or []:
        if option.get("option_name") == "fpvscores_event_uuid":
            return option.get("option_value") or ""
    return ""


def check_payload(payload: dict) -> dict:
    """What FPVScores Sync checks before sending, plus that the event UUID is set."""
    if payload.get("import_settings") != "upload_FPVScores":
        raise InputError("not an FPVScores full_manual_import payload")
    if not UUID_RE.match(event_uuid_of(payload)):
        raise InputError("payload has no fpvscores_event_uuid")
    if [c for c in payload.get("RaceClass") or [] if c.get("format_id") in (None, "", 0, "0")]:
        raise InputError("a class has no race format")
    if [h for h in payload.get("Heat") or [] if h.get("class_id") in (None, "", 0, "0")]:
        raise InputError("a heat has no class")
    return payload


def render_review(payload: dict, warnings: list[str] = ()) -> str:
    results = payload["FPVScores_results"]
    callsigns = {p["id"]: p["callsign"] for p in payload["Pilot"]}
    lines = [f"FPVScores event UUID: {event_uuid_of(payload)}  (action {ACTION})", "Pilots:"]
    lines += [f"  {p['id']:>4}  {p['callsign'] or '?':<24} -> {p['fpvs_uuid']}" for p in payload["Pilot"]]
    for race_class in payload["RaceClass"]:
        lines.append(f"Class {race_class['id']}: {race_class['name']} ({race_class['description']})")
        for heat_id in results["heats_by_class"].get(str(race_class["id"]), []):
            heat = results["heats"][str(heat_id)]
            lines.append(f"  Heat {heat_id}: {heat['displayname']}")
            for rnd in heat["rounds"]:
                board = rnd["leaderboard"]
                lines.append(f"    Round {rnd['id']} at {rnd['start_time_formatted']} ranked {board['meta']['primary_leaderboard']}")
                lines += [f"      {r['position'] or '-'}. {r['callsign']} laps {r['laps']} total {r['total_time']} fastest {r['fastest_lap']}"
                          for r in board[board["meta"]["primary_leaderboard"]]]
        board = race_class["results"]
        if board:
            lines.append("  Class standings:")
            lines += [f"    {r['position'] or '-'}. {callsigns.get(r['pilot_id'], r['callsign'])} laps {r['laps']} total {r['total_time']}"
                      for r in board[board["meta"]["primary_leaderboard"]]]
    if warnings:
        lines.append("Check before uploading:")
        lines += [f"  ! {w}" for w in warnings]
    lines.append(f"Payload SHA-256: {payload_sha256(payload)}")
    return "\n".join(lines)


# ---- transports and outcomes --------------------------------------------------------------------

class TransportTimeout(Exception):
    """No reply within the timeout after the request may have been sent."""


class TransportNotSent(Exception):
    """The request provably never left (e.g. DNS failure, connection refused)."""


@dataclass
class Reply:
    status: int
    body: str = ""


@dataclass
class Outcome:
    status: str            # accepted | rejected | ambiguous | not_sent | cancelled
    detail: str
    http_status: Optional[int] = None


def is_local(url: str) -> bool:
    host = urllib.parse.urlsplit(url).hostname or ""
    if host == "localhost":
        return True
    try:
        addresses = {ipaddress.ip_address(host)}
    except ValueError:
        try:
            addresses = {ipaddress.ip_address(info[4][0]) for info in socket.getaddrinfo(host, None)}
        except OSError:
            return False
    return all(a.is_private or a.is_loopback or a.is_link_local for a in addresses)


class HttpTransport:
    """POST the payload the way FPVScores Sync sends full_manual_import."""

    def __init__(self, base_url: str = FPVSCORES_API, opener=None):
        self.base_url = base_url.rstrip("/")
        self.name = "fpvscores" if self.base_url == FPVSCORES_API else "http"
        self.url = f"{self.base_url}/rh/{API_VERSION}/?action={ACTION}"
        self._opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def check_allowed(self) -> None:
        if self.name == "fpvscores":
            if not FPVSCORES_APPROVED:
                raise UploadUnavailable(UNAPPROVED_REASON)
        elif not is_local(self.base_url):
            raise UploadUnavailable(f"{self.base_url} is not a local or private test server")

    def send(self, body: bytes, timeout_s: float) -> Reply:
        self.check_allowed()
        request = urllib.request.Request(self.url, data=body, method="POST", headers={
            "Authorization": "rhconnect", "Accept": "application/json",
            "Content-Type": "application/json", "User-Agent": USER_AGENT})
        try:
            with self._opener.open(request, timeout=timeout_s) as response:
                return Reply(response.status, response.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as error:
            return Reply(error.code, error.read().decode("utf-8", "replace"))
        except urllib.error.URLError as error:
            reason = error.reason
            if isinstance(reason, (socket.gaierror, ConnectionRefusedError)):
                raise TransportNotSent(str(reason)) from error
            if isinstance(reason, (socket.timeout, TimeoutError)):
                raise TransportTimeout(str(reason)) from error
            raise
        except (socket.timeout, TimeoutError) as error:
            raise TransportTimeout(str(error) or "timed out") from error


@dataclass
class MockTransport:
    """Scripted transport for tests and bench runs. Never opens a socket.

    `script` items are Reply objects or exceptions to raise, consumed one per send.
    """

    script: list
    name: str = "mock"
    calls: list = field(default_factory=list)

    def check_allowed(self) -> None:
        pass

    def send(self, body: bytes, timeout_s: float) -> Reply:
        self.calls.append({"sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body), "timeout_s": timeout_s})
        if not self.script:
            raise AssertionError("mock transport called more often than scripted")
        step = self.script.pop(0)
        if isinstance(step, BaseException):
            raise step
        return step


# Reply bodies follow the shapes the v3.0.1 plugin reads ("message", "status", "success").
MOCKS = {
    "mock-accept": lambda: MockTransport([Reply(200, '{"message":"Mock: event imported"}')]),
    "mock-reject": lambda: MockTransport([Reply(403, '{"status":"error","message":"Mock: not authorised"}')]),
    "mock-app-error": lambda: MockTransport([Reply(200, '[{"status":"error","message":"Mock: event not found"}]')]),
    "mock-timeout": lambda: MockTransport([TransportTimeout("no reply after 120 s")]),
    "mock-5xx": lambda: MockTransport([Reply(502, "Bad Gateway")]),
    "mock-unclear": lambda: MockTransport([Reply(200, "<html>OK</html>")]),
    "mock-not-sent": lambda: MockTransport([TransportNotSent("connection refused")]),
}


def fpvscores_ack(body: str) -> Optional[bool]:
    """The v3.0.1 plugin's reading of a reply body: True success, False error, None unreadable."""
    try:
        data = json.loads(body)
    except ValueError:
        return None
    if isinstance(data, list) and data:
        data = data[0]
    if not isinstance(data, dict):
        return None
    if data.get("status") == "error" or data.get("success") is False:
        return False
    return True if "message" in data else None


def classify(reply: Reply) -> Outcome:
    if 200 <= reply.status < 300:
        ack = fpvscores_ack(reply.body)
        if ack is True:
            return Outcome("accepted", "server acknowledged the import", reply.status)
        if ack is False:
            return Outcome("rejected", f"server reported an error: {reply.body[:200]}", reply.status)
        return Outcome("ambiguous", "2xx reply without a recognised acknowledgement", reply.status)
    if reply.status in (408, 425, 429) or reply.status >= 500:
        return Outcome("ambiguous", f"HTTP {reply.status}: the server may have processed part of the import", reply.status)
    if 400 <= reply.status < 500:
        return Outcome("rejected", f"HTTP {reply.status}: {reply.body[:200]}", reply.status)
    return Outcome("ambiguous", f"unexpected HTTP {reply.status}", reply.status)


# ---- journal ---------------------------------------------------------------------------------------

class Journal:
    """Append-only JSON lines record of attempts. Holds hashes and outcomes only."""

    def __init__(self, path):
        self.path = Path(path)

    def entries(self) -> list[dict]:
        if not self.path.exists():
            return []
        out = []
        for n, line in enumerate(self.path.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip():
                try:
                    out.append(json.loads(line))
                except ValueError as error:
                    raise InputError(f"journal line {n} is damaged: {error}") from error
        return out

    def append(self, entry: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, sort_keys=True) + "\n")
            f.flush()

    def attempts(self, sha: str) -> list[dict]:
        """Latest state per attempt for this payload. An attempt with no outcome is ambiguous."""
        latest: dict[str, dict] = {}
        for e in self.entries():
            if e.get("payloadSha256") == sha:
                latest[e["attemptId"]] = e
        out = []
        for e in latest.values():
            if e.get("status") == "sending":
                e = {**e, "status": "ambiguous", "detail": "attempt started but no outcome was recorded"}
            out.append(e)
        return sorted(out, key=lambda e: e.get("time", ""))


def upload(payload: dict, transport, journal: Journal, confirm: Callable[[str], str],
           retry_of: Optional[str] = None, timeout_s: float = TIMEOUT_S,
           clock: Callable[[], float] = time.time) -> Outcome:
    """Send `payload` at most once. Raises UploadUnavailable/UploadRefused before sending."""
    check_payload(payload)
    transport.check_allowed()
    sha = payload_sha256(payload)
    previous = journal.attempts(sha)
    if any(a["status"] == "accepted" for a in previous):
        raise UploadRefused("this payload was already accepted; nothing to do")
    unresolved = [a for a in previous if a["status"] == "ambiguous"]
    if unresolved:
        last = unresolved[-1]
        if retry_of != last["attemptId"]:
            raise UploadRefused(
                f"attempt {last['attemptId']} has an ambiguous outcome ({last.get('detail', '')}). "
                f"Check the event on FPVScores first. If the results are not there, re-run with --retry-of {last['attemptId']}.")
    elif retry_of is not None:
        raise UploadRefused(f"--retry-of {retry_of} does not name an unresolved attempt for this payload")

    event_uuid = event_uuid_of(payload)
    expected = sha[:CONFIRM_CHARS]
    prompt = (f"Send this payload to {transport.name} for FPVScores event {event_uuid}?\n"
              + ("This is a retry: you confirm the earlier attempt's results are NOT on FPVScores.\n" if retry_of else "")
              + f"Type the first {CONFIRM_CHARS} characters of the payload SHA-256 to send once: ")
    if confirm(prompt).strip().lower() != expected:
        return Outcome("cancelled", "operator did not confirm; nothing was sent")

    attempt = uuid.uuid4().hex[:12]
    stamp = lambda: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(clock()))
    base = {"attemptId": attempt, "payloadSha256": sha, "transport": transport.name,
            "fpvscoresEventUuid": event_uuid, "retryOf": retry_of}
    journal.append({**base, "time": stamp(), "status": "sending"})
    try:
        outcome = classify(transport.send(canonical(payload), timeout_s))
    except TransportNotSent as error:
        outcome = Outcome("not_sent", f"request was not sent: {error}")
    except TransportTimeout as error:
        outcome = Outcome("ambiguous", f"timeout: {error}")
    except Exception as error:  # connection reset mid-request etc.: the server may have it
        outcome = Outcome("ambiguous", f"{type(error).__name__}: {error}")
    journal.append({**base, "time": stamp(), "status": outcome.status, "detail": outcome.detail,
                    "httpStatus": outcome.http_status})
    outcome.detail = f"[attempt {attempt}] {outcome.detail}"
    return outcome


# ---- command line --------------------------------------------------------------------------------

def make_transport(args):
    if args.transport in MOCKS:
        return MOCKS[args.transport]()
    if args.transport == "http":
        if not args.endpoint:
            raise InputError("--transport http needs --endpoint (a local or private test server)")
        transport = HttpTransport(args.endpoint)
        if transport.name == "fpvscores":
            raise InputError("use --transport fpvscores for api.fpvscores.com")
        return transport
    return HttpTransport()


def main(argv=None, *, stdin_reader: Callable[[str], str] = input, out=sys.stdout) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    t = sub.add_parser("template", help="write a mapping file to fill in")
    t.add_argument("export")
    t.add_argument("--out", required=True)
    r = sub.add_parser("review", help="build and write the payload for review; sends nothing")
    r.add_argument("export")
    r.add_argument("--mapping", required=True)
    r.add_argument("--out", required=True)
    u = sub.add_parser("upload", help="send one reviewed payload file once")
    u.add_argument("payload", help="the file written by 'review'")
    u.add_argument("--transport", required=True, choices=["fpvscores", "http", *MOCKS])
    u.add_argument("--endpoint", help="base URL of a local test server, for --transport http")
    u.add_argument("--journal", required=True)
    u.add_argument("--retry-of", default=None)
    u.add_argument("--timeout", type=float, default=TIMEOUT_S)
    s = sub.add_parser("status", help="show the attempt journal")
    s.add_argument("--journal", required=True)
    args = parser.parse_args(argv)

    try:
        if args.command == "template":
            export = validate_export(load_json(args.export))
            Path(args.out).write_text(json.dumps(mapping_template(export), indent=2) + "\n", encoding="utf-8")
            print(f"Wrote {args.out}. Fill in the FPVScores event UUID and each pilot's FPVScores UUID.", file=out)
            return EXIT_OK
        if args.command == "status":
            for e in Journal(args.journal).entries():
                print(f"{e['time']} {e['attemptId']} {e['status']:<9} {e['payloadSha256'][:12]} {e.get('detail', '')}", file=out)
            return EXIT_OK
        if args.command == "review":
            payload, warnings = build_payload(load_json(args.export), load_json(args.mapping))
            check_payload(payload)
            Path(args.out).write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(render_review(payload, warnings), file=out)
            print(f"Wrote {args.out}. Nothing was sent. Upload this exact file after review.", file=out)
            return EXIT_OK
        payload = check_payload(load_json(args.payload))
        transport = make_transport(args)
        transport.check_allowed()
        print(render_review(payload), file=out)
        outcome = upload(payload, transport, Journal(args.journal), stdin_reader,
                         retry_of=args.retry_of, timeout_s=args.timeout)
        print(f"Outcome: {outcome.status} - {outcome.detail}", file=out)
        if outcome.status == "ambiguous":
            print("Do not re-send blindly. Check the event on FPVScores; re-run with --retry-of only if the results are missing.", file=out)
        return {"accepted": EXIT_OK, "rejected": EXIT_REJECTED, "ambiguous": EXIT_AMBIGUOUS,
                "cancelled": EXIT_CANCELLED, "not_sent": EXIT_NOT_SENT}[outcome.status]
    except InputError as error:
        print(f"Input error: {error}", file=out)
        return EXIT_INPUT
    except UploadUnavailable as error:
        print(f"Upload unavailable: {error}", file=out)
        return EXIT_UNAVAILABLE
    except UploadRefused as error:
        print(f"Refused: {error}", file=out)
        return EXIT_REFUSED


if __name__ == "__main__":
    sys.exit(main())
