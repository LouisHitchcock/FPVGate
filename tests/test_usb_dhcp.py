"""Exercise the USB DHCP implementation with synthetic lwIP inputs."""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class UsbDhcpTests(unittest.TestCase):
    def test_wire_packets_and_leases(self):
        compiler = shutil.which("gcc") or shutil.which("clang")
        if not compiler:
            self.skipTest("A native C compiler is required")

        source = (ROOT / "lib/USBNET/idf/dhcpserver.inc").read_text()
        constants = source[source.index("#define DHCP_REQUEST "):source.index("//#define USE_CLASS_B_NET")]
        handlers = source[source.index("static u8_t *add_msg_type"):source.index(" * FunctionName : dhcps_poll_set")]
        handlers = handlers[:handlers.rindex("/********")]
        with tempfile.TemporaryDirectory(prefix="fpvgate-usb-dhcp-") as temp:
            directory = Path(temp)
            (directory / "usb_dhcp_under_test.inc").write_text(constants + handlers)
            binary = directory / "usb_dhcp_test.exe"
            subprocess.run(
                [compiler, "-std=c11", "-Wall", "-Wextra", "-Werror", "-I", temp,
                 str(ROOT / "tests/native/usb_dhcp_test.c"), "-o", str(binary)],
                check=True,
            )
            subprocess.run([str(binary)], check=True)
