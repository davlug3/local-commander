import json
import os
import stat
import tempfile
import unittest
from unittest.mock import patch

from connect import OAuth


class OAuthTokenStorageTests(unittest.TestCase):
    def test_headless_refresh_token_is_saved_private_and_without_access_token(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"XDG_DATA_HOME": directory}):
            oauth = OAuth("https://relay.example", "colab", headless=True)
            oauth.client_id = "client-123"
            oauth.save_tokens({"access_token": "short-lived", "refresh_token": "long-lived"})

            self.assertTrue(oauth.token_path.is_file())
            self.assertEqual(stat.S_IMODE(oauth.token_path.stat().st_mode), 0o600)
            stored = json.loads(oauth.token_path.read_text(encoding="utf-8"))
            self.assertEqual(stored, {"client_id": "client-123", "refresh_token": "long-lived"})

            restored = OAuth("https://relay.example", "colab", headless=True)
            self.assertEqual(restored.load_tokens(), stored)
            self.assertEqual(restored.client_id, "client-123")

    def test_clear_tokens_removes_saved_refresh_credential(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"XDG_DATA_HOME": directory}):
            oauth = OAuth("https://relay.example", "colab", headless=True)
            oauth.client_id = "client-123"
            oauth.save_tokens({"refresh_token": "long-lived"})
            oauth.clear_tokens()
            self.assertFalse(oauth.token_path.exists())


if __name__ == "__main__":
    unittest.main()
