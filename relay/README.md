# Cloudflare relay setup

Deploy a Worker in your Cloudflare account. The Worker handles MCP and OAuth.
The Python client makes outbound HTTPS requests and offers
`git_status` and `python_version`. It can also run Bash commands for the
lifetime of the client session, enabled either by a local startup confirmation
or by headless enrollment with an admin-minted token. The workspace defaults to
the directory where you launch the client.

## 1. Deploy the relay

GitHub Actions is the deployment bridge between repository configuration and
Wrangler. Pushes to `main` that touch `relay/**`, `connect.py`, `server.py`,
`install.sh`, `tests/**`, or `.github/workflows/deploy-worker.yml` run the Node
and Python tests and then deploy through Wrangler.

### GitHub Actions source of truth

| GitHub setting | Type | Uploaded to Cloudflare as | Purpose |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | **Never** (step env only) | Wrangler API authentication (Workers Scripts Edit) |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | **Never** (step env only) | Cloudflare account selection for Wrangler |
| `GH_CLIENT_SECRET` | Secret | Worker secret `GH_CLIENT_SECRET` | GitHub OAuth App client secret |
| `GH_ACCOUNT_ID` | Variable | Plain-text Worker var `GH_ACCOUNT_ID` | Comma-separated allowlisted numeric GitHub user IDs |

All GitHub OAuth and allowlist bindings use the `GH_` prefix end to end (GitHub
Actions forbids custom variable and secret names starting with `GITHUB_`). The
same names appear in `wrangler.toml` (`GH_CLIENT_ID`, `GH_ACCOUNT_ID`), in
`[secrets] required` (`GH_CLIENT_SECRET`), and in `env.GH_CLIENT_ID`,
`env.GH_CLIENT_SECRET`, `env.GH_ACCOUNT_ID` in Worker code.

`GH_ACCOUNT_ID` is a **GitHub user ID** list (for example `"112188845"` or
`"112188845,12345678"`), not GitHub login names and not
`CLOUDFLARE_ACCOUNT_ID`. Numeric IDs are matched against the `profile.id`
returned by GitHub's `/user` API and are immutable, unlike usernames. Find an
ID with `curl -s https://api.github.com/users/USERNAME` (the `id` field).
If `GH_ACCOUNT_ID` is empty or malformed, the workflow fails before deploy
and the Worker fails closed on all sign-ins.

The workflow passes only this explicit allowlist to Wrangler:

```bash
npx wrangler deploy --config wrangler.toml \
  --var "GH_ACCOUNT_ID:$account_ids" \
  --secrets-file "$work_dir/secrets.json"
```

Never bulk-copy GitHub's `secrets` or `vars` context into Worker bindings: that
would leak `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `GITHUB_TOKEN`
into the Worker's runtime `env`. Secrets are written to a mode-`0600` JSON file
under `$RUNNER_TEMP` (JSON avoids dotenv `$VAR` expansion) and deleted on step
exit.

### Wrangler variable and secret behavior

- `--secrets-file` is **additive**: secrets you omit are **kept**, not deleted.
  Removing a secret from GitHub later therefore does **not** remove it from the
  Worker; run `npx wrangler secret delete <NAME>` manually.
- Plain-text variables are **declarative**: Wrangler 4 defaults `keep_vars` to
  `false`, so plain-text vars not supplied by `wrangler.toml` `[vars]` or `--var`
  are deleted on deploy. Setting `GH_ACCOUNT_ID` directly in the Cloudflare
  dashboard will be overwritten by the next GitHub Actions run. Plain-text vars
  are visible in the Cloudflare dashboard and Wrangler config; do not store
  secrets in `GH_ACCOUNT_ID`.
- `[secrets] required = ["GH_CLIENT_SECRET"]` in `wrangler.toml` ensures a
  deploy cannot silently drop the OAuth client secret.

### GitHub OAuth App setup

[Register a GitHub OAuth app](https://github.com/settings/applications/new).
Use your Worker origin as its homepage and `<origin>/github/callback` as its
authorization callback URL (for the hosted deployment,
`https://local-commander.davlug3.workers.dev/github/callback`). Set its client
ID in `[vars]` of `wrangler.toml` as `GH_CLIENT_ID` and store its client
secret in GitHub Actions `secrets.GH_CLIENT_SECRET`. Set the GitHub variable
and secret with:

```bash
gh variable set GH_ACCOUNT_ID --body "112188845"
gh secret set GH_CLIENT_SECRET
```

### GitHub Environment and workflow security

