"""FPVScores uploader: RotorHazard-shaped full_manual_import, review, confirmation,
outcomes and no automatic retry.

Every socket connect except to 127.0.0.1 fails the test, so nothing can reach
FPVScores. The HTTP tests talk to a stub server on 127.0.0.1.
"""
import copy
import io
import json
import socket
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import fpvscores_rh as rh  # noqa: E402
import fpvscores_uploader as up  # noqa: E402

EVENT_UUID = "0f5b3c1e-1111-4a2b-8c3d-123456789abc"
UUID_ANN = "aaaaaaaa-0000-4000-8000-000000000001"
UUID_BEA = "bbbbbbbb-0000-4000-8000-000000000002"
UTC = lambda ts: datetime.fromtimestamp(ts, timezone.utc)


def pilot(pos, pid, slot, name, laps, freq):
    return {"position": pos, "eventPilotId": pid, "slot": slot, "name": name, "frequencyMhz": freq, "lapsMs": laps}


def export_doc():
    return {
        "format": "fpvgate-fpvscores-review", "schemaVersion": 1, "gateId": "a1b2c3", "eventName": "Bench",
        "eventRevision": 7, "preparedAt": "2026-12-10T12:00:00.000Z",
        "pilots": [{"eventPilotId": 1, "name": "Ann"}, {"eventPilotId": 2, "name": "Bea"}],
        "heats": [{
            "eventRaceId": 20, "timestamp": 1796169600, "label": "Heat 1", "step": 0, "group": "Group A", "groupId": 3,
            "changedSinceConfirm": False,
            "format": {"name": "3 laps", "win": "first_to", "maxLaps": 3, "timeLimitS": 0},
            "pilots": [pilot(1, 2, 1, "Bea", [1200, 8000, 8000, 8000], 5695),
                       pilot(2, 1, 0, "Ann", [1400, 9000, 9000], 5658)],
        }],
    }


def second_round(ts=1796170200):
    heat = copy.deepcopy(export_doc()["heats"][0])
    heat.update(eventRaceId=21, timestamp=ts, label="Heat 2", step=1)
    heat["pilots"] = [pilot(1, 1, 0, "Ann", [1300, 7000, 7500, 7000], 5658),
                      pilot(2, 2, 1, "Bea", [1500, 8500, 8500, 8500], 5695)]
    return heat


def mapping_doc():
    return {"fpvscoresEventUuid": EVENT_UUID,
            "pilots": {"1": {"name": "Ann", "fpvscoresPilotUuid": UUID_ANN}, "2": {"name": "Bea", "fpvscoresPilotUuid": UUID_BEA}}}


def build(export=None, mapping=None):
    return up.build_payload(export or export_doc(), mapping or mapping_doc(), local_time=UTC)


_real_connect = socket.socket.connect


def loopback_only(sock, address):
    if address[0] not in ("127.0.0.1", "::1"):
        raise AssertionError(f"the uploader tried to connect to {address}")
    return _real_connect(sock, address)


