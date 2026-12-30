"""Eight-hour soak using the timer's decoded RSSI event stream."""

import argparse
from datetime import datetime
import http.client
import json
from pathlib import Path
import time

COUNTERS = ("samples", "records", "seqGaps", "queueDrops", "badRecords",
            "uartFifoOverflows", "uartBufferFull", "uartFrameErrors",
            "uartParityErrors", "uartBreaks")


def connect(host, source):
    return http.client.HTTPConnection(host, timeout=3, source_address=(source, 0) if source else None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', required=True)
    parser.add_argument('--source', help='Optional host-side USB Ethernet address')
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--hours', type=float, default=8)
    args = parser.parse_args()
    if args.hours <= 0:
        parser.error('--hours must be positive')
    args.out.mkdir(parents=True, exist_ok=True)
    previous = None
    last_flow = None
    started = None
    last_sample = 0
    connected = False
    state = None
    totals = dict.fromkeys(COUNTERS, 0)
    events = dict(uart_dropout=0, host_unreachable=0, stream_unavailable=0, counter_reset=0)
    deadline = time.monotonic() + 600
    with (args.out / "rssi-soak.jsonl").open("x", encoding="utf-8") as log:
        def write(event, **detail):
            row = dict(time=datetime.now().astimezone().isoformat(timespec="milliseconds"),
                       event=event, **detail)
            print(json.dumps(row), file=log, flush=True)
            if event != "sample":
                print(json.dumps(row), flush=True)

        def transition(next_state, reason=None):
            nonlocal state
            if state == next_state:
                return
            if next_state in events and started is not None:
                events[next_state] += 1
            write(next_state, previous=state, reason=reason)
            state = next_state

        write("waiting", durationHours=args.hours, source=args.source, host=args.host)
        while time.monotonic() < deadline and not (args.out / "stop-sse").exists():
            conn = connect(args.host, args.source)
            try:
                conn.request("GET", "/events", headers={"Accept": "text/event-stream"})
                response = conn.getresponse()
                if response.status != 200:
                    raise OSError(f"RSSI stream HTTP {response.status}")
                connected = True
                if last_flow is not None:
                    last_flow = time.monotonic()
                event = ""
                while time.monotonic() < deadline and not (args.out / "stop-sse").exists():
                    line = response.readline()
                    if not line:
                        raise OSError("RSSI stream disconnected")
                    now = time.monotonic()
                    if line.startswith(b"event:"):
                        event = line[6:].strip().decode("ascii", errors="replace")
                    if line.startswith(b"data:") and event == "c5Rssi":
                        data = json.loads(line[5:])
                        current = {k: data[k] for k in COUNTERS if k in data}
                        if "samples" not in current or "records" not in current:
                            raise ValueError("RSSI stream lacks sample counters")
                        if previous is not None:
                            if current["samples"] < previous["samples"] or current["records"] < previous["records"]:
                                events["counter_reset"] += 1
                                write("counter_reset", samples=current["samples"], records=current["records"])
                            else:
                                for k in current.keys() & previous.keys():
                                    totals[k] += max(0, current[k] - previous[k])
                                if data.get("on") and current["samples"] > previous["samples"]:
                                    last_flow = now
                                    if started is None:
                                        started = now
                                        deadline = started + args.hours * 3600
                                        write("started", durationHours=args.hours, counters=current)
                                    transition("healthy")
                        previous = current
                        if now - last_sample >= 2:
                            write("sample", online=data.get("on"), status=data.get("st"), **current)
                            last_sample = now
                    if last_flow is not None and now - last_flow >= 6:
                        transition("uart_dropout", "No increase in decoded RSSI samples for 6 seconds")
            except (OSError, ValueError, KeyError, http.client.HTTPException) as error:
                if connected or state is None:
                    probe = connect(args.host, args.source)
                    try:
                        probe.request("GET", "/api/c5/update")
                        health = probe.getresponse()
                        if health.status == 200 and not json.loads(health.read())["c5"]["online"]:
                            transition("uart_dropout", "AIO reachable but reports C5 offline")
                        else:
                            transition("stream_unavailable", str(error))
                    except (OSError, ValueError, KeyError, http.client.HTTPException):
                        transition("host_unreachable", str(error))
                    finally:
                        probe.close()
                connected = False
                time.sleep(2)
            finally:
                conn.close()
        elapsed = 0 if started is None else round(time.monotonic() - started, 1)
        result = dict(completed=elapsed >= args.hours * 3600, elapsedSeconds=elapsed,
                      lastState=state, events=events, deltas=totals)
        (args.out / "rssi-soak-summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        write("finished", **result)


if __name__ == "__main__":
    main()
