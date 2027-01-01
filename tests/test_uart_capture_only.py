"""Observe-only evidence acquisition on an already failing gate."""
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "tools/uart_transition_repro.py"
spec = importlib.util.spec_from_file_location("transition", SCRIPT)
transition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transition)


class CaptureOnly(unittest.TestCase):
    def test_fault_capture_never_opens_usb_or_posts(self):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            bench = root / "bench.json"
            bench.write_text(json.dumps({"s3_url": "http://bench.invalid"}))
            out = root / "capture"
            args = [str(SCRIPT), "--capture-only", "--no-scope", "--out", str(out), "--bench", str(bench)]
            with patch.object(sys, "argv", args), patch.object(transition, "requests") as http,                     patch.object(transition.serial, "Serial") as serial, patch.object(transition.time, "sleep"):
                http.get.return_value = Mock(content=b"response")
                self.assertEqual(transition.main(), 0)
                self.assertEqual(http.get.call_count, 6)
                http.post.assert_not_called()
                http.request.assert_not_called()
                serial.assert_not_called()
                self.assertEqual(json.loads((out / "state.json").read_text())["status"], "CAPTURED")
                self.assertEqual((out / "1-update.bin").read_bytes(), b"response")


if __name__ == "__main__":
    unittest.main()
