"""Build a RotorHazard-shaped FPVScores "full_manual_import" document from an
FPVGate Event Director review export.

FPVScores Sync v3.0.1 (the RotorHazard plugin) sends its "JSON FPVScores
Upload" export to ?action=full_manual_import. That document has these keys:
import_settings, Pilot, Heat, HeatNode, RaceClass, GlobalSettings and
FPVScores_results (RotorHazard's page cache: heats, heats_by_class, classes,
event_leaderboard, consecutives_count).

The leaderboard code below ports RotorHazard's Results.py (calc_leaderboard
for saved races, sort_and_rank_leaderboards, format_leaderboard_times,
add_fastest_race_lap_meta and build_incremental) so the rows match what a
RotorHazard timer would send for the same laps. Source read: RotorHazard main
d474a51 (2026-12-10) and FPVScores Sync 3.0.1 fpvs_export.py / fpvscores.py.

How FPVGate maps onto RotorHazard:
  pilot        -> Pilot (id = event pilot id, fpvs_uuid from the operator's mapping)
  format       -> RaceClass, one per distinct format (most events have one)
  group+seats  -> Heat; a group that changes seating starts a new Heat
  each race    -> a round of that Heat, numbered by saved timestamp
  Gate 1       -> lap 0, the holeshot (RotorHazard StartBehavior.HOLESHOT)
Only fpvscores_event_uuid and consecutivesCount go in GlobalSettings. The
RotorHazard plugin sends every option, which includes the organisation key and
secret; FPVGate never does.
"""
from __future__ import annotations

import copy
import re
from datetime import datetime

CONSECUTIVES = 3  # FPVGate's CONSECUTIVE in data/event.js
TIME_FORMAT = "{m}:{s}.{d}"
PHONETIC_FORMAT = "{m} {s}.{d}"

# RotorHazard RHRace.WinCondition / StartBehavior
WIN_MOST_PROGRESS, WIN_FIRST_TO_LAP_X, WIN_FASTEST_LAP, WIN_FASTEST_CONSECUTIVE = 1, 2, 3, 4
START_HOLESHOT = 0
WIN_CODES = {"most_laps": WIN_MOST_PROGRESS, "first_to": WIN_FIRST_TO_LAP_X,
             "fastest_lap": WIN_FASTEST_LAP, "fastest_consecutive": WIN_FASTEST_CONSECUTIVE}
HEAT_CONFIRMED = 2
LAP_SOURCE_REALTIME = 0
BOARDS = ("by_race_time", "by_fastest_lap", "by_consecutives")
INF = float("inf")


# ---- RotorHazard RHUtils ----------------------------------------------------------------------

