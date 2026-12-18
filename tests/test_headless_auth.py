import unittest
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from connect import OAuth


class HeadlessAuthTests(unittest.TestCase):
    def test_sign_in_and_renew_use_the_same_hidden_password(self):
        host = OAuth("https://example.test", "test-laptop", True, "host@example.test")
        passphrase = "Passphrase for offline tests"
        with patch("connect.getpass.getpass", return_value=passphrase) as prompt:
            with patch.object(host, "post", return_value={"access_token": "fixture"}) as post:
                self.assertEqual(host.sign_in(), {"access_token": "fixture"})
                self.assertEqual(host.refresh({"access_token": "fixture"}), {"access_token": "fixture"})
                prompt.assert_called_once_with("Headless password: ")
                self.assertEqual(post.call_count, 2)
                post.assert_called_with("/api/host/session", {
                    "account": "host@example.test", "password": passphrase, "device": "test-laptop",
                })

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW") and hasattr(os, "getuid"), "POSIX secret file only")
    def test_file_must_be_private(self):
        host = OAuth("https://example.test", "test-laptop", True, "host@example.test")
        with TemporaryDirectory() as folder:
            secret = Path(folder) / "test-password"
            secret.write_text("Passphrase for offline tests\n")
            secret.chmod(0o644)
            with patch.dict("connect.os.environ", {"LC_HEADLESS_PASSWORD_FILE": str(secret)}):
                with patch.object(host, "post") as post:
                    with self.assertRaises(ValueError):
                        host.sign_in()
                    post.assert_not_called()
                    secret.chmod(0o600)
                    host.sign_in()
                    self.assertEqual(post.call_args.args[1]["password"], "Passphrase for offline tests")


if __name__ == "__main__":
    unittest.main()
