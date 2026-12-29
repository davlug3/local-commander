# Local Commander

Connect ChatGPT to your Linux, WSL, Termux, or Colab environment. Run shell
commands, check Git status, monitor background jobs, and view authorized image previews on a selected device.

## How access works

- `/admin`, ChatGPT MCP access, and browser host pairing all use **GitHub
  sign-in** restricted to numeric GitHub user IDs in `GH_ACCOUNT_ID` (passphrase
  login has been removed).
- `/admin` mints **5-minute, one-time** headless tokens bound to a device name.
  Set the token as `LOCAL_COMMANDER_KEY` in the **client** environment — it is
  not a Cloudflare/Wrangler secret.
- GitHub Actions is the Wrangler bridge: `GH_ACCOUNT_ID` (GitHub variable) and
  `GH_CLIENT_SECRET` (GitHub secret) are synced to Cloudflare on deploy, along
  with `GH_CLIENT_ID` in `wrangler.toml`. See
  [`relay/README.md`](relay/README.md#1-deploy-the-relay).

## Quick start

You need Python 3 and a machine that can make outbound HTTPS connections. Run
these steps on the machine you want ChatGPT to control. Start the client from
the project directory you want it to use as its workspace.

1. Open `https://local-commander.davlug3.workers.dev/admin` in your browser,
   click **Sign in**, then **Sign in with GitHub** using an allowlisted GitHub
   account (numeric user ID in
   [`GH_ACCOUNT_ID`](relay/README.md#1-deploy-the-relay)). Enter a device name
   such as `laptop` (1–32 lowercase letters, digits, and hyphens), and click
   **Generate token**. Once signed in, the dashboard shows your GitHub handle
   (`@username`), display name, and numeric GitHub ID, and gives you **Copy
   token** and a **Copy one-line command** button with the full install + token +
   launch command filled in. `/admin` keeps you signed in across page reloads
   and restarts (refresh-token session lasting 30 days, rotating on use); click
   **Sign out** to revoke it.

2. **Run one single-line command** on the machine you want ChatGPT to control
   (start it from the project directory you want as the workspace). Either copy
   the one-line command straight from `/admin`, or run this history-safe version
   and paste the token when prompted:

   ```bash
   read -rsp "Token: " LOCAL_COMMANDER_KEY && echo && curl -fsSL https://local-commander.davlug3.workers.dev/install | bash && LOCAL_COMMANDER_KEY="$LOCAL_COMMANDER_KEY" python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" --headless --device laptop https://local-commander.davlug3.workers.dev; unset LOCAL_COMMANDER_KEY
   ```

   Or set the token inline directly (note: inline values are saved in shell history):

   ```bash
   curl -fsSL https://local-commander.davlug3.workers.dev/install | bash && LOCAL_COMMANDER_KEY="PASTE_TOKEN_HERE" python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" --headless --device laptop https://local-commander.davlug3.workers.dev
   ```

   The device name after `--device` must match the name you entered in `/admin`.
   Keep the client running. Once it prints **Signed in. Polling for tools**,
   open a new terminal or subshell to run other commands. (`/install` itself is
   just a `302` redirect to `raw.githubusercontent.com/.../main/install.sh` —
   `curl -L`/`curl -fsSL` follows it automatically.)

3. In ChatGPT, add the relay as a custom MCP server using the HTTPS URL
   `https://local-commander.davlug3.workers.dev/mcp` and OAuth. See
   [ChatGPT setup](relay/README.md#3-connect-chatgpt). Sign in with an
   allowlisted GitHub account, ask ChatGPT to list your devices, and select
   `laptop`.

`LOCAL_COMMANDER_KEY` is the one-time enrollment token from `/admin`, not a
server secret. It expires after five minutes and can only be used once. The
client saves its OAuth refresh token under
`$XDG_DATA_HOME/local-commander/auth/laptop.json` (default
`~/.local/share/local-commander/auth/laptop.json`, mode `0600`). Later runs can
omit `LOCAL_COMMANDER_KEY` to reuse that saved session. Setting
`LOCAL_COMMANDER_KEY` to a fresh token always overrides the saved session — use
that to re-enroll after a device is revoked or rotated. Passing `--reauth`
without `LOCAL_COMMANDER_KEY` discards the saved session, but headless sign-in
still requires a fresh `LOCAL_COMMANDER_KEY` afterward.

Host sessions last 30 days from sign-in. To keep a device signed in longer,
open `/admin` → **Managed devices** and click **Extend session** next to the
device. If its OAuth session is still valid, this adds 30 days in place — the
running client keeps polling with no restart or new token. If the session has
already expired, `/admin` instead mints a fresh 5-minute token and one-line
command for that device name. (**Revoke** still blocks a device immediately.)

Shell execution is enabled for the whole session without per-command prompts.
In `--headless` mode, shell access is pre-authorized by the admin-minted token
and no terminal prompt is shown. Without `--headless`, the client asks you to
type `approve all <hex>` in your local terminal before it signs in. Stop the
client to end its session.

Use `--device NAME` to choose a stable device name. Shell commands support up
to 65,536 characters per request.

## Image previews

Install Pillow in the Python environment running the host client (for example,
in a virtual environment). Restart the client with one or more explicit
image-directory permissions:

```bash
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  --image-root "$HOME/ai-animation-studio/output" \
  https://local-commander.davlug3.workers.dev
```

Ask ChatGPT to read a rendered PNG, JPEG, or WebP using its absolute path and
device name. The relay returns an actual MCP image preview, not a public URL.
Image access is disabled by default and independent of shell approval. Only
authorize directories containing files you intend to share with the connected
AI client. Images are resized and converted to JPEG; transparency, metadata,
and original-resolution fidelity are not preserved.

## Google Colab

[Open in Colab](https://colab.research.google.com/github/davlug3/local-commander/blob/main/local-commander-colab.ipynb)
or use the [Google Drive copy](https://drive.google.com/file/d/1KcCfd8xZ0k4UfdZabeIBjgjygVEzqX7w/view).

Add a Colab Secret named `LOCAL_COMMANDER_KEY` containing a fresh token
generated in `/admin` for device `colab` (or for the exact `DEVICE` value you
set in the notebook). Run **Connect Local Commander**. The notebook installs
the latest revision from `main` and signs in non-interactively. Session-wide
shell access is enabled by the headless token without an approval-code prompt.
Select device `colab` in ChatGPT. Colab runtimes are ephemeral, so generate a
fresh token and update the secret whenever a runtime restarts.

## Android with Termux

Run `pkg install bash python curl git`, then follow the quick start above.
If Termux has no browser or you run unattended jobs, use `--headless` with
`LOCAL_COMMANDER_KEY`.

## Other setups

- [Deploy your own Cloudflare relay](relay/README.md#1-deploy-the-relay).
- [Monitor devices and background jobs](relay/README.md#dashboards).
- [Download the installer directly from GitHub](https://raw.githubusercontent.com/davlug3/local-commander/main/install.sh).

For Codex or another stdio MCP client, install Local Commander and register
`server.py`. For example:

```bash
codex mcp add local-commander \
  --env LOCAL_COMMANDER_WORKSPACE=/absolute/path/to/project \
  -- python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/server.py"
```

The stdio server provides `git_status` and `python_version`. Set
`LOCAL_COMMANDER_CONFIG` to a JSON file mapping tool names to argument arrays to
replace those tools. The same server can run through
[OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).
