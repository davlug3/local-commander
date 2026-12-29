# Cloudflare relay setup

Deploy a Worker in your Cloudflare account. The Worker handles MCP and OAuth.
The Python client makes outbound HTTPS requests and offers
`git_status` and `python_version`. It can also run Bash
commands after a one-time local session confirmation at startup. Shell access
is always enabled; the workspace defaults to the directory where you launch
the client.

## 1. Deploy the relay

From the repository's `relay/` directory, with Node.js 24 and npm:

```bash
npm ci
npx wrangler login
npx wrangler kv namespace create OAUTH_KV
```

Reuse the namespace ID if you already created it. Copy the ID into `wrangler.toml`. Set `RELAY_ORIGIN` to the exact
origin of your Worker using your Cloudflare Workers subdomain. Use lowercase
and omit the trailing slash. If you change the Worker name, update the origin
to match.

Configure one or both sign-in methods. To keep passphrase sign-in, retain
your existing `OWNER_PASSPHRASE` secret. For a new installation, generate it
with `openssl rand -hex 32` and upload it with:

```bash
npx wrangler secret put OWNER_PASSPHRASE
```

For GitHub sign-in, [register a GitHub OAuth app](https://github.com/settings/applications/new).
Use your Worker origin as its homepage and the same origin plus
`/github/callback` as its authorization callback URL. For the davlug3 deployment,
the callback is `https://local-commander.davlug3.workers.dev/github/callback`.
In the `[vars]` section of `wrangler.toml`, set the app client ID and the
allowed GitHub login. The Worker compares the authenticated GitHub login against
`GITHUB_ALLOWED_ACCOUNT` on every GitHub sign-in. This variable also identifies
the owner account attached to headless device enrollments.

```toml
GITHUB_CLIENT_ID = "YOUR_GITHUB_OAUTH_APP_CLIENT_ID"
GITHUB_ALLOWED_ACCOUNT = "YOUR_GITHUB_LOGIN"
```

Upload the app's client secret through Wrangler. The GitHub button appears
when the client ID and secret are configured.

```bash
npx wrangler secret put GITHUB_CLIENT_SECRET
```

Deploy the Worker after configuring your sign-in method:

```bash
npx wrangler deploy
```

Use one host client per device name. An idle client polls every five seconds, or
about 17,280 requests per day.

## 2. Connect the machine

On the computer that should run the tools:

```bash
curl -fsSL https://raw.githubusercontent.com/davlug3/local-commander/main/install.sh | bash
cd /path/to/your/project
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  https://YOUR-WORKER.workers.dev
```

Replace the placeholder with your Worker origin.

The client opens a browser on your computer. Choose **Sign in with GitHub**
or **Sign in with passphrase**, then return to the terminal. Leave the client running. If you used
`LOCAL_COMMANDER_INSTALL_DIR`, use the path printed by the installer.

On Android, install the [Termux prerequisites](../README.md#android-with-termux)
and run the same host-client command from Termux.

## 3. Connect ChatGPT

In **Plugins → + → Add custom MCP server**, choose the HTTPS connection and
enter your Worker URL with `/mcp` appended. Select OAuth with dynamic client
registration. If the form asks for a scope, use `mcp:read`. Verify the Worker
hostname and choose either configured sign-in method to authorize the plugin. Test it by asking
“Use Local Commander to run `python_version`.”

Stopping the Python client stops local tool execution. The original stdio
server is also available for local Codex and OpenAI Secure MCP Tunnel.

## Shell approval modes

Shell access is always enabled. At startup, type the full `approve all <code>`
phrase shown in the terminal, then sign in. This grants authorized OAuth clients
on the relay permission to run Bash commands as your local user for the lifetime
of that host-client session. Commands are not prompted individually; the
terminal displays each command before it runs. Stop the client to revoke this
session-wide approval.

| Request permission | Behavior |
| --- | --- |
| Omitted | Run without another prompt |
| `once` | Run without another prompt (session-wide approval is active) |
| `session` | Run without another prompt (session-wide approval is active) |

Bash starts in the client workspace and runs with the current user's permissions.
Shell commands can contain up to 65,536 characters per request. Foreground commands have a 15-second execution timeout; returned output is limited to 8 KiB. The host OS may impose a lower argument-size limit for multibyte commands.

## Update an existing setup

From the repository root, pull and redeploy the Worker:

```bash
git pull --ff-only && (cd relay && npx wrangler deploy)
```

Stop the old client, rerun the installer from [Connect the machine](#2-connect-the-machine),
and restart with your preferred flags. Refresh the plugin from its ChatGPT
details page after a tool schema change. If the terminal says it is asking you
to approve a command **once**, the caller explicitly requested one-time approval.
To use the host default, ask ChatGPT to omit the permission argument.

## Background shell jobs

Use background mode for installs, builds, renders, or any other long-running
shell command. Ask ChatGPT to start the command in background mode and report
the job ID. The usual approval policy applies. Check that ID with
`get_shell_job_status` to see whether it is running, the exit code when it
finishes, and the most recent 8 KiB of combined output.

Foreground commands still have a 15-second limit. Background jobs run while
the host client stays open. They have no Local Commander execution timeout.
Output is spooled to a temporary file and job IDs are available only in the
current client process. The client retains up to 16 jobs and discards a
completed job when it needs a slot. Stop the client to terminate running jobs.

When a job starts, click its **Live console** URL in the host terminal, or
paste it into a browser on the same device. The console refreshes once per
second and shows the latest 8 KiB of output. Output appears when the command
flushes it. The link works only while that client and job record are available.

## Multiple devices

Run one client per device with a unique name on the same relay, for example:

```bash
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \\
  --device laptop https://YOUR-WORKER.workers.dev
```

If you omit `--device`, the client uses its computer hostname, lowercased and
normalized to fit the device naming rules. The terminal prints the selected
name after sign-in. Use `--device` to override it, especially if two devices
would have the same name. Names are 1–32 lowercase letters, digits, or hyphens
and start with a letter or digit. Sign
in on each device. To route a tool call, specify its name in ChatGPT, for
example “Run pwd on device laptop.” Use that same device for background-job
status. Tool calls without a device still route to the legacy `default` queue. Start
one client with `--device default` if you want to keep that behavior.

## Dashboards

The host prints a **Local dashboard** URL after sign-in. It shows that device's
workspace and background jobs, with links to live output. Open it on the same
device.

Open your Worker origin with `/dashboard` appended for the remote dashboard.
Sign in with an existing Worker sign-in method to view device names and their
last check-in. A host is marked offline after 90 seconds without a check-in.
Update and restart each client to enable reporting. Job output stays on the
local dashboard. The remote dashboard has no shell execution controls.

## Headless sign-in

Headless mode does not open a sign-in URL, wait for a browser callback, or
prompt for a pairing PIN. Instead, an administrator creates a short-lived,
one-time enrollment token in the relay admin interface at `/admin`.

1. Open `https://YOUR_RELAY_ORIGIN/admin` and sign in with the allowed GitHub
   account. The account is configured by `GITHUB_ALLOWED_ACCOUNT` in
   `wrangler.toml`.
2. Enter the exact device name that the client will use, then generate a token.
   The token is shown once, expires after five minutes, and can be redeemed once.
3. Set the token as `HEADLESS_ENROLLMENT_TOKEN` in the client environment and
   start `connect.py --headless --device DEVICE_NAME`.
4. Store the token in a secret manager or Colab Secrets. Do not put it in source
   control, shell history, notebook output, or logs.

The Worker stores only a SHA-256 hash of each enrollment token. Redemption is
atomic and binds the resulting host authorization to the selected device and a
unique enrollment ID. The admin page lists enrolled devices and can revoke
them; revocation blocks further host requests from that device, including
existing OAuth sessions. Re-enrolling rotates the enrollment ID, so old
sessions remain invalid.

After first enrollment, the client stores only its OAuth refresh token and
client ID under `$XDG_DATA_HOME/local-commander/auth/DEVICE.json` (or
`~/.local/share/local-commander/auth/DEVICE.json`) with user-only file
permissions. Normal restarts reuse that refresh token without another
one-time enrollment token. To replace a revoked or compromised session, create
a new token and restart with `--headless --reauth`. Colab runtimes are
short-lived; create a fresh token and update the Colab Secret for each new
runtime.

The admin API accepts only an OAuth dashboard token with owner and admin
properties. Protect `/admin` with Cloudflare Access as an additional layer if
you want Access login in front of the admin page; do not protect the entire
Worker because the headless client and MCP endpoints must remain reachable.
Use a path-scoped Access application for `/admin` and `/admin/*`, not Worker-wide Access,
which can interfere with WebSocket-based Worker routes. See
[Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

`GITHUB_ALLOWED_ACCOUNT` remains a Worker variable and determines the GitHub
account identity attached to newly enrolled host sessions. No `HEADLESS_PASSWORD`
Worker secret or GitHub Actions secret is required for headless enrollment.
If you configured the old shared password, remove it from Cloudflare and GitHub:

```bash
npx wrangler secret delete HEADLESS_PASSWORD
gh secret delete HEADLESS_PASSWORD
```

Interactive browser sign-in continues to use GitHub OAuth.

## Authorized image previews

The relay MCP tool `read_image` accepts `path`, optional `device`, and
optional `max_size` (128–1536 pixels, default 1024). The updated host requires
Pillow and at least one explicit `--image-root DIRECTORY` startup flag.
Paths are resolved on the selected host; use absolute paths. PNG, JPEG and
WebP are supported. The host limits inputs to 32 MiB and 40 megapixels,
encodes a JPEG preview capped at 450,000 bytes, and sends native MCP image
content through the authenticated relay. No image is published to a URL.
Image sharing is independent of shell approval and does not grant write
access. Restart to change approved directories. Existing host clients can
still use text tools; update and reconnect them for image support.