class Base(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(socket.socket, "connect", loopback_only)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.root = Path(self.dir.name)
        self.journal = up.Journal(self.root / "journal.jsonl")
        self.payload, self.warnings = build()
        self.sha = up.payload_sha256(self.payload)

    def confirm_ok(self, _prompt):
        return self.sha[:up.CONFIRM_CHARS]

    def send(self, transport, **kw):
        return up.upload(self.payload, transport, self.journal, self.confirm_ok, **kw)


class DocumentTests(Base):
    """The document matches what FPVScores Sync 3.0.1 sends for full_manual_import."""

    def test_top_level_shape_and_settings(self):
        self.assertEqual(set(self.payload), {"import_settings", "Pilot", "Heat", "HeatNode", "RaceClass",
                                             "GlobalSettings", "FPVScores_results"})
        self.assertEqual(self.payload["import_settings"], "upload_FPVScores")
        self.assertEqual({o["option_name"]: o["option_value"] for o in self.payload["GlobalSettings"]},
                         {"fpvscores_event_uuid": EVENT_UUID, "consecutivesCount": "3"})
        self.assertNotIn("org_", json.dumps(self.payload))
        self.assertEqual(set(self.payload["FPVScores_results"]),
                         {"heats", "heats_by_class", "classes", "event_leaderboard", "consecutives_count"})

    def test_pilots_carry_explicit_uuids(self):
        self.assertEqual([(p["id"], p["callsign"], p["fpvs_uuid"], p["fpvsuuid"]) for p in self.payload["Pilot"]],
                         [(1, "Ann", UUID_ANN, UUID_ANN), (2, "Bea", UUID_BEA, UUID_BEA)])

    def test_class_heat_and_nodes(self):
        (race_class,) = self.payload["RaceClass"]
        self.assertEqual((race_class["id"], race_class["name"], race_class["format_id"]), (1, "Bench", 1))
        (heat,) = self.payload["Heat"]
        self.assertEqual((heat["id"], heat["name"], heat["class_id"], heat["status"]), (1, "Group A", 1, 2))
        self.assertEqual([(n["heat_id"], n["node_index"], n["pilot_id"], n["node_frequency_f"]) for n in self.payload["HeatNode"]],
                         [(1, 0, 1, "5658"), (1, 1, 2, "5695")])
        self.assertEqual(self.payload["FPVScores_results"]["heats_by_class"], {"null": [], "1": [1]})

    def test_round_laps_use_cumulative_stamps_with_holeshot_first(self):
        rnd = self.payload["FPVScores_results"]["heats"]["1"]["rounds"][0]
        self.assertEqual((rnd["id"], rnd["start_time_formatted"], rnd["format_name"]), (1, "2026-12-02 00:00:00.000", "3 laps"))
        bea = [n for n in rnd["nodes"] if n["pilot_id"] == 2][0]
        self.assertEqual(bea["node_index"], 1)
        self.assertEqual([l["lap_time_stamp"] for l in bea["laps"]], [1200, 9200, 17200, 25200])
        self.assertEqual([l["lap_time_formatted"] for l in bea["laps"]], ["0:01.200", "0:08.000", "0:08.000", "0:08.000"])
        self.assertEqual(len({l["id"] for n in rnd["nodes"] for l in n["laps"]}), 7)

    def test_race_leaderboard_matches_rotorhazard(self):
        board = self.payload["FPVScores_results"]["heats"]["1"]["rounds"][0]["leaderboard"]
        self.assertEqual(board["meta"]["primary_leaderboard"], "by_race_time")
        self.assertEqual(board["meta"]["win_condition"], rh.WIN_FIRST_TO_LAP_X)
        bea, ann = board["by_race_time"]
        self.assertEqual((bea["pilot_id"], bea["position"], bea["laps"], bea["behind"]), (2, 1, 3, 0))
        self.assertEqual((bea["total_time_raw"], bea["total_time"], bea["total_time_laps_raw"]), (25200, "0:25.200", 24000))
        self.assertEqual((bea["fastest_lap_raw"], bea["average_lap"], bea["consecutives"], bea["consecutives_base"]),
                         (8000, "0:08.000", "0:24.000", 3))
        self.assertEqual(bea["fastest_lap_source"], {"round": 1, "heat": 1, "displayname": "Group A", "lap": 1})
        self.assertEqual((ann["position"], ann["laps"], ann["behind"], ann["consecutives_base"], ann["consecutives_raw"]),
                         (2, 2, 1, 2, 18000))
        self.assertEqual(board["meta"]["fastest_race_lap_data"]["text"], ["Bea", "0:08.000"])
        self.assertEqual(self.warnings, [])

    def test_heat_and_class_totals_merge_rounds(self):
        export = export_doc()
        export["heats"].append(second_round())
        payload, _ = build(export)
        heat = payload["FPVScores_results"]["heats"]["1"]
        self.assertEqual([r["id"] for r in heat["rounds"]], [1, 2])
        totals = {r["pilot_id"]: r for r in heat["leaderboard"]["by_race_time"]}
        self.assertEqual((totals[2]["laps"], totals[2]["total_time_raw"], totals[2]["starts"]), (6, 52200, 2))
        self.assertEqual((totals[1]["laps"], totals[1]["fastest_lap_raw"]), (5, 7000))
        self.assertEqual([r["pilot_id"] for r in heat["leaderboard"]["by_race_time"]], [2, 1])
        event = payload["FPVScores_results"]["event_leaderboard"]["by_race_time"]
        self.assertEqual([(r["pilot_id"], r["laps"]) for r in event], [(2, 6), (1, 5)])

    def test_a_pilot_with_no_crossings_gets_no_position(self):
        export = export_doc()
        export["heats"][0]["pilots"][1]["lapsMs"] = []
        payload, _ = build(export)
        row = [r for r in payload["FPVScores_results"]["heats"]["1"]["rounds"][0]["leaderboard"]["by_race_time"] if r["pilot_id"] == 1][0]
        self.assertEqual((row["position"], row["starts"], row["laps"], row["total_time"]), (None, 0, 0, "0:00.000"))

    def test_ranking_difference_from_the_gate_is_warned(self):
        # First to 3: the gate ranks Ann first (reached lap 3 sooner); RotorHazard
        # ranks by laps then time, so Bea's extra lap puts her first.
        export = export_doc()
        export["heats"][0]["pilots"] = [pilot(1, 1, 0, "Ann", [1000, 7000, 7000, 7000], 5658),
                                        pilot(2, 2, 1, "Bea", [1200, 8000, 8000, 8000, 8000], 5695)]
        _, warnings = build(export)
        self.assertEqual(len(warnings), 1)
        self.assertIn("FPVScores will rank ['Bea', 'Ann'], the gate ranked ['Ann', 'Bea']", warnings[0])

    def test_reseated_group_becomes_a_new_heat(self):
        export = export_doc()
        heat = second_round()
        heat["pilots"][0]["slot"], heat["pilots"][1]["slot"] = 2, 3
        export["heats"].append(heat)
        payload, warnings = build(export)
        self.assertEqual([h["id"] for h in payload["Heat"]], [1, 2])
        self.assertTrue(any("changed seating" in w for w in warnings))

    def test_each_format_is_its_own_class(self):
        export = export_doc()
        heat = second_round()
        heat["format"] = {"name": "Best lap", "win": "fastest_lap", "maxLaps": 0, "timeLimitS": 120}
        heat["pilots"] = sorted(heat["pilots"], key=lambda p: min(p["lapsMs"][1:]))
        for i, p in enumerate(heat["pilots"], 1):
            p["position"] = i
        export["heats"].append(heat)
        payload, warnings = build(export)
        self.assertEqual([(c["id"], c["name"]) for c in payload["RaceClass"]], [(1, "Bench - 3 laps"), (2, "Bench - Best lap")])
        self.assertEqual(payload["RaceClass"][1]["primary_leaderboard"], "by_fastest_lap")
        self.assertEqual(payload["FPVScores_results"]["event_leaderboard"]["meta"]["primary_leaderboard"], "by_race_time")
        self.assertEqual(warnings, [])

    def test_payload_checks_match_the_plugin(self):
        bad = copy.deepcopy(self.payload); bad["RaceClass"][0]["format_id"] = 0
        with self.assertRaisesRegex(up.InputError, "format"):
            up.check_payload(bad)
        bad = copy.deepcopy(self.payload); bad["Heat"][0]["class_id"] = None
        with self.assertRaisesRegex(up.InputError, "class"):
            up.check_payload(bad)
        bad = copy.deepcopy(self.payload); bad["GlobalSettings"] = []
        with self.assertRaisesRegex(up.InputError, "event_uuid"):
            up.check_payload(bad)

    def test_time_formats_match_rhutils(self):
        self.assertEqual(rh.format_time(65432.4), "1:05.432")
        self.assertEqual(rh.format_time(None), "")
        self.assertEqual(rh.format_phonetic(8049), " 8.0")
        self.assertEqual(rh.format_phonetic(65432), "1 05.4")
        self.assertEqual(rh.clean("O'Neil; <b>#7"), "ONeil b#7")


class MappingTests(Base):
    def test_hash_is_stable_and_changes_with_content(self):
        self.assertEqual(up.payload_sha256(build()[0]), self.sha)
        swapped = mapping_doc()
        swapped["pilots"]["1"]["fpvscoresPilotUuid"], swapped["pilots"]["2"]["fpvscoresPilotUuid"] = UUID_BEA, UUID_ANN
        self.assertNotEqual(up.payload_sha256(build(mapping=swapped)[0]), self.sha)

    def test_every_raced_pilot_needs_an_explicit_uuid(self):
        m = mapping_doc()
        m["pilots"]["2"]["fpvscoresPilotUuid"] = ""
        with self.assertRaisesRegex(up.InputError, "event pilot 2"):
            build(mapping=m)
        del m["pilots"]["2"]
        with self.assertRaisesRegex(up.InputError, "event pilot 2"):
            build(mapping=m)

    def test_bad_event_uuid_duplicate_or_unknown_pilot_rejected(self):
        m = mapping_doc(); m["fpvscoresEventUuid"] = "my-event"
        with self.assertRaisesRegex(up.InputError, "event UUID"):
            build(mapping=m)
        m = mapping_doc(); m["pilots"]["2"]["fpvscoresPilotUuid"] = UUID_ANN
        with self.assertRaisesRegex(up.InputError, "same FPVScores pilot"):
            build(mapping=m)
        m = mapping_doc(); m["pilots"]["9"] = {"fpvscoresPilotUuid": "cccccccc-0000-4000-8000-000000000003"}
        with self.assertRaisesRegex(up.InputError, "not in this export"):
            build(mapping=m)

    def test_export_validation(self):
        bad = export_doc(); bad["format"] = "something-else"
        with self.assertRaises(up.InputError):
            up.validate_export(bad)
        bad = export_doc(); bad["heats"][0]["pilots"][1]["position"] = 1
        with self.assertRaisesRegex(up.InputError, "positions"):
            up.validate_export(bad)
        bad = export_doc(); bad["heats"][0]["pilots"][1]["slot"] = 1
        with self.assertRaisesRegex(up.InputError, "duplicate"):
            up.validate_export(bad)
        bad = export_doc(); bad["heats"][0]["pilots"][0]["lapsMs"] = [1200, -5]
        with self.assertRaises(up.InputError):
            up.validate_export(bad)
        bad = export_doc(); bad["heats"].append(dict(bad["heats"][0]))
        with self.assertRaisesRegex(up.InputError, "duplicate heat timestamp"):
            up.validate_export(bad)

    def test_template_lists_every_pilot_with_blank_uuids(self):
        t = up.mapping_template(export_doc())
        self.assertEqual(t["fpvscoresEventUuid"], "")
        self.assertEqual(t["pilots"], {"1": {"name": "Ann", "fpvscoresPilotUuid": ""}, "2": {"name": "Bea", "fpvscoresPilotUuid": ""}})


class OutcomeTests(Base):
    def test_accepted_once_then_refused(self):
        t = up.MOCKS["mock-accept"]()
        self.assertEqual(self.send(t).status, "accepted")
        self.assertEqual(t.calls, [{"sha256": self.sha, "bytes": len(up.canonical(self.payload)), "timeout_s": 120.0}])
        with self.assertRaisesRegex(up.UploadRefused, "already accepted"):
            self.send(up.MOCKS["mock-accept"]())

    def test_operator_must_type_the_hash_prefix(self):
        t = up.MOCKS["mock-accept"]()
        out = up.upload(self.payload, t, self.journal, lambda _p: "yes")
        self.assertEqual(out.status, "cancelled")
        self.assertEqual(t.calls, [])
        self.assertEqual(self.journal.entries(), [])

    def test_rejected_is_reported_without_retry(self):
        t = up.MOCKS["mock-reject"]()
        out = self.send(t)
        self.assertEqual((out.status, out.http_status), ("rejected", 403))
        self.assertEqual(len(t.calls), 1)

    def test_application_error_in_a_200_is_rejected_once(self):
        t = up.MOCKS["mock-app-error"]()
        out = self.send(t)
        self.assertEqual((out.status, out.http_status, len(t.calls)), ("rejected", 200, 1))

    def test_timeout_5xx_and_unclear_2xx_are_ambiguous_and_sent_once(self):
        for name in ("mock-timeout", "mock-5xx", "mock-unclear"):
            with self.subTest(name):
                journal = up.Journal(self.root / f"{name}.jsonl")
                t = up.MOCKS[name]()
                out = up.upload(self.payload, t, journal, self.confirm_ok)
                self.assertEqual(out.status, "ambiguous")
                self.assertEqual(len(t.calls), 1)   # no automatic retry
                self.assertEqual([e["status"] for e in journal.entries()], ["sending", "ambiguous"])

    def test_connection_reset_mid_request_is_ambiguous(self):
        t = up.MockTransport([ConnectionResetError("reset by peer")])
        self.assertEqual(self.send(t).status, "ambiguous")

    def test_not_sent_allows_a_new_confirmed_attempt(self):
        self.assertEqual(self.send(up.MOCKS["mock-not-sent"]()).status, "not_sent")
        self.assertEqual(self.send(up.MOCKS["mock-accept"]()).status, "accepted")

    def test_ambiguous_blocks_resend_until_operator_names_it(self):
        self.send(up.MOCKS["mock-timeout"]())
        attempt = self.journal.attempts(self.sha)[-1]["attemptId"]
        t = up.MOCKS["mock-accept"]()
        with self.assertRaisesRegex(up.UploadRefused, "--retry-of " + attempt):
            self.send(t)
        with self.assertRaises(up.UploadRefused):
            self.send(t, retry_of="not-an-attempt")
        self.assertEqual(t.calls, [])
        prompts = []
        out = up.upload(self.payload, t, self.journal, lambda p: prompts.append(p) or self.sha[:12], retry_of=attempt)
        self.assertEqual(out.status, "accepted")
        self.assertIn("NOT on FPVScores", prompts[0])
        self.assertEqual(len(t.calls), 1)

    def test_crash_mid_send_counts_as_ambiguous(self):
        self.journal.append({"attemptId": "dead", "payloadSha256": self.sha, "status": "sending", "time": "t"})
        with self.assertRaisesRegex(up.UploadRefused, "dead"):
            self.send(up.MOCKS["mock-accept"]())

    def test_retry_of_without_unresolved_attempt_is_refused(self):
        with self.assertRaises(up.UploadRefused):
            self.send(up.MOCKS["mock-accept"](), retry_of="abc")

    def test_reply_reading_matches_the_plugin(self):
        self.assertIs(up.fpvscores_ack('{"message":"ok"}'), True)
        self.assertIs(up.fpvscores_ack('[{"message":"ok"}]'), True)
        self.assertIs(up.fpvscores_ack('{"status":"error","message":"no"}'), False)
        self.assertIs(up.fpvscores_ack('{"success":false,"message":"no"}'), False)
        self.assertIsNone(up.fpvscores_ack('{"ok":true}'))
        self.assertIsNone(up.fpvscores_ack('not json'))
        self.assertIsNone(up.fpvscores_ack('[]'))


class StubServer:
    """Records requests on 127.0.0.1 and answers with a scripted status and body."""

    def __init__(self, status=200, body='{"message":"Imported"}'):
        self.requests = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", 0))
                stub.requests.append({"path": self.path, "headers": dict(self.headers), "body": self.rfile.read(length)})
                data = body.encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class HttpTransportTests(Base):
    def stub(self, **kw):
        server = StubServer(**kw)
        self.addCleanup(server.close)
        return server

    def test_sends_exactly_what_the_plugin_sends(self):
        server = self.stub()
        out = self.send(up.HttpTransport(server.url))
        self.assertEqual(out.status, "accepted")
        (request,) = server.requests
        self.assertEqual(request["path"], "/rh/1.0.1/?action=full_manual_import")
        self.assertEqual(request["headers"]["Authorization"], "rhconnect")
        self.assertEqual(request["headers"]["Content-Type"], "application/json")
        self.assertEqual(request["headers"]["User-Agent"], up.USER_AGENT)
        self.assertEqual(request["body"], up.canonical(self.payload))
        self.assertEqual(json.loads(request["body"])["GlobalSettings"][0]["option_value"], EVENT_UUID)

    def test_server_error_is_ambiguous_and_not_retried(self):
        server = self.stub(status=500, body="boom")
        self.assertEqual(self.send(up.HttpTransport(server.url)).status, "ambiguous")
        self.assertEqual(len(server.requests), 1)

    def test_application_error_is_rejected(self):
        server = self.stub(status=200, body='{"status":"error","message":"Unknown event"}')
        self.assertEqual(self.send(up.HttpTransport(server.url)).status, "rejected")

    def test_closed_port_is_not_sent(self):
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        self.assertEqual(self.send(up.HttpTransport(f"http://127.0.0.1:{port}")).status, "not_sent")

    def test_fpvscores_is_refused_until_approved(self):
        t = up.HttpTransport()
        self.assertEqual((t.name, t.url), ("fpvscores", "https://api.fpvscores.com/rh/1.0.1/?action=full_manual_import"))
        with self.assertRaisesRegex(up.UploadUnavailable, "off until FPVScores confirms"):
            self.send(t)
        self.assertEqual(self.journal.entries(), [])

    def test_http_transport_only_reaches_local_servers(self):
        with self.assertRaisesRegex(up.UploadUnavailable, "not a local"):
            self.send(up.HttpTransport("http://8.8.8.8"))
        self.assertEqual(self.journal.entries(), [])


class CliTests(Base):
    def files(self):
        exp, mp = self.root / "e.json", self.root / "m.json"
        exp.write_text(json.dumps(export_doc())); mp.write_text(json.dumps(mapping_doc()))
        return exp, mp

    def test_review_then_upload_the_reviewed_file(self):
        exp, mp = self.files()
        dest = self.root / "payload.json"
        out = io.StringIO()
        with mock.patch.object(rh, "datetime") as fake:
            fake.fromtimestamp = UTC
            self.assertEqual(up.main(["review", str(exp), "--mapping", str(mp), "--out", str(dest)], out=out), up.EXIT_OK)
        reviewed = json.loads(dest.read_text())
        sha = up.payload_sha256(reviewed)
        self.assertIn(sha, out.getvalue())
        self.assertIn("Nothing was sent", out.getvalue())
        server = StubServer()
        self.addCleanup(server.close)
        code = up.main(["upload", str(dest), "--transport", "http", "--endpoint", server.url, "--journal", str(self.journal.path)],
                       stdin_reader=lambda _p: sha[:12], out=io.StringIO())
        self.assertEqual(code, up.EXIT_OK)
        self.assertEqual(server.requests[0]["body"], up.canonical(reviewed))

    def test_cli_refuses_fpvscores_before_prompting(self):
        dest = self.root / "payload.json"
        dest.write_text(json.dumps(self.payload))
        asked, out = [], io.StringIO()
        code = up.main(["upload", str(dest), "--transport", "fpvscores", "--journal", str(self.journal.path)],
                       stdin_reader=lambda p: asked.append(p) or "", out=out)
        self.assertEqual((code, asked), (up.EXIT_UNAVAILABLE, []))
        self.assertIn("off until FPVScores confirms", out.getvalue())

    def test_cli_http_needs_endpoint(self):
        dest = self.root / "payload.json"
        dest.write_text(json.dumps(self.payload))
        out = io.StringIO()
        code = up.main(["upload", str(dest), "--transport", "http", "--journal", str(self.journal.path)], out=out)
        self.assertEqual(code, up.EXIT_INPUT)


if __name__ == "__main__":
    unittest.main()