The deploy job uses `environment: production`. In **Settings → Environments →
production**, restrict deployment branches to `main` and optionally add required
reviewers. If you move `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and
`GH_CLIENT_SECRET` into this environment's secrets (and `GH_ACCOUNT_ID`
into its environment variables), they resolve automatically for the deploy job
and stay hidden from other workflows. The workflow keeps
`permissions: contents: read`, never runs on pull requests with secrets, and
pins action references to commit SHAs.

`OWNER_PASSPHRASE` sign-in has been removed: GitHub OAuth restricted to
`GH_ACCOUNT_ID` is the only interactive sign-in method for `/admin`, MCP
clients, and browser host pairing. On the hosted `local-commander` deployment,
the legacy Worker secrets (`GITHUB_CLIENT_SECRET`, `OWNER_PASSPHRASE`, the old
static `LOCAL_COMMANDER_KEY`, and `HOST_TOKEN`) have **already been deleted**;
the only remaining Worker secret is `GH_CLIENT_SECRET`.

If upgrading an older self-hosted fork, delete leftover Cloudflare secrets once
(additive `--secrets-file` keeps omitted secrets otherwise). `wrangler secret
delete` prompts for confirmation on each key:

```bash
cd relay
npx wrangler secret delete OWNER_PASSPHRASE
npx wrangler secret delete HEADLESS_PASSWORD
npx wrangler secret delete HEADLESS_ENROLLMENT_TOKEN
npx wrangler secret delete GITHUB_CLIENT_SECRET  # replaced by GH_CLIENT_SECRET (uploaded via --secrets-file)
npx wrangler secret delete HOST_TOKEN            # pre-OAuth legacy secret
npx wrangler secret delete LOCAL_COMMANDER_KEY   # only the old static Wrangler secret; LOCAL_COMMANDER_KEY is a client env var now
```

Or non-interactively in one merge-patch request (`null` deletes only the listed
keys and keeps every other secret, including `GH_CLIENT_SECRET`):

```bash
f="$(mktemp)" && chmod 600 "$f"
printf '%s\n' '{"GITHUB_CLIENT_SECRET":null,"OWNER_PASSPHRASE":null,"HEADLESS_PASSWORD":null,"HEADLESS_ENROLLMENT_TOKEN":null,"HOST_TOKEN":null,"LOCAL_COMMANDER_KEY":null}' > "$f"
npx wrangler secret bulk "$f" --name local-commander
rm -f "$f"
```

Old plain-text vars `GITHUB_CLIENT_ID`, `GITHUB_ACCOUNT_ID`,
`GITHUB_ALLOWED_ACCOUNT`, and `GITHUB_OWNER_ID` are removed automatically by the
next deploy because they are not declared in `[vars]` or passed via `--var`.

### Manual deployment without GitHub Actions

If you deploy from a workstation instead, Node.js 20+ is required:

```bash
cd relay
npm ci
npx wrangler login
npx wrangler kv namespace create OAUTH_KV   # put the ID into wrangler.toml if new
npx wrangler secret put GH_CLIENT_SECRET
npx wrangler deploy --var "GH_ACCOUNT_ID:112188845"
```

Passing `--var` matters even when running manually: without it (and without
`keep_vars = true`), `wrangler deploy` deletes plain-text vars that only exist
in the Cloudflare dashboard.

## 2. Connect the machine

Interactive browser pairing (GitHub sign-in plus one local terminal confirmation):

```bash
curl -fsSL https://raw.githubusercontent.com/davlug3/local-commander/main/install.sh | bash
cd /path/to/your/project
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  https://YOUR-WORKER.workers.dev
```

Replace the placeholder with your Worker origin. The client opens a browser on
your computer. Choose **Sign in with GitHub**, sign in with an account listed in
`GH_ACCOUNT_ID`, and return to the terminal. You must also type the
`approve all <hex>` phrase on the local terminal to enable session-wide shell
access. Leave the client running. If you used `LOCAL_COMMANDER_INSTALL_DIR`,
use the path printed by the installer.

For unattended hosts (containers, CI runners, remote servers without a browser),
use [Headless sign-in](#headless-sign-in) instead.

On Android, install the [Termux prerequisites](../README.md#android-with-termux)
and run the same host-client command from Termux.

## 3. Connect ChatGPT

In **Plugins → + → Add custom MCP server**, choose the HTTPS connection and
enter your Worker URL with `/mcp` appended. Select OAuth with dynamic client
registration. If the form asks for a scope, use `mcp:read`. Verify the Worker
hostname and choose **Sign in with GitHub** with an account in
`GH_ACCOUNT_ID`. Test it by asking “Use Local Commander to run
`python_version`.”

Stopping the Python client stops local tool execution. The original stdio
server is also available for local Codex and OpenAI Secure MCP Tunnel.

## Shell approval modes

Shell access is always enabled once a host-client session starts:

- **Interactive startup** (default): type the full `approve all <code>` phrase
  shown on `/dev/tty` before signing in.
- **Headless startup** (`--headless`): shell access is pre-authorized by the
  one-time enrollment token minted by an administrator in `/admin`. No local
  terminal or `/dev/tty` prompt is required.

In both cases, authorized OAuth clients on the relay can run Bash commands as
your local user for the lifetime of that host-client session. Commands are not
prompted individually; the terminal displays each command before it runs. Stop
the client to end its session.

Bash starts in the client workspace and runs with the current user's permissions.
Shell commands can contain up to 65,536 characters per request. Foreground commands have a 15-second execution timeout; returned output is limited to 8 KiB. The host OS may impose a lower argument-size limit for multibyte commands.

## Update an existing setup

Push changes to `main` (or run the **Deploy Cloudflare Worker** workflow via
`workflow_dispatch`). GitHub Actions deploys the Worker automatically. Then on
each host machine:

```bash
curl -fsSL https://raw.githubusercontent.com/davlug3/local-commander/main/install.sh | bash
```

Stop the old client, rerun the installer, and restart with your preferred flags.
Refresh the plugin from its ChatGPT details page after a tool schema change.

## Background shell jobs

Use background mode for installs, builds, renders, or any other long-running
shell command. Ask ChatGPT to start the command in background mode and report
the job ID. Check that ID with `get_shell_job_status` to see whether it is
running, the exit code when it finishes, and the most recent 8 KiB of combined
output.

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
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  --device laptop https://YOUR-WORKER.workers.dev
```