def format_time(millis, timeformat=TIME_FORMAT):
    if isinstance(millis, bool) or not isinstance(millis, (int, float)):
        return ""
    millis = int(round(millis, 0))
    sign = "-" if millis < 0 else ""
    millis = abs(millis)
    return sign + timeformat.format(m=str(millis // 60000), s=str(millis % 60000 // 1000).zfill(2),
                                    d=str(millis % 1000).zfill(3))


def format_phonetic(millis, timeformat=PHONETIC_FORMAT):
    if isinstance(millis, bool) or not isinstance(millis, (int, float)):
        return ""
    millis = int(millis)
    sign = "-" if millis < 0 else ""
    millis = abs(millis)
    minutes, seconds, tenths = millis // 60000, millis % 60000 // 1000, millis % 1000 // 100
    if minutes <= 0:
        return sign + timeformat.format(m="", s=str(seconds), d=str(tenths))
    return sign + timeformat.format(m=str(minutes), s=str(seconds).zfill(2), d=str(tenths))


def clean(value):
    """FPVScores Sync fpvs_export._clean, applied to pilot text fields."""
    if not isinstance(value, str):
        return value
    value = re.sub(r"[\"';]", "", value)
    return re.sub(r"[^\w\s\-#]", "", value).strip()


# ---- RotorHazard Results.py -------------------------------------------------------------------

def race_leaderboard(entries, win_code, heat_id, round_num, displayname):
    """calc_leaderboard for one saved race. entries: pilot_id, callsign, team_name, node, crossings (ms)."""
    rows = []
    for e in entries:
        crossings = e["crossings"]
        laps = crossings[1:]
        row = {"pilot_id": e["pilot_id"], "callsign": e["callsign"], "team_name": e["team_name"],
               "laps": len(laps), "starts": 1 if crossings else 0, "node": e["node"]}
        total = sum(crossings)
        row["total_time"] = round(total, 3)
        if len(crossings) != len(laps):
            total -= crossings[0]
        row["total_time_laps"] = round(total, 3)
        if row["laps"]:
            row["last_lap"] = laps[-1]
            row["average_lap"] = round(row["total_time_laps"] / row["laps"], 3)
            fastest = min(range(len(laps)), key=lambda i: laps[i])
            row["fastest_lap"] = laps[fastest]
            source = {"round": round_num, "heat": heat_id, "displayname": displayname}
            fastest_source = dict(source, lap=fastest + 1)
            row["time_behind"] = None
            if row["laps"] >= CONSECUTIVES:
                windows = [{"laps": CONSECUTIVES, "time": sum(laps[i:i + CONSECUTIVES]), "lap_index": i + 1}
                           for i in range(row["laps"] - (CONSECUTIVES - 1))]
            else:
                windows = [{"laps": row["laps"], "time": row["total_time_laps"], "lap_index": None}]
            windows.sort(key=lambda w: (-w["laps"], not bool(w["time"]), w["time"]))
            best = windows[0]
            row["consecutives"] = round(best["time"], 3)
            row["consecutives_base"] = best["laps"]
            row["consecutive_lap_start"] = best["lap_index"]
            start = best["lap_index"] or 1
            consec_source = dict(source, lap_start=start, lap_end=start + best["laps"] - 1)
        else:
            row.update(last_lap=None, average_lap=0, fastest_lap=0, time_behind=None, consecutives=None,
                       consecutives_base=0, consecutive_lap_start=None)
            fastest_source = consec_source = None
        row["fastest_lap_source"] = fastest_source
        row["consecutives_source"] = consec_source
        row.update(top_speed=None, speed_total=0.0, speed_count=0, top_speed_source=None)
        for key in ("total_time", "total_time_laps", "average_lap", "fastest_lap", "time_behind", "consecutives", "last_lap"):
            row[key + "_raw"] = row[key]
        rows.append(row)

    output = {board: copy.deepcopy(rows) for board in BOARDS}
    primary = {WIN_FASTEST_CONSECUTIVE: "by_consecutives", WIN_FASTEST_LAP: "by_fastest_lap"}.get(win_code, "by_race_time")
    output["meta"] = {"primary_leaderboard": primary, "win_condition": win_code, "team_racing_mode": 0,
                      "start_behavior": START_HOLESHOT, "consecutives_count": CONSECUTIVES}
    return add_fastest_lap_meta(format_times(sort_and_rank(output)))


def _positive(value):
    return value if value and value > 0 else INF


def sort_and_rank(lb):
    count = lb["meta"]["consecutives_count"]
    lb["by_race_time"] = sorted(lb["by_race_time"], key=lambda x: (-x["laps"], _positive(x["total_time_raw"])))
    last_rank, last_laps, last_time = None, 0, 0
    for i, row in enumerate(lb["by_race_time"], start=1):
        pos = None
        if row["total_time_raw"]:
            pos = last_rank if (last_laps == row["laps"] and last_time == row["total_time_raw"]) else i
        last_rank, last_laps, last_time = pos, row["laps"], row["total_time_raw"]
        row["position"] = pos
        row["behind"] = lb["by_race_time"][0]["laps"] - row["laps"]

    lb["by_fastest_lap"] = sorted(lb["by_fastest_lap"], key=lambda x: (_positive(x["fastest_lap_raw"]), _positive(x["total_time_raw"])))
    last_rank, last_fastest = None, 0
    for i, row in enumerate(lb["by_fastest_lap"], start=1):
        pos = None
        if row["total_time_raw"]:
            pos = last_rank if last_fastest == row["fastest_lap_raw"] else i
        last_rank, last_fastest = pos, row["fastest_lap_raw"]
        row["position"] = pos

    lb["by_consecutives"] = sorted(lb["by_consecutives"], key=lambda x: (
        -x["consecutives_base"] if x["consecutives_base"] else 0, _positive(x["consecutives_raw"]),
        -x["laps"], _positive(x["total_time_raw"])))
    last_rank, last_laps, last_time, last_consec = None, 0, 0, None
    for i, row in enumerate(lb["by_consecutives"], start=1):
        pos = None
        if row["total_time_raw"]:
            pos = i
            if last_consec == row["consecutives_raw"]:
                if row["laps"] < count:
                    if last_laps == row["laps"] and last_time == row["total_time_raw"]:
                        pos = last_rank
                else:
                    pos = last_rank
        last_rank, last_laps, last_time, last_consec = pos, row["laps"], row["total_time_raw"], row["consecutives_raw"]
        row["position"] = pos
    return lb


def format_times(lb):
    for key, rows in lb.items():
        if key == "meta":
            continue
        for row in rows:
            for field in ("total_time", "total_time_laps", "average_lap", "fastest_lap", "consecutives"):
                row[field] = format_time(row[field + "_raw"])
            if row.get("time_behind_raw"):
                row["time_behind"] = format_time(row["time_behind_raw"])
            else:
                row.pop("time_behind", None)
                row.pop("time_behind_raw", None)
            if row.get("last_lap_raw"):
                row["last_lap"] = format_time(row["last_lap_raw"])
    return lb


def add_fastest_lap_meta(lb):
    rows = lb["by_fastest_lap"]
    data = None
    if rows and rows[0]["laps"] > 0:
        data = {"phonetic": [rows[0]["callsign"], format_phonetic(rows[0]["fastest_lap_raw"])],
                "text": [rows[0]["callsign"], rows[0]["fastest_lap"]],
                "source": rows[0].get("fastest_lap_source")}
    lb["meta"]["fastest_race_lap_data"] = data
    return lb


def merge(merge_input, source_input):
    """build_incremental(transient=True): add merge_input's rows into source_input."""
    merge_result, source = copy.deepcopy(merge_input), copy.deepcopy(source_input)
    if not source:
        return merge_result
    if not merge_result:
        return source
    out = {}
    for key, value in source.items():
        out[key] = value
        if key == "meta":
            out["meta"].pop("fastest_race_lap_data", None)
            for meta_key, source_value in list(out["meta"].items()):
                if merge_result["meta"].get(meta_key) and merge_result["meta"][meta_key] != source_value:
                    reset = {"primary_leaderboard": "by_race_time", "win_condition": 0, "team_racing_mode": False,
                             "start_behavior": None, "consecutives_count": CONSECUTIVES, "primary_points": False}
                    if meta_key in reset:
                        out["meta"][meta_key] = reset[meta_key]
            continue
        for line in merge_result[key]:
            for idx, item in enumerate(source[key]):
                if item["pilot_id"] != line["pilot_id"]:
                    continue
                updates = {
                    "laps": item["laps"] + line["laps"],
                    "starts": item["starts"] + line["starts"],
                    "total_time_raw": item["total_time_raw"] + line["total_time_raw"],
                    "total_time_laps_raw": item["total_time_laps_raw"] + line["total_time_laps_raw"],
                    "points": item.get("points", 0) + line.get("points", 0),
                    "speed_total": item.get("speed_total", 0.0) + line.get("speed_total", 0.0),
                    "speed_count": item.get("speed_count", 0) + line.get("speed_count", 0),
                }
                if updates["laps"]:
                    updates["average_lap_raw"] = updates["total_time_laps_raw"] / updates["laps"]
                if not item["fastest_lap_raw"] or (line["fastest_lap_raw"] and line["fastest_lap_raw"] < item["fastest_lap_raw"]):
                    updates["fastest_lap_raw"] = line["fastest_lap_raw"]
                    updates["fastest_lap_source"] = line["fastest_lap_source"]
                if line["consecutives_base"] and (
                        line["consecutives_base"] > item["consecutives_base"] or
                        (line["consecutives_base"] == item["consecutives_base"] and line["consecutives_raw"] < item["consecutives_raw"])):
                    updates["consecutives_base"] = line["consecutives_base"]
                    updates["consecutives_raw"] = line["consecutives_raw"]
                    updates["consecutive_lap_start"] = line["consecutive_lap_start"]
                    updates["consecutives_source"] = line["consecutives_source"]
                out[key][idx].update(updates)
                out[key][idx].pop("time_behind", None)
                out[key][idx].pop("time_behind_raw", None)
                break
            else:
                out[key].append(line)
    return out


def combine(leaderboards):
    """build_leaderboard_heat/class/event: merge, then format, rank and add the fastest-lap meta."""
    lb = {}
    for item in leaderboards:
        lb = merge(item, lb)
    if not lb:
        return {}
    return add_fastest_lap_meta(sort_and_rank(format_times(lb)))


# ---- FPVGate review export -> RotorHazard document --------------------------------------------

def format_key(fmt: dict) -> tuple:
    return (fmt.get("name", ""), fmt["win"], fmt.get("maxLaps", 0), fmt.get("timeLimitS", 0))


def build_document(export: dict, event_uuid: str, pilot_uuids: dict[int, str],
                   local_time=None) -> tuple[dict, list[str]]:
    """Return (full_manual_import document, warnings). export and mapping are already validated.

    Round start times use the operator's local time, as RotorHazard does.
    """
    local_time = local_time or datetime.fromtimestamp
    warnings: list[str] = []
    callsigns = {p["eventPilotId"]: clean(p.get("name") or "") or f"Pilot {p['eventPilotId']}" for p in export["pilots"]}
    races = sorted(export["heats"], key=lambda h: h["timestamp"])

    formats: dict[tuple, int] = {}
    heats: dict[tuple, dict] = {}
    for race in races:
        fkey = format_key(race["format"])
        class_id = formats.setdefault(fkey, len(formats) + 1)
        seats = tuple(sorted((p["slot"], p["eventPilotId"]) for p in race["pilots"]))
        hkey = (race.get("groupId"), race.get("group", ""), class_id, seats)
        heat = heats.get(hkey)
        if heat is None:
            heat = heats[hkey] = {"id": len(heats) + 1, "class_id": class_id, "name": race.get("group") or race.get("label") or "",
                                  "seats": seats, "races": [], "freq": {}}
            if any(h["name"] == heat["name"] and h["class_id"] == class_id and h is not heat for h in heats.values()):
                warnings.append(f"Group {heat['name']!r} changed seating, so its later races are a separate FPVScores heat.")
        heat["races"].append(race)
        for p in race["pilots"]:
            if p.get("frequencyMhz"):
                heat["freq"].setdefault(p["slot"], p["frequencyMhz"])

    multiple_formats = len(formats) > 1
    event_name = export.get("eventName") or "FPVGate event"
    race_classes = []
    for (fname, win, max_laps, time_limit), class_id in formats.items():
        name = f"{event_name} - {fname}" if multiple_formats and fname else event_name
        race_classes.append({"id": class_id, "name": name, "display_name": name,
                             "description": f"FPVGate {fname or win}".strip(), "format_id": class_id,
                             "win_condition": "", "round_type": 0, "rounds": 0,
                             "_win": WIN_CODES[win], "_format_name": fname})

    lap_id = 0
    heat_rows, node_rows, results_heats = [], [], {}
    for order, heat in enumerate(heats.values()):
        heat_rows.append({"id": heat["id"], "name": heat["name"], "auto_name": None, "display_name": heat["name"],
                          "class_id": heat["class_id"], "group_id": 0, "order": order, "status": HEAT_CONFIRMED,
                          "active": True})
        for slot, pid in heat["seats"]:
            freq = heat["freq"].get(slot)
            node_rows.append({"id": len(node_rows) + 1, "heat_id": heat["id"], "node_index": slot, "pilot_id": pid,
                              "node_frequency_band": "", "node_frequency_c": "",
                              "node_frequency_f": str(freq) if freq else "", "channel": ""})
        race_class = race_classes[heat["class_id"] - 1]
        rounds, round_boards = [], []
        for round_id, race in enumerate(heat["races"], start=1):
            nodes, entries = [], []
            for p in sorted(race["pilots"], key=lambda r: r["slot"]):
                stamp, laps = 0, []
                for ms in p["lapsMs"]:
                    lap_id += 1
                    stamp += ms
                    laps.append({"id": lap_id, "lap_time_stamp": stamp, "lap_time": ms,
                                 "lap_time_formatted": format_time(ms), "source": LAP_SOURCE_REALTIME,
                                 "deleted": False, "speed": None})
                nodes.append({"callsign": callsigns[p["eventPilotId"]], "pilot_id": p["eventPilotId"],
                              "node_index": p["slot"], "laps": laps})
                entries.append({"pilot_id": p["eventPilotId"], "callsign": callsigns[p["eventPilotId"]],
                                "team_name": "", "node": p["slot"], "crossings": list(p["lapsMs"])})
            board = race_leaderboard(entries, race_class["_win"], heat["id"], round_id, heat["name"])
            round_boards.append(board)
            rounds.append({"id": round_id, "start_time_formatted": local_time(race["timestamp"]).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3],
                           "format_name": race_class["_format_name"], "nodes": nodes, "leaderboard": board})
            primary = board["meta"]["primary_leaderboard"]
            rh_order = [r["pilot_id"] for r in board[primary]]
            gate_order = [p["eventPilotId"] for p in race["pilots"]]
            if rh_order != gate_order:
                warnings.append(f"{race.get('label') or heat['name']} ({race['timestamp']}): FPVScores will rank "
                                f"{[callsigns[i] for i in rh_order]}, the gate ranked {[callsigns[i] for i in gate_order]}.")
        heat["leaderboard"] = combine(round_boards)
        results_heats[str(heat["id"])] = {"heat_id": heat["id"], "displayname": heat["name"], "rounds": rounds,
                                          "leaderboard": heat["leaderboard"]}

    classes_out, class_boards = {}, []
    for race_class in race_classes:
        board = combine(h["leaderboard"] for h in heats.values() if h["class_id"] == race_class["id"])
        class_boards.append(board)
        race_class["primary_leaderboard"] = (board.get("meta") or {}).get("primary_leaderboard", "by_race_time")
        race_class["results"] = board
        classes_out[str(race_class["id"])] = {"id": race_class["id"], "name": race_class["name"],
                                              "description": race_class["description"], "leaderboard": board,
                                              "ranking": False}
    for race_class in race_classes:
        del race_class["_win"], race_class["_format_name"]

    heats_by_class = {"null": []}
    for race_class in race_classes:
        heats_by_class[str(race_class["id"])] = [h["id"] for h in heats.values() if h["class_id"] == race_class["id"]]

    pilots = []
    for p in export["pilots"]:
        pid = p["eventPilotId"]
        if pid not in pilot_uuids:
            continue
        pilots.append({"id": pid, "callsign": callsigns[pid], "name": clean(p.get("name") or ""), "phonetic": "",
                       "team": "", "color": "", "fpvsuuid": pilot_uuids[pid], "fpvs_uuid": pilot_uuids[pid],
                       "country": ""})

    document = {
        "import_settings": "upload_FPVScores",
        "Pilot": pilots,
        "Heat": heat_rows,
        "HeatNode": node_rows,
        "RaceClass": race_classes,
        "GlobalSettings": [{"id": 1, "option_name": "fpvscores_event_uuid", "option_value": event_uuid},
                           {"id": 2, "option_name": "consecutivesCount", "option_value": str(CONSECUTIVES)}],
        "FPVScores_results": {"heats": results_heats, "heats_by_class": heats_by_class, "classes": classes_out,
                              "event_leaderboard": combine(class_boards), "consecutives_count": CONSECUTIVES},
    }
    return document, warnings
