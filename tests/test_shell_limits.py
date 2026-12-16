import time
import unittest
from unittest.mock import patch

from connect import run_job


class ShellLimitTests(unittest.TestCase):
    def run_shell(self, command):
        job = {
            "tool": "run_shell_command",
            "command": command,
            "remainingMs": 70000,
        }
        with patch("connect.terminal_message"):
            return run_job(job, True, time.monotonic(), set(), approve_all=True)

    def test_accepts_maximum_length(self):
        command = "printf ok; #" + "x" * (65536 - len("printf ok; #"))
        result = self.run_shell(command)
        self.assertFalse(result["isError"], result)
        self.assertIn("ok", result["content"][0]["text"])

    def test_rejects_over_limit(self):
        result = self.run_shell("x" * 65537)
        self.assertTrue(result["isError"])
        self.assertEqual(result["content"][0]["text"], "Invalid shell command.")

    def test_rejects_empty_or_null(self):
        for command in ("", " ", "echo\x00"):
            with self.subTest(command=command):
                self.assertTrue(self.run_shell(command)["isError"])
