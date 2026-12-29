# Local Commander

Connect ChatGPT to your Linux, WSL, Termux, or Colab environment. Run shell
commands, check Git status, monitor background jobs, and view authorized image previews on a selected device.

## SaaS preview


## Quick start

You need Python 3 and a machine that can make outbound HTTPS connections. Run
these steps on the machine you want ChatGPT to control. Start the client from
the project directory you want it to use as its workspace.

1. Install the client:

   ```bash
   curl -fsSL https://local-commander.davlug3.workers.dev/install | bash
   ```

2. Start the client. Replace `laptop` with a unique device name (lowercase
   letters, numbers, and hyphens):

   ```bash
   python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
     --device laptop --headless https://local-commander.davlug3.workers.dev
   ```

3. Open the sign-in URL printed in the terminal on a browser, sign in with the
   authorized GitHub account, and approve the connection. Enter the
   `LOCAL_COMMANDER_KEY` when prompted, then enter the six-digit pairing code
   shown by the browser. Keep the client running.

4. In ChatGPT, add the relay as a custom MCP server using the HTTPS URL
   `https://local-commander.davlug3.workers.dev/mcp` and OAuth. See
   [ChatGPT setup](relay/README.md#3-connect-chatgpt). Ask ChatGPT to list your
   devices and select `laptop`.

The `LOCAL_COMMANDER_KEY` must match the secret configured on the relay. Keep
it private. The pairing code is short-lived and can only be redeemed once. If
pairing expires, restart the client to generate a new code. The client stores
its refresh token locally for subsequent runs.

Shell execution is disabled unless you start the client with `--allow-shell`.
To enable it, stop the client and restart with these flags added:

```bash
python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  --device laptop --headless --allow-shell \
  https://local-commander.davlug3.workers.dev
```

For session-wide approval, also add `--approve-all-session`; the client asks
you to confirm once in the terminal. Without that option, shell commands
require local approval according to each request's permission mode. Stop the
client to disconnect the device and end its session-wide approval.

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

Run **Connect Local Commander**, open the sign-in link it prints, sign in with
the authorized GitHub account, and paste the one-time pairing code into the
notebook prompt. The prompt hides the code as you enter it. Select device
`colab` in ChatGPT. The notebook installs the latest revision from `main`.
Session-wide shell access is enabled by default in the notebook; uncheck
**ENABLE_SHELL_FOR_SESSION** for a read-only session. Colab runtimes are
ephemeral, so pair again whenever a runtime restarts.

## Android with Termux

Run `pkg install bash python curl git`, then follow the quick start above.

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