If you omit `--device`, the client uses its computer hostname, lowercased and
normalized to fit the device naming rules. The terminal prints the selected
name after sign-in. Use `--device` to override it, especially if two devices
would have the same name. Names are 1–32 lowercase letters, digits, or hyphens
and start with a letter or digit. Headless tokens are bound to the exact
`--device` name they were minted for. Tool calls without a device route to the
legacy `default` queue; start one client with `--device default` if you want
to keep that behavior.

## Dashboards

The host prints a **Local dashboard** URL after sign-in. It shows that device's
workspace and background jobs, with links to live output. Open it on the same
device.

Open your Worker origin with `/dashboard` appended for the remote dashboard.
Sign in with an allowlisted GitHub account to view device names and their
last check-in. A host is marked offline after 90 seconds without a check-in.
The remote dashboard has no shell execution controls.

## Headless sign-in

Headless mode does not open a sign-in URL, wait for a browser callback, or
prompt for a pairing code or `/dev/tty` phrase. Instead, an administrator creates
a short-lived, one-time enrollment token in the admin console at `/admin`.

1. Open `https://YOUR_RELAY_ORIGIN/admin`, click **Sign in**, then **Sign in with
   GitHub** using a GitHub account whose numeric ID is in `GH_ACCOUNT_ID`. Removed
   allowlist entries immediately lose access to `/admin/*` API endpoints, even
   for previously issued access tokens.
2. Enter the exact device name that the client will use (e.g. `colab`) and
   click **Generate token**. The token is shown once, expires after five
   minutes, and can be redeemed once.
3. Run a **single-line setup command** on the target machine that downloads the
   installer, sets `LOCAL_COMMANDER_KEY`, and starts the client. `/admin` shows a
   copyable one-liner with the token filled in after you click **Generate token**.
   History-safe prompt version (replace `DEVICE_NAME` and `YOUR_RELAY_ORIGIN`):

   ```bash
   read -rsp "Token: " LOCAL_COMMANDER_KEY && echo && curl -fsSL https://YOUR_RELAY_ORIGIN/install | bash && LOCAL_COMMANDER_KEY="$LOCAL_COMMANDER_KEY" python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" --headless --device DEVICE_NAME https://YOUR_RELAY_ORIGIN; unset LOCAL_COMMANDER_KEY
   ```

   Or inline-token version (saved in shell history):

   ```bash
   curl -fsSL https://YOUR_RELAY_ORIGIN/install | bash && LOCAL_COMMANDER_KEY="PASTE_TOKEN_HERE" python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" --headless --device DEVICE_NAME https://YOUR_RELAY_ORIGIN
   ```

   For an already-installed client you can skip `curl ... | bash &&` and pass
   `LOCAL_COMMANDER_KEY` straight to `python3`. If sign-in fails, the client now
   reports the exact relay reason (`device_mismatch`, `token_expired`,
   `token_already_used`, or `unknown_token`).

4. Store the token in a secret manager or Colab Secrets. Do not put it in source
   control, shell history, notebook output, or logs.

