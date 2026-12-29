#!/usr/bin/env bash
set -euo pipefail

main() {
    command -v python3 >/dev/null || { echo 'Python 3 is required.' >&2; return 1; }
    local dir="${LOCAL_COMMANDER_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/local-commander}"
    local staging
    umask 077
    mkdir -p -- "$dir"
    staging=$(mktemp -d "$dir/.install.XXXXXXXX")
    trap 'rm -rf -- "$staging"' RETURN
    cat > "$staging/server.py" <<'LOCAL_COMMANDER_PYTHON'
"""Local Commander MCP server using newline-delimited JSON-RPC over stdio."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

MAX_OUTPUT = 8192
PROTOCOLS = {"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}
DEFAULT_COMMANDS = {
    "python_version": [sys.executable, "--version"],
    "git_status": ["git", "--no-optional-locks", "status", "--short", "--branch"],
}
WORKSPACE = Path(os.environ.get("LOCAL_COMMANDER_WORKSPACE", os.getcwd())).resolve()


def load_commands():
    config = os.environ.get("LOCAL_COMMANDER_CONFIG")
    if not config:
        return DEFAULT_COMMANDS
    commands = json.loads(Path(config).read_text(encoding="utf-8"))
    if not isinstance(commands, dict) or not commands:
        raise ValueError("Expected an object mapping tool names to argv arrays.")
    for name, argv in commands.items():
        if not name or not isinstance(argv, list) or not argv or not all(
            isinstance(item, str) and item and "\0" not in item for item in argv
        ):
            raise ValueError(f"Invalid command configuration for {name!r}.")
    return commands


def run_command(argv):
    with tempfile.TemporaryFile() as output:
        try:
            process = subprocess.run(
                argv, cwd=WORKSPACE, stdin=subprocess.DEVNULL,
                stdout=output, stderr=subprocess.STDOUT, timeout=15,
                shell=False,
            )
            status = f"Exit code {process.returncode}"
            failed = process.returncode != 0
        except subprocess.TimeoutExpired:
            status, failed = "Timed out after 15 seconds.", True
        except OSError as error:
            return {"content": [{"type": "text", "text": str(error)}], "isError": True}
        output.seek(0)
        data = output.read(MAX_OUTPUT + 1)
    message = status + "\n" + data[:MAX_OUTPUT].decode("utf-8", errors="replace")
    if len(data) > MAX_OUTPUT:
        message += "\n[Output truncated]"
    return {"content": [{"type": "text", "text": message}], "isError": failed}


def handle(request, commands):
    request_id = request.get("id")
    method = request.get("method")
    if "id" not in request:
        return None
    reply = {"jsonrpc": "2.0", "id": request_id}
    params = request.get("params", {})
    if not isinstance(params, dict):
        return {**reply, "error": {"code": -32602, "message": "Invalid parameters"}}
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {
            "protocolVersion": version if isinstance(version, str) and version in PROTOCOLS else "2025-06-18",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "local-commander", "version": "0.1.0"},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [{
            "name": "run_local_tool",
            "description": "Run a command configured by the local machine owner in the designated workspace.",
            "inputSchema": {
                "type": "object",
                "properties": {"tool": {"type": "string", "enum": sorted(commands)}},
                "required": ["tool"],
                "additionalProperties": False,
            },
        }]}
    elif method == "tools/call":
        arguments = params.get("arguments")
        if (
            params.get("name") != "run_local_tool"
            or not isinstance(arguments, dict)
            or set(arguments) != {"tool"}
            or not isinstance(arguments["tool"], str)
            or arguments["tool"] not in commands
        ):
            return {**reply, "error": {"code": -32602, "message": "Choose a configured local tool."}}
        result = run_command(commands[arguments["tool"]])
    else:
        return {**reply, "error": {"code": -32601, "message": "Method not found"}}
    return {**reply, "result": result}


def main():
    commands = load_commands()
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
                reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid request"}}
            else:
                reply = handle(request, commands)
        if reply is not None:
            print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    main()
LOCAL_COMMANDER_PYTHON
    cat > "$staging/connect.py" <<'LOCAL_COMMANDER_CONNECT'
"""Sign in through the browser or a one-time headless token, then run Local Commander tools."""

import argparse
import base64
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
import json
import io
from pathlib import Path
import getpass
import os
import re
import signal
import socket
import shutil
import subprocess
import tempfile
from threading import RLock, Thread
from uuid import uuid4
import secrets
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import webbrowser

from server import DEFAULT_COMMANDS, WORKSPACE, run_command


def terminal_message(title, *lines, color="36"):
    stream = sys.stderr
    colored = stream.isatty() and "NO_COLOR" not in os.environ and os.environ.get("TERM") != "dumb"
    heading = f"\x1b[1;{color}m{title}\x1b[0m" if colored else title
    divider = "-" * 40
    print("\n" + heading, divider, *lines, divider, sep="\n", file=stream, flush=True)


def terminal_result(title, result, *details):
    text = result["content"][0]["text"]
    safe_text = "".join(
        char if char.isprintable() or char in "\n\t" else ascii(char)[1:-1]
        for char in text
    )
    terminal_message(title, *details, "", safe_text.rstrip("\n") or "(No output)",
                     color="31" if result["isError"] else "32")


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def open_sign_in_browser(url):
    termux_opener = shutil.which("termux-open-url")
    if termux_opener:
        try:
            result = subprocess.run([termux_opener, url], check=False, timeout=5)
            if result.returncode == 0:
                return
        except (OSError, subprocess.TimeoutExpired):
            pass
    try:
        webbrowser.open(url)
    except webbrowser.Error:
        pass


class OAuth:
    def __init__(self, origin, device="default", headless=False, force_reauth=False):
        self.origin = origin
        self.device = device
        self.headless = headless
        self.force_reauth = force_reauth
        self.callback_path = "/callback" if device == "default" else f"/callback/{device}"
        self.resource = origin + "/mcp"
        self.opener = build_opener(NoRedirects())
        configured_data_home = Path(os.environ.get("XDG_DATA_HOME", ""))
        data_home = configured_data_home if str(configured_data_home) and configured_data_home.is_absolute() else Path.home() / ".local" / "share"
        self.token_path = data_home / "local-commander" / "auth" / (device + ".json")

    def post(self, path, data, access_token=None, form=False, heartbeat=False):
        headers = {"User-Agent": "LocalCommander/0.3", "Accept": "application/json"}
        if heartbeat:
            headers["X-Local-Commander-Heartbeat"] = "1"
        if access_token:
            headers["Authorization"] = "Bearer " + access_token
        if form:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            body = urlencode(data).encode()
        else:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data).encode()
        request = Request(self.origin + path, data=body, headers=headers)
        with self.opener.open(request, timeout=10) as response:
            return None if response.status == 204 else json.loads(response.read(65_536))

    def load_tokens(self):
        try:
            tokens = json.loads(self.token_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(tokens, dict) or not isinstance(tokens.get("client_id"), str) or not isinstance(tokens.get("refresh_token"), str):
            return None
        self.client_id = tokens["client_id"]
        return tokens

    def save_tokens(self, tokens):
        refresh_token = tokens.get("refresh_token")
        if not isinstance(refresh_token, str) or not refresh_token:
            return
        self.token_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self.token_path.parent, 0o700)
        except OSError:
            pass
        payload = json.dumps({"client_id": self.client_id, "refresh_token": refresh_token})
        descriptor = os.open(self.token_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(payload)
        try:
            os.chmod(self.token_path, 0o600)
        except OSError:
            pass

    def clear_tokens(self):
        try:
            self.token_path.unlink()
        except FileNotFoundError:
            pass

    def sign_in(self):
        enrollment_key = os.environ.get("LOCAL_COMMANDER_KEY", "").strip()
        if self.headless:
            if enrollment_key:
                if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", enrollment_key):
                    raise ValueError("LOCAL_COMMANDER_KEY must be a token generated in the relay /admin page.")
            else:
                if self.force_reauth:
                    self.clear_tokens()
                cached = self.load_tokens()
                if cached:
                    try:
                        return self.refresh(cached)
                    except HTTPError as error:
                        if error.code not in (400, 401, 403):
                            raise
                        self.clear_tokens()
                raise ValueError("Set LOCAL_COMMANDER_KEY to a token generated in the relay /admin page (or run once with it to cache a session).")
        elif self.force_reauth:
            self.clear_tokens()
        state = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
        if self.headless:
            redirect = f"{self.origin}/headless/{self.device}"
            self.prepare_sign_in(redirect, state, challenge)
            try:
                result = self.post("/headless/authorize", {
                    "client_id": self.client_id,
                    "redirect_uri": redirect,
                    "resource": self.resource,
                    "response_type": "code",
                    "scope": "host:connect",
                    "state": state,
                    "code_challenge": challenge,
                    "code_challenge_method": "S256",
                    "enrollment_token": enrollment_key,
                })
            except HTTPError as error:
                if error.code not in (400, 401, 403, 413):
                    raise
                detail_code = ""
                expected_device = ""
                try:
                    payload = json.loads(error.read(4096).decode("utf-8", "replace"))
                    if isinstance(payload, dict):
                        detail_code = str(payload.get("error") or "")
                        expected_device = str(payload.get("expectedDevice") or "")
                except (ValueError, OSError):
                    pass
                finally:
                    error.close()
                if detail_code == "device_mismatch" and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,31}", expected_device):
                    raise ValueError(
                        f"This token was minted for device '{expected_device}', not '{self.device}'. "
                        f"The token was not consumed — re-run with --device {expected_device} "
                        f"(or mint a new token in /admin for '{self.device}')."
                    ) from None
                if detail_code == "token_expired":
                    raise ValueError(
                        "LOCAL_COMMANDER_KEY expired (tokens last 5 minutes). "
                        f"Mint a fresh token in /admin for device '{self.device}' and run within 5 minutes."
                    ) from None
                if detail_code == "token_already_used":
                    raise ValueError(
                        "LOCAL_COMMANDER_KEY was already used (one-time token). "
                        "If this device is already enrolled, unset LOCAL_COMMANDER_KEY to reuse its saved session; "
                        f"otherwise mint a fresh token in /admin for '{self.device}'."
                    ) from None
                if detail_code == "unknown_token":
                    raise ValueError(
                        "LOCAL_COMMANDER_KEY is not recognized (wrong/incomplete token, or replaced by a newer token). "
                        f"Mint a fresh token in /admin for device '{self.device}' and copy it immediately."
                    ) from None
                if error.code == 400:
                    raise ValueError(
                        f"Relay rejected headless authorization (HTTP 400 {detail_code or 'invalid_request'}), "
                        "not necessarily the token. Reinstall with /install to update the client; "
                        "if grant creation failed the token is consumed — mint a fresh one in /admin."
                    ) from None
                raise ValueError(
                    f"LOCAL_COMMANDER_KEY was rejected (HTTP {error.code}{' ' + detail_code if detail_code else ''}). "
                    f"Mint a fresh token in /admin for device '{self.device}'."
                ) from None
            if result.get("state") != state or not result.get("code"):
                raise ValueError("Headless authorization returned an invalid response.")
            tokens = self.exchange_code(redirect, result["code"], verifier)
            self.save_tokens(tokens)
            return tokens
        callback = {}
        callback_path = self.callback_path

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                values = parse_qs(url.query)
                if url.path != callback_path or values.get("state") != [state]:
                    self.send_error(400, "Invalid sign-in callback")
                    return
                callback.update(values)
                self.send_response(200)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.end_headers()
                self.wfile.write(b"Return to your Local Commander terminal.")

        with HTTPServer(("127.0.0.1", 0), Handler) as listener:
            listener.timeout = 1
            redirect = f"http://127.0.0.1:{listener.server_port}{callback_path}"
            login = self.prepare_sign_in(redirect, state, challenge)
            terminal_message("Local Commander | Sign in", "Open this URL on this device:", login)
            open_sign_in_browser(login)
            deadline = time.monotonic() + 300
            while not callback and time.monotonic() < deadline:
                listener.handle_request()

        if len(callback.get("code", [])) != 1 or callback.get("iss") != [self.origin]:
            raise ValueError("Sign-in was denied, timed out, or returned an invalid issuer.")
        return self.exchange_code(redirect, callback["code"][0], verifier)

    def prepare_sign_in(self, redirect, state, challenge):
        registration = self.post("/register", {
            "client_name": "Local Commander host",
            "redirect_uris": [redirect],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        })
        self.client_id = registration["client_id"]
        return self.origin + "/authorize?" + urlencode({
            "client_id": self.client_id, "redirect_uri": redirect, "resource": self.resource,
            "response_type": "code", "scope": "host:connect", "state": state,
            "code_challenge": challenge, "code_challenge_method": "S256",
        })

    def exchange_code(self, redirect, code, verifier):
        return self.post("/token", {
            "grant_type": "authorization_code", "client_id": self.client_id,
            "redirect_uri": redirect, "code": code, "code_verifier": verifier,
            "resource": self.resource,
        }, form=True)

    def refresh(self, tokens):
        if not tokens.get("refresh_token"):
            raise ValueError("No refresh token is available; enroll this device again.")
        refreshed = self.post("/token", {
            "grant_type": "refresh_token", "client_id": self.client_id,
            "refresh_token": tokens["refresh_token"], "resource": self.resource,
        }, form=True)
        refreshed.setdefault("refresh_token", tokens["refresh_token"])
        if self.headless:
            self.save_tokens(refreshed)
        return refreshed


def tool_result(text, failed=False):
    return {"content": [{"type": "text", "text": text}], "isError": failed}


UI_STYLES = """:root {
  color-scheme: light;
  --bg: #faf9f6;
  --card: #f0efe9;
  --ink: #222821;
  --muted: #515b51;
  --edge: #d2d4cb;
  --accent: #204d3b;
  --mono: ui-monospace, "SFMono-Regular", Consolas, monospace;
  font: 16px/1.55 system-ui, sans-serif;
  background: var(--bg);
  color: var(--ink);
}
* { box-sizing: border-box; }
body { margin: 0; padding: 0 clamp(20px, 6vw, 64px); }
main { max-width: 68rem; margin: 0 auto; padding: clamp(24px, 5vh, 48px) 0 72px; }
.auth main { max-width: 29rem; padding-top: clamp(30px, 12vh, 120px); }
.auth h1 { margin-top: 32px; }
.auth form { margin-top: 24px; }
.brand { display: flex; align-items: center; gap: .65rem; padding-bottom: 17px;
  border-bottom: 1px solid var(--edge); font: 600 .85rem/1.4 var(--mono); }
.mark { color: var(--accent); }
h1, h2 { line-height: 1.18; text-wrap: balance; }
h1 { font-size: clamp(1.85rem, 5vw, 2.65rem); letter-spacing: -.035em; margin: 28px 0 10px; }
h2 { font-size: 1.15rem; margin: 28px 0 8px; }
p { color: var(--muted); margin: 0 0 20px; overflow-wrap: anywhere; }
form { display: grid; gap: 9px; margin: 0; }
label { font-size: .9rem; font-weight: 650; }
button, input, textarea { font: inherit; min-height: 44px; border-radius: 6px; }
button, input, textarea { padding: 8px 13px; }
input, textarea, pre { color: var(--ink); background: var(--card); border: 1px solid var(--edge); }
input, textarea { width: 100%; min-width: 0; }
textarea { font-family: var(--mono); overflow-wrap: anywhere; resize: vertical; }
button { cursor: pointer; background: transparent; color: var(--accent);
  border: 1px solid var(--accent); font-weight: 650; }
button:hover { background: var(--card); }
button:disabled { opacity: .65; cursor: wait; }
button.primary, #sign-in { background: var(--accent); color: #fff; }
button.primary:hover, #sign-in:hover { background: #174031; }
a { color: var(--accent); text-underline-offset: .19em; overflow-wrap: anywhere; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.separator { display: flex; align-items: center; gap: 12px; margin: 16px 0; color: var(--muted); font-size: .85rem; }
.separator::before, .separator::after { content: ""; height: 1px; flex: 1; background: var(--edge); }
details { margin-top: 20px; border-top: 1px solid var(--edge); color: var(--muted); font-size: .9rem; }
summary { min-height: 44px; cursor: pointer; padding: 11px 0; }
code { font-family: var(--mono); overflow-wrap: anywhere; }
ul { list-style: none; padding: 0; margin: 12px 0 0; }
li { border-bottom: 1px solid var(--edge); padding: 12px 0; overflow-wrap: anywhere; }
li a { display: inline-flex; align-items: center; min-height: 44px; margin: -9px 8px -9px 0; }
pre { font: .875rem/1.6 var(--mono); padding: clamp(12px, 3vw, 24px);
  min-height: 45vh; border-radius: 4px; white-space: pre-wrap; overflow-wrap: anywhere; }
#state { color: var(--accent); }
#device, #workspace { font-family: var(--mono); }
.pair-actions { display: grid; justify-items: start; gap: 14px; margin-top: 26px; }
.pair-actions textarea { resize: none; background: transparent; }
.pair-actions textarea[data-pin] {
  padding: 15px .45rem 15px .8rem; overflow: hidden;
  border: 0; border-block: 1px solid var(--edge); border-radius: 0;
  font-size: clamp(1.75rem, 8vw, 3rem); line-height: 1.25; font-weight: 600;
  letter-spacing: .18em; font-variant-numeric: tabular-nums; text-align: center;
}
.pair-actions button { background: var(--accent); color: #fff; padding-inline: 18px; }
.pair-actions button:hover { background: #174031; }
[hidden] { display: none !important; }"""

JOB_CONSOLE = """<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander · Job console</title>
<style>__LC_UI_STYLES__</style>
<body><main>
<div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander</div>
<h1>Job console</h1>
<p id="state" role="status">Connecting…</p>
<pre id="output" tabindex="0" aria-label="Command output"></pre>
</main>
<script>
const state = document.querySelector("#state");
const output = document.querySelector("#output");
async function refresh() {
  try {
    const response = await fetch(location.pathname + "/status", { cache: "no-store" });
    if (response.status === 404) {
      state.textContent = "This job is no longer available.";
      return;
    }
    if (!response.ok) throw new Error("Request failed");
    const result = await response.json();
    const following = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24;
    if (state.textContent !== result.state) state.textContent = result.state;
    if (output.textContent !== result.output) output.textContent = result.output;
    if (following) window.scrollTo(0, document.documentElement.scrollHeight);
    if (result.state !== "Running") return;
  } catch {
    state.textContent = "Connection lost. Reconnecting…";
  }
  setTimeout(refresh, 1000);
}
refresh();
</script>
</html>""".replace("__LC_UI_STYLES__", UI_STYLES)


DASHBOARD = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander dashboard</title><style>__LC_UI_STYLES__</style><body><main><div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander</div><h1>Local dashboard</h1><p id="device"></p><p id="workspace"></p>
<h2>Background jobs</h2><p id="status" role="status">Connecting…</p><ul id="jobs"></ul></main>
<script>
let previous = "";
async function refresh() {
  try {
    const response = await fetch(location.pathname + "/status");
    if (!response.ok) throw new Error();
    const data = await response.json();
    document.querySelector("#device").textContent = "Device: " + data.device;
    document.querySelector("#workspace").textContent = "Workspace: " + data.workspace;
    const next = JSON.stringify(data.jobs);
    if (next !== previous) {
      document.querySelector("#jobs").replaceChildren(...data.jobs.map(job => {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = "/jobs/" + encodeURIComponent(job.id);
        link.textContent = job.id;
        li.append(link, " · " + job.state);
        return li;
      }));
      previous = next;
    }
    const status = document.querySelector("#status");
    const message = data.jobs.length ? "" : "No background jobs yet.";
    if (status.textContent !== message) status.textContent = message;
  } catch { document.querySelector("#status").textContent = "Connection lost. Reconnecting…"; }
  setTimeout(refresh, 1000);
}
refresh();
</script></html>""".replace("__LC_UI_STYLES__", UI_STYLES)


def start_job_console(jobs, device="default"):
    dashboard_path = "/dashboard/" + secrets.token_urlsafe(24)
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            host = f"127.0.0.1:{self.server.server_port}"
            parts = self.path.split("/")
            if self.headers.get("Host") != host:
                self.send_error(404)
                return
            if self.path == dashboard_path:
                body, content_type = DASHBOARD, "text/html; charset=utf-8"
            elif self.path == dashboard_path + "/status":
                body = json.dumps({"device": device, "workspace": str(WORKSPACE), "jobs": jobs.list_jobs()})
                content_type = "application/json"
            else:
                if (len(parts) not in (3, 4) or parts[:2] != ["", "jobs"]
                        or (len(parts) == 4 and parts[3] != "status")):
                    self.send_error(404)
                    return
                result = jobs.snapshot(parts[2])
                if result is None:
                    self.send_error(404)
                    return
                if len(parts) == 4:
                    state, output, _ = result
                    body = json.dumps({"state": state, "output": output})
                    content_type = "application/json"
                else:
                    body, content_type = JOB_CONSOLE, "text/html; charset=utf-8"
            payload = body.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                             "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(payload)

    try:
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    except OSError:
        terminal_message("Live job console unavailable", "Could not open a localhost port.", color="33")
        return None
    Thread(target=server.serve_forever, daemon=True).start()
    terminal_message("Local dashboard", f"http://127.0.0.1:{server.server_port}{dashboard_path}")
    return server


class ShellJobs:
    def __init__(self):
        self.jobs = {}
        self.reported = set()
        self.lock = RLock()
        self.console = None

    def start(self, argv):
        with self.lock:
            return self.start_job(argv)

    def start_job(self, argv):
        if len(self.jobs) >= 16:
            for job_id, (process, output) in self.jobs.items():
                if process.poll() is not None:
                    self.report_completed()
                    output.close()
                    self.reported.discard(job_id)
                    del self.jobs[job_id]
                    break
            else:
                return tool_result("All 16 background job slots are busy.", True)
        output = tempfile.TemporaryFile()
        try:
            process = subprocess.Popen(
                argv, cwd=WORKSPACE, stdin=subprocess.DEVNULL, stdout=output,
                stderr=subprocess.STDOUT, start_new_session=True,
            )
        except OSError as error:
            output.close()
            return tool_result(f"Could not start background command: {error}", True)
        job_id = uuid4().hex
        self.jobs[job_id] = (process, output)
        details = [f"Job ID: {job_id}"]
        if self.console:
            details.extend(("", f"Live console: http://127.0.0.1:{self.console.server_port}/jobs/{job_id}"))
        terminal_message("Background job started", *details, color="32")
        return tool_result(f"Background job started. Job ID: {job_id}")

    def list_jobs(self):
        with self.lock:
            entries = []
            for job_id, (process, _) in reversed(self.jobs.items()):
                code = process.poll()
                state = "Running" if code is None else f"Finished with exit code {code}"
                entries.append({"id": job_id, "state": state})
            return entries

    def snapshot(self, job_id):
        with self.lock:
            if not isinstance(job_id, str) or job_id not in self.jobs:
                return None
            process, output = self.jobs[job_id]
            code = process.poll()
            size = os.fstat(output.fileno()).st_size
            tail = os.pread(output.fileno(), 8192, max(0, size - 8192))
        summary = "Running" if code is None else f"Finished with exit code {code}"
        text = tail.decode("utf-8", errors="replace")
        if size > 8192:
            text = "[Showing the last 8192 bytes]\n" + text
        return summary, text, code not in (None, 0)

    def status(self, job_id):
        result = self.snapshot(job_id)
        if result is None:
            return tool_result("Unknown background job in this client session.", True)
        summary, output, failed = result
        return tool_result(summary + "\n" + output, failed)

    def report_completed(self):
        for job_id, (process, _) in self.jobs.items():
            if job_id not in self.reported and process.poll() is not None:
                terminal_result("Background job finished", self.status(job_id), f"Job ID: {job_id}")
                self.reported.add(job_id)

    def close(self):
        if self.console:
            self.console.shutdown()
            self.console.server_close()
        with self.lock:
            self.close_jobs()

    def close_jobs(self):
        for process, output in self.jobs.values():
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
            output.close()
        self.jobs.clear()


def read_image(job, roots):
    """Only transmit images beneath directories explicitly enabled on the host."""
    if not roots:
        return tool_result("Image access is disabled. Restart with --image-root DIRECTORY.", True)
    value = job.get("path")
    size = job.get("max_size", 1024)
    if not isinstance(value, str) or not value or len(value) > 4096 or "\0" in value or type(size) is not int or not 128 <= size <= 1536:
        return tool_result("Invalid image path or size.", True)
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return tool_result("Image support requires Pillow on the host.", True)
    try:
        path = Path(value).expanduser().resolve(strict=True)
        if not any(path.is_relative_to(root) for root in roots):
            return tool_result("Image is outside the approved directories.", True)
        if not path.is_file() or path.stat().st_size > 32 * 1024 * 1024:
            return tool_result("Image must be a regular file no larger than 32 MiB.", True)
        with Image.open(path, formats=["PNG", "JPEG", "WEBP"]) as source:
            if source.width * source.height > 40_000_000:
                return tool_result("Image exceeds the 40 megapixel limit.", True)
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.thumbnail((size, size), Image.Resampling.LANCZOS)
            while True:
                buffer = io.BytesIO()
                image.save(buffer, format="JPEG", quality=85)
                data = buffer.getvalue()
                if len(data) <= 450_000:
                    break
                if max(image.size) <= 128:
                    return tool_result("Image exceeds the transfer limit.", True)
                image.thumbnail((max(128, int(image.width * .8)), max(128, int(image.height * .8))), Image.Resampling.LANCZOS)
        return {"content": [{"type": "text", "text": f"Image preview: {image.width} x {image.height}"},
                            {"type": "image", "data": base64.b64encode(data).decode("ascii"), "mimeType": "image/jpeg"}], "isError": False}
    except (OSError, ValueError, Image.DecompressionBombError):
        return tool_result("Could not read or decode the requested image.", True)


def run_job(job, jobs=None, image_roots=()):
    tool = job.get("tool")
    if tool == "read_image":
        return read_image(job, image_roots)
    if tool == "get_shell_job_status":
        return jobs.status(job.get("job_id"))
    if tool == "run_shell_command":
        command = job.get("command")
        if not isinstance(command, str) or not command.strip() or len(command) > 65536 or "\0" in command:
            return tool_result("Invalid shell command.", True)
        mode = job.get("mode", "foreground")
        if mode not in ("foreground", "background"):
            return tool_result("Invalid shell execution mode.", True)
        execute = jobs.start if mode == "background" else run_command
        bash = shutil.which("bash")
        if not bash:
            return tool_result("Bash was not found on the host PATH.", True)
        argv = [bash, "--noprofile", "--norc", "-c", command]
        terminal_message("Running session-approved shell command",
                         f"Mode: {mode}", f"Workspace: {json.dumps(str(WORKSPACE))}",
                         f"Command: {json.dumps(command)}", color="32")
        return execute(argv)
    command = DEFAULT_COMMANDS.get(tool)
    if command is None:
        return tool_result("Unknown local tool.", True)
    if tool == "git_status":
        command = [command[0], "-c", "core.fsmonitor=false", *command[1:]]
    return run_command(command)


def confirm_session_shell(origin):
    phrase = "approve all " + secrets.token_hex(3)
    try:
        with open("/dev/tty", encoding="utf-8") as terminal:
            terminal_message("Session-wide shell approval", f"Relay: {origin}",
                             f"Workspace: {json.dumps(str(WORKSPACE))}", "",
                             "Authorized clients can run any Bash command as your user using",
                             "authorized clients can run any Bash command as your user until you stop this client.", "",
                             f"Type {phrase} to enable it.", color="33")
            return terminal.readline().strip() == phrase
    except OSError:
        return False


def hostname_device():
    return re.sub(r"[^a-z0-9-]+", "-", socket.gethostname().lower()).lstrip("-")[:32].rstrip("-")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("relay", help="Origin of your Cloudflare Worker")
    parser.add_argument("--device", help="Unique device name (defaults to the computer hostname)")
    parser.add_argument("--headless", action="store_true", help="Sign in using a one-time enrollment token without a browser and enable session shell non-interactively")
    parser.add_argument("--reauth", action="store_true", help="Discard the saved headless session before signing in")
    parser.add_argument("--image-root", action="append", default=[], help="Explicitly authorize image reads beneath this directory (repeatable)")
    args = parser.parse_args()
    try:
        args.image_root = [Path(p).expanduser().resolve(strict=True) for p in args.image_root]
        if not all(p.is_dir() for p in args.image_root):
            parser.error("Image roots must be directories")
    except OSError:
        parser.error("Image root does not exist")
    if args.device is None:
        args.device = hostname_device()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,31}", args.device):
        parser.error("--device must start with a lowercase letter or digit and contain at most 32 letters, digits or hyphens")
    url = urlsplit(args.relay.rstrip("/"))
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.path or url.query or url.fragment:
        parser.error("Provide an HTTPS origin with no path.")
    origin = f"https://{url.netloc.lower()}"
    oauth = OAuth(origin, args.device, args.headless, args.reauth)
    if args.headless:
        terminal_message("Headless shell enabled", "Session-wide shell commands are pre-authorized by headless enrollment.", color="33")
    elif not confirm_session_shell(origin):
        sys.exit("Session-wide shell access was not approved.")
    tokens = oauth.sign_in()
    terminal_message("Signed in. Polling for tools", f"Relay: {origin}", f"Device: {args.device}",
                     f"Workspace: {json.dumps(str(WORKSPACE))}", "Press Ctrl-C to stop.", color="32")
    jobs = ShellJobs()
    jobs.console = start_job_console(jobs, args.device)
    try:
        return poll(oauth, tokens, args, jobs)
    finally:
        jobs.close()


def poll(oauth, tokens, args, jobs):
    next_heartbeat = 0
    while True:
        try:
            jobs.report_completed()
            poll_started = time.monotonic()
            heartbeat = poll_started >= next_heartbeat
            job = oauth.post("/mcp/host/poll", {}, tokens["access_token"], heartbeat=heartbeat)
            if heartbeat:
                next_heartbeat = poll_started + 30
            if job:
                result = run_job(job, jobs, args.image_root)
                if job.get("tool") != "get_shell_job_status" and (
                    job.get("mode") != "background" or result["isError"]
                ):
                    terminal_result("Command result", result)
                oauth.post("/mcp/host/result", {
                    "id": job["id"],
                    "text": result["content"][0]["text"],
                    "failed": result["isError"],
                    **({"image": result["content"][1]} if len(result["content"]) > 1 else {}),
                }, tokens["access_token"])
        except HTTPError as error:
            if error.code == 401:
                try:
                    tokens = oauth.refresh(tokens)
                except HTTPError as refresh_error:
                    if refresh_error.code in {400, 401, 403}:
                        oauth.clear_tokens()
                        sys.exit("The saved headless session expired. Mint a new token in /admin and restart with LOCAL_COMMANDER_KEY set.")
                    raise
                continue
            if error.code == 403:
                terminal_message("Device access denied", "If the device was revoked or re-enrolled, mint a new token in /admin and restart with LOCAL_COMMANDER_KEY set.", color="31")
                raise
            if error.code == 404:
                raise
            terminal_message("Relay request failed", json.dumps(str(error)), color="31")
        except (ValueError, KeyError, URLError, TimeoutError) as error:
            terminal_message("Relay request failed", json.dumps(str(error)), color="31")
        time.sleep(5)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
    except (ValueError, KeyError, OSError) as error:
        sys.exit(f"Local Commander: {error}")
LOCAL_COMMANDER_CONNECT
    python3 "$staging/connect.py" --help >/dev/null
    python3 "$staging/server.py" </dev/null
    rm -rf -- "$staging/__pycache__"
    mv -f -- "$staging/server.py" "$dir/server.py"
    mv -f -- "$staging/connect.py" "$dir/connect.py"
    printf 'Installed Local Commander. Use this MCP command with tunnel-client:\n'
    printf 'python3 %q\n' "$dir/server.py"
    printf 'For the Cloudflare relay: python3 %q https://YOUR-WORKER.workers.dev\n' "$dir/connect.py"
}
main "$@"
