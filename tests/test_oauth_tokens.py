import io
import json
import os
import stat
import sys
import tempfile
import unittest
from urllib.error import HTTPError
from unittest.mock import patch

import connect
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


class HeadlessKeyPrecedenceTests(unittest.TestCase):
    def run_with_env(self, env, callback):
        with tempfile.TemporaryDirectory() as directory:
            clean_env = {k: v for k, v in os.environ.items() if k != "LOCAL_COMMANDER_KEY"}
            clean_env["XDG_DATA_HOME"] = directory
            clean_env.update(env)
            with patch.dict(os.environ, clean_env, clear=True):
                callback(OAuth("https://relay.example", "colab", headless=True))

    def test_local_commander_key_overrides_cached_refresh_token(self):
        def check(oauth):
            oauth.client_id = "cached-client"
            oauth.save_tokens({"refresh_token": "cached-refresh"})
            token = "K" * 43

            def prepare(redirect, state, challenge):
                oauth.client_id = "fresh-client"
                return oauth.origin + "/authorize"

            def post(path, data, access_token=None, form=False):
                self.assertEqual(path, "/headless/authorize")
                self.assertEqual(data["enrollment_token"], token)
                self.assertEqual(data["scope"], "host:connect")
                return {"state": data["state"], "code": "auth-code"}

            with patch.object(oauth, "prepare_sign_in", side_effect=prepare), \
                 patch.object(oauth, "post", side_effect=post), \
                 patch.object(oauth, "exchange_code", return_value={"access_token": "a", "refresh_token": "fresh-refresh"}) as exchange, \
                 patch.object(oauth, "refresh", side_effect=AssertionError("cached refresh must not be used")):
                tokens = oauth.sign_in()

            self.assertEqual(tokens["refresh_token"], "fresh-refresh")
            self.assertEqual(exchange.call_count, 1)
            self.assertEqual(oauth.load_tokens()["refresh_token"], "fresh-refresh")

        self.run_with_env({"LOCAL_COMMANDER_KEY": "  " + "K" * 43 + "  "}, check)

    def test_cached_refresh_token_used_when_key_unset(self):
        def check(oauth):
            oauth.client_id = "cached-client"
            oauth.save_tokens({"refresh_token": "cached-refresh"})
            with patch.object(oauth, "refresh", return_value={"access_token": "a", "refresh_token": "rotated"}) as refresh, \
                 patch.object(oauth, "post", side_effect=AssertionError("network post unexpected")):
                tokens = oauth.sign_in()
            self.assertEqual(tokens["refresh_token"], "rotated")
            self.assertEqual(refresh.call_count, 1)

        self.run_with_env({}, check)

    def test_missing_key_and_cache_fails_with_clear_message(self):
        def check(oauth):
            with self.assertRaises(ValueError) as ctx:
                oauth.sign_in()
            self.assertIn("LOCAL_COMMANDER_KEY", str(ctx.exception))

        self.run_with_env({}, check)

    def test_malformed_key_rejected_before_network(self):
        def check(oauth):
            with patch.object(oauth, "post", side_effect=AssertionError("network post unexpected")):
                with self.assertRaises(ValueError) as ctx:
                    oauth.sign_in()
            self.assertIn("LOCAL_COMMANDER_KEY", str(ctx.exception))

        self.run_with_env({"LOCAL_COMMANDER_KEY": "too-short"}, check)

    def test_rejected_enrollment_reports_admin_hint(self):
        def check(oauth):
            def prepare(*_args):
                oauth.client_id = "client-1"
                return "url"

            def reject(*_args, **_kwargs):
                raise HTTPError("https://relay.example/headless/authorize", 403, "Forbidden", {}, io.BytesIO(b"{}"))

            with patch.object(oauth, "prepare_sign_in", side_effect=prepare), \
                 patch.object(oauth, "post", side_effect=reject):
                with self.assertRaises(ValueError) as ctx:
                    oauth.sign_in()
            self.assertIn("/admin", str(ctx.exception))
            self.assertIn("LOCAL_COMMANDER_KEY", str(ctx.exception))

        self.run_with_env({"LOCAL_COMMANDER_KEY": "K" * 43}, check)

    def test_specific_server_error_codes_produce_actionable_messages(self):
        cases = [
            (403, {"error": "device_mismatch", "expectedDevice": "laptop"},
             ["minted for device 'laptop'", "not 'colab'", "--device laptop", "not consumed"]),
            (403, {"error": "token_expired"},
             ["expired", "5 minutes", "/admin"]),
            (403, {"error": "token_already_used"},
             ["already used", "unset LOCAL_COMMANDER_KEY", "/admin"]),
            (403, {"error": "unknown_token"},
             ["not recognized", "LOCAL_COMMANDER_KEY", "/admin"]),
            (400, {"error": "invalid_request"},
             ["HTTP 400 invalid_request", "/install"]),
        ]

        for status, body, expected_parts in cases:
            with self.subTest(code=body["error"]):
                def check(oauth, status=status, body=body, expected_parts=expected_parts):
                    def prepare(*_args):
                        oauth.client_id = "client-1"
                        return "url"

                    def reject(*_args, **_kwargs):
                        payload = json.dumps(body).encode()
                        raise HTTPError("https://relay.example/headless/authorize", status, "Error", {}, io.BytesIO(payload))

                    with patch.object(oauth, "prepare_sign_in", side_effect=prepare), \
                         patch.object(oauth, "post", side_effect=reject):
                        with self.assertRaises(ValueError) as ctx:
                            oauth.sign_in()
                    message = str(ctx.exception)
                    for part in expected_parts:
                        self.assertIn(part, message)

                self.run_with_env({"LOCAL_COMMANDER_KEY": "K" * 43}, check)


class HeadlessShellTests(unittest.TestCase):
    def test_headless_main_never_prompts_on_tty(self):
        argv = ["connect.py", "https://relay.example", "--headless", "--device", "colab"]
        with patch.object(sys, "argv", argv), \
             patch("connect.confirm_session_shell", side_effect=AssertionError("/dev/tty prompt must be skipped")), \
             patch("connect.OAuth.sign_in", return_value={"access_token": "a"}), \
             patch("connect.ShellJobs") as jobs_cls, \
             patch("connect.start_job_console", return_value=None), \
             patch("connect.poll", return_value=0):
            jobs_cls.return_value.console = None
            self.assertEqual(connect.main(), 0)

    def test_interactive_main_still_confirms_tty(self):
        argv = ["connect.py", "https://relay.example", "--device", "laptop"]
        with patch.object(sys, "argv", argv), \
             patch("connect.confirm_session_shell", return_value=False) as confirm:
            with self.assertRaises(SystemExit):
                connect.main()
            self.assertEqual(confirm.call_count, 1)


if __name__ == "__main__":
    unittest.main()