`LOCAL_COMMANDER_KEY` lives only in the client environment. It is **not** a
Wrangler secret and is never configured in Cloudflare. The Worker compares
its SHA-256 hash against token records in Durable Object storage. Redemption
happens atomically in the Durable Object **before** the OAuth provider writes
any grant to KV, so invalid or expired tokens cannot create OAuth grants.

### Token precedence and cached sessions

- If `LOCAL_COMMANDER_KEY` is set and non-empty, `connect.py` always performs
  fresh token enrollment, overriding any cached refresh token and saving the
  new session's refresh token on success.
- If `LOCAL_COMMANDER_KEY` is unset, the client reuses the saved refresh token.
  Passing `--reauth` without `LOCAL_COMMANDER_KEY` deletes the saved session
  and then requires a fresh `LOCAL_COMMANDER_KEY` to sign in again.
- After enrollment, the client stores only `{ client_id, refresh_token }` at
  `$XDG_DATA_HOME/local-commander/auth/DEVICE.json` (or
  `~/.local/share/local-commander/auth/DEVICE.json`) with mode `0600` and parent
  directory mode `0700`. Refresh tokens expire after 30 days (`refreshTokenTTL`).

### Extending a device session

Each headless device session's absolute 30-day expiry is stored on its OAuth
grant in `OAUTH_KV` (`grant:{userId}:{grantId}`, field `expiresAt`, also the KV
key's `expiration`). `/admin` → **Managed devices** shows each active device's
session expiry and offers **Extend session** (`POST /admin/devices/extend`):

- When the OAuth grant is still live, the endpoint extends both `expiresAt` and
  the KV key `expiration` to `now + 30 days` in place. `refreshTokenId` and
  `refreshTokenWrappedKey` are preserved and `refreshTokenIdleTTL` is unset, so
  subsequent refreshes keep the extended expiry — the running host client does
  not need a restart or a new enrollment token. Headless sign-in attaches
  `oauthGrantId` to the managed-device record; older records (and interactive
  loopback grants) are matched by `enrolledBy` prefix plus `redirectUri` and
  `host:connect` scope.
- If the grant is already expired or absent in KV, extending cannot resurrect a
  refresh token, so the endpoint instead mints a fresh 5-minute, one-time
  `LOCAL_COMMANDER_KEY` for that device name (returned as `token` when
  `extendedGrants` is `0`). Re-enrolling rotates `enrollmentId` as usual.

### Revocation and re-enrollment

Each headless enrollment gets a unique `enrollmentId`. The admin page lists
managed devices and can revoke them; revocation and re-enrollment are checked
by the Worker on every host poll and result submission:

- Revoking a device immediately blocks its existing OAuth sessions from host
  requests, even though the OAuth token itself has not expired.
- Re-enrolling a device (redeeming a new token for the same device name) rotates
  its `enrollmentId` and invalidates the previous session. Old clients receive
  `403` on their next poll; restart them with a fresh `LOCAL_COMMANDER_KEY` to
  re-enroll.
- **Interactive pairing on a headless-managed name:** browser-paired clients
  (loopback OAuth without an `/admin` token) do not have an `enrollmentId`. If a
  device name is currently registered as managed by `/admin` enrollment,
  pairing interactively with that same `--device` name gets `403` on device
  checks. Revoke the managed device in `/admin` first (after stopping the old
  client) or choose a different `--device` name.
- If a token is redeemed but grant creation subsequently fails (for example, a
  transient KV outage), that one-time token is consumed and a new one must be
  minted in `/admin`.

### Protecting `/admin` with Cloudflare Access (optional)

The admin API requires an OAuth access token with `dashboard:read` scope,
`owner: true`, `admin: true`, `role: "dashboard"`, matching audience, and a
`userId` that is still in `GH_ACCOUNT_ID`. The `/admin` HTML page itself is a
static shell that holds no data and keeps its OAuth access token only in memory.

You can put Cloudflare Access in front of `/admin` as extra defense in depth,
using a path-scoped Access application for `/admin` and `/admin/*` only. Never
protect the entire Worker with Access: it would break `/mcp`, `/authorize`,
`/token`, `/register`, `/headless/authorize`, and `/install` for non-browser
clients. See
[Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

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

## Troubleshooting

### HTTP 403 with `error code: 1010`

If a custom script or test client gets a plain-text `403` body saying
`error code: 1010` from `server: cloudflare`, Cloudflare's bot check blocked the
client's browser/TLS signature (for example, Python `urllib`'s default
`Python-urllib/...` User-Agent). This response comes from Cloudflare, not the
Worker. `connect.py` sends `User-Agent: LocalCommander/0.3` and is not blocked;
for your own scripts, send a non-browser bot User-Agent instead of Python's
default (for example, `curl` works as-is).
