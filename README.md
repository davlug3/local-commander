# Local Commander

Connect ChatGPT to your Linux, WSL, Termux, or Colab environment. Run shell
commands, check Git status, and monitor background jobs on a selected device.

## Quick start

Run this on the machine you want to connect. Start the client from your project
directory.

```bash
curl -fSsL https://local-commander.davlug3.workers.dev/install | bash

python3 "${XDG_DATA_HOME:-$HOME/.local/share}/local-commander/connect.py" \
  --allow-shell --approve-all-session --headless https://local-commander.davlug3.workers.dev
```

1. Open the sign-in link, then enter the six-digit code in the terminal.
2. Keep the client running. In ChatGPT, connect the relay’s `/mcp` endpoint
   using OAuth. [ChatGPT setup](relay/README.md#3-connect-chatgpt)
3. Ask ChatGPT to list your devices, then choose the device printed by the client.

Omit `--allow-shell` to disable shell access. Use `--device NAME` to override
the hostname and `--approve-all-session` to confirm shell access once at startup.
[Shell approval options](relay/README.md#shell-approval-modes)

## Google Colab

[Open in Colab](https://colab.research.google.com/github/davlug3/local-commander/blob/main/local-commander-colab.ipynb)
or use the [Google Drive copy](https://drive.google.com/file/d/1KcCfd8xZ0k4UfdZabeIBjgjygVEzqX7w/view).

Run **Connect Local Commander**, sign in, enter the pairing code, and leave the
cell running. Select device `colab` in ChatGPT. The notebook installs the latest
revision from `main` and enables session shell access by default. Uncheck
**ENABLE_SHELL_FOR_SESSION** to disable it.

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
