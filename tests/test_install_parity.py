from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent


class InstallerParityTests(unittest.TestCase):
    def test_embedded_connect_script_matches_source(self):
        installer = (ROOT / "install.sh").read_text(encoding="utf-8")
        marker = "cat > \"$staging/connect.py\" <<'LOCAL_COMMANDER_CONNECT'\n"
        start = installer.index(marker) + len(marker)
        end = installer.index("\nLOCAL_COMMANDER_CONNECT\n", start)
        embedded = installer[start:end] + "\n"
        expected = (ROOT / "connect.py").read_text(encoding="utf-8")
        self.assertEqual(embedded, expected)


if __name__ == "__main__":
    unittest.main()
