import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";

import * as saas from "./saas-auth.mjs";
import { saasAuthorize, webRequest } from "./saas-web.mjs";

const devicePattern = saas.devicePattern;
const saasEnabled = env => env.SAAS_MODE === "enabled";
const deviceField = {
  type: "string", pattern: devicePattern.source,
  description: "Paired device name. Omit to use the default device.",
};

const tools = ["git_status", "python_version"];
const schema = {
  name: "run_local_tool",
  description: "Check Git status or Python version on the paired machine.",
  inputSchema: {
    type: "object",
    properties: { tool: { type: "string", enum: tools }, device: deviceField },
    required: ["tool"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

const shellSchema = {
  name: "run_shell_command",
  description: "Run a Bash command using the paired host’s approval policy. Omit permission unless the user explicitly requests one-time or session approval. Use background mode for installs, builds, or other long-running commands. An explicit one-time request always prompts on the host.",
  inputSchema: {
    type: "object",
    properties: {
      device: deviceField,
      command: { type: "string", minLength: 1, maxLength: 65536 },
      mode: { type: "string", enum: ["foreground", "background"] },
      permission: {
        type: "string", enum: ["once", "session"],
        description: "Omit to use the host default. Use once or session only when the user requests it.",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

const imageSchema = {
  name: "read_image",
  description: "Read a PNG, JPEG or WebP preview from an explicitly authorized image directory on the paired host. Returns native image content. Requires --image-root on the host.",
  inputSchema: {
    type: "object",
    properties: {
      device: deviceField,
      path: { type: "string", minLength: 1, maxLength: 4096 },
      max_size: { type: "integer", minimum: 128, maximum: 1536, default: 1024 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
};

const listDevicesSchema = {
  name: "list_devices",
  description: "List Local Commander devices with online status and last check-in.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

const jobStatusSchema = {
  name: "get_shell_job_status",
  description: "Check a background shell job by ID on the same device that started it. Returns its current status, final exit code when available, and recent output.",
  inputSchema: {
    type: "object",
    properties: { job_id: { type: "string", pattern: "^[0-9a-f]{32}$" }, device: deviceField },
    required: ["job_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

function resultContent(tool, text, failed, image) {
  if (typeof text !== "string" || text.length > 16_384 || typeof failed !== "boolean") return null;
  if (image !== undefined && (tool !== imageSchema.name || failed ||
      image?.type !== "image" || image.mimeType !== "image/jpeg" ||
      typeof image.data !== "string" || image.data.length > 600_000 ||
      image.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))) return null;
  if (tool === imageSchema.name && !failed && image === undefined) return null;
  return [{ type: "text", text }, ...(image ? [{ type: "image", data: image.data, mimeType: image.mimeType }] : [])];
}

function json(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

async function matches(candidate, secret) {
  if (typeof candidate !== "string" || !secret || secret.length < 32 || candidate.length > 256) return false;
  const encode = (value) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [left, right] = await Promise.all([encode(candidate), encode(secret)]);
  return crypto.subtle.timingSafeEqual(left, right);
}

async function equalSecret(leftValue, rightValue) {
  if (typeof leftValue !== "string" || typeof rightValue !== "string" || !leftValue || !rightValue) return false;
  const encode = (value) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const [left, right] = await Promise.all([encode(leftValue), encode(rightValue)]);
  return crypto.subtle.timingSafeEqual(left, right);
}

const pairingKey = /^[A-Za-z0-9_-]{43}$/;
const hostScope = "host:connect";
const hostPrefix = "/mcp/host/";


function roleFor(auth, origin) {
  const redirect = new URL(auth.redirectUri);
  if (auth.scope.includes("dashboard:read")) {
    if (auth.scope.length !== 1) throw new Error("Use only the dashboard scope.");
    return "dashboard";
  }
  if (!auth.scope.includes(hostScope)) return "mcp";
  const device = deviceFor(auth);
  const loopback = redirect.protocol === "http:" && redirect.hostname === "127.0.0.1" &&
    Boolean(redirect.port) && redirect.pathname.startsWith("/callback");
  const headless = redirect.origin === origin && (redirect.pathname.startsWith("/pair/") || redirect.pathname.startsWith("/pair-pin/"));
  if (auth.scope.length !== 1 || (!loopback && !headless) ||
      !device || redirect.search || redirect.hash || redirect.username || redirect.password) {
    throw new Error("Host authorization requires the local client callback.");
  }
  return "host";
}

function deviceFor(auth) {
  const path = new URL(auth.redirectUri).pathname;
  if (path === "/callback") return "default";
  const device = path.startsWith("/callback/") ? path.slice(10) :
    path.startsWith("/pair/") ? path.slice(6) :
    path.startsWith("/pair-pin/") ? path.slice(10) : "";
  return devicePattern.test(device) ? device : null;
}

function githubEnabled(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
}

async function approve(provider, auth, headers, env) {
  const origin = env.RELAY_ORIGIN;
  const role = roleFor(auth, origin);
  const { redirectTo } = await provider.completeAuthorization({
    request: auth,
    userId: "davlug3",
    metadata: {},
    scope: auth.scope,
    props: {
      owner: true,
      admin: true,
      role,
      ...(role === "host" ? { device: deviceFor(auth) } : {}),
    },
  });
  const redirect = new URL(redirectTo);
  if (role === "host" && redirect.origin === origin && redirect.pathname.startsWith("/pair-pin/")) {
    const state = redirect.searchParams.get("state");
    const code = redirect.searchParams.get("code");
    if (!pairingKey.test(state ?? "") || !code ||
        auth.codeChallengeMethod !== "S256" || !pairingKey.test(auth.codeChallenge ?? "")) {
      throw new Error("Invalid headless pairing request.");
    }
    const draw = new Uint32Array(1);
    do { crypto.getRandomValues(draw); } while (draw[0] >= 4_294_000_000);
    const pin = String(draw[0] % 1_000_000).padStart(6, "0");
    const device = deviceFor(auth);
    const stored = await relay(
      env,
      "/pairing/create",
      { pin, code, challenge: auth.codeChallenge, device, clientId: auth.clientId },
      "@pair:" + state,
    );
    if (!stored.ok) throw new Error("Could not create pairing code.");
    redirect.hash = "pin=" + pin;
    redirect.search = "";
  } else if (role === "host" && redirect.origin === origin && redirect.pathname.startsWith("/pair/")) {
    redirect.hash = redirect.search.slice(1);
    redirect.search = "";
  }
  headers.set("Location", redirect.href);
  return new Response(null, { status: 303, headers });
}

async function githubCallback(provider, request, env, setStage) {
  setStage("github-callback-state");
  const { request: auth, data, headers } = await provider.finishUpstream(request);
  const code = new URL(request.url).searchParams.get("code");
  if (!code) {
    headers.set("Location", authorizationErrorRedirect(auth, "access_denied"));
    return new Response(null, { status: 303, headers });
  }
  setStage("github-token-exchange/request-failed");
  const body = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    client_secret: env.GITHUB_CLIENT_SECRET,
    redirect_uri: env.RELAY_ORIGIN + "/github/callback",
    code,
    code_verifier: data.verifier,
  }).toString();
  let token;
  try {
    token = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "LocalCommander",
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const kinds = {
      TimeoutError: "timeout",
      AbortError: "aborted",
      TypeError: "fetch-type-error",
      NetworkError: "network-error",
    };
    setStage("github-token-exchange/" + (Object.hasOwn(kinds, error?.name) ? kinds[error.name] : "transport-error"));
    throw error;
  }
  setStage("github-token-exchange/http-" + token.status);
  const { access_token, error } = await token.json().catch(() => ({}));
  if (!token.ok || !access_token) {
    const known = [
      "incorrect_client_credentials", "redirect_uri_mismatch", "bad_verification_code",
      "bad_code_verifier", "unverified_user_email",
    ];
    if (known.includes(error)) setStage("github-token-exchange/" + error);
    throw new Error("GitHub token exchange failed.");
  }
  setStage("github-user-lookup/request-failed");
  const user = await fetch("https://api.github.com/user", {
    method: "GET",
    headers: {
      Authorization: "Bearer " + access_token,
      "User-Agent": "LocalCommander",
      Accept: "application/vnd.github+json",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
  });
  setStage("github-user-lookup/http-" + user.status);
  if (!user.ok) throw new Error("GitHub user lookup failed.");
  const profile = await user.json();
  if (!Number.isSafeInteger(profile.id)) throw new Error("GitHub user ID missing.");
  if (String(profile.id) !== String(env.GITHUB_OWNER_ID)) {
    setStage("github-owner-mismatch");
    throw new Error("GitHub owner verification failed.");
  }
  setStage("localcommander-grant");
  return approve(provider, auth, headers, env);
}

const UI_STYLES = `:root {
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
[hidden] { display: none !important; }`;

function signInPage({ title, description, body, headers = new Headers(), status = 200 }) {
  const nonce = crypto.randomUUID();
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "same-origin");
  headers.append("Content-Security-Policy",
    "default-src 'none'; style-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'");
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Local Commander</title>
<style nonce="${nonce}">${UI_STYLES}</style>
</head>
<body class="auth">
<main>
<div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander</div>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(description)}</p>
${body}
</main>
</body>
</html>`, { status, headers });
}

async function authorize(request, env) {
  if (saasEnabled(env)) return saasAuthorize(request, env, roleFor, deviceFor);
  const url = new URL(request.url);
  const provider = env.OAUTH_PROVIDER;
  let stage = "authorization-request";
  try {
    if (url.pathname === "/github/callback" && request.method === "GET" && githubEnabled(env)) {
      return await githubCallback(provider, request, env, (step) => { stage = step; });
    }
    if (url.pathname !== "/authorize") return new Response(null, { status: 404 });
    if (request.method === "GET") {
      const auth = await provider.parseAuthRequest(request);
      const role = roleFor(auth, url.origin);
      const { handle, headers } = await provider.beginConsent(auth);
      const hidden = `<input type="hidden" name="handle" value="${escapeHtml(handle)}">`;
      const github = githubEnabled(env) ? `<form method="post" action="/authorize">${hidden}
<button class="primary" type="submit" name="method" value="github">Sign in with GitHub</button></form>` : "";
      const passphrase = env.OWNER_PASSPHRASE ? `<form method="post" action="/authorize">${hidden}
<label for="passphrase">Owner passphrase</label>
<input id="passphrase" required type="password" name="passphrase" autocomplete="current-password">
<button type="submit" name="method" value="passphrase">Sign in with passphrase</button></form>` : "";
      const separator = github && passphrase ? '<div class="separator">or</div>' : "";
      const methods = github || passphrase ? github + separator + passphrase : "<p>Ask the relay owner to configure a sign-in method.</p>";
      return signInPage({
        title: role === "host" ? "Pair your computer" : "Connect Local Commander",
        description: role === "host" ? "Sign in to pair this computer with your relay." :
          "Sign in to let this client request tools on your paired computer.",
        body: methods + `<details><summary>Connection details</summary>
<code>${escapeHtml(auth.redirectUri)}</code></details>`,
        headers,
      });
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (request.headers.get("Origin") !== url.origin) {
      return signInPage({
        title: "Sign-in request rejected",
        description: "Open a fresh sign-in link from Local Commander and submit the form on this site.",
        body: "",
        status: 403,
      });
    }
    const form = await request.formData();
    const method = form.get("method");
    if (method === "github" && githubEnabled(env)) {
      stage = "github-consent";
      const approved = await provider.approveConsent(request, String(form.get("handle")));
      stage = "github-redirect";
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const { state, headers } = await provider.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
      const login = new URL("https://github.com/login/oauth/authorize");
      login.search = new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        redirect_uri: env.RELAY_ORIGIN + "/github/callback",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      headers.set("Location", login);
      return new Response(null, { status: 303, headers });
    }
    if (method !== "passphrase" || !(await matches(form.get("passphrase"), env.OWNER_PASSPHRASE))) {
      return signInPage({ title: "Sign-in failed", description: "The owner passphrase was incorrect. Restart the connection to try again.", body: "", status: 403 });
    }
    const approved = await provider.approveConsent(request, String(form.get("handle")));
    return await approve(provider, approved.request, approved.headers, env);
  } catch (error) {
    const consentErrors = {
      "Missing transaction handle": "missing-handle",
      "This authorization was not started in this browser; start again": "missing-browser-cookie",
      "This authorization belongs to a different browser session; start again": "browser-cookie-mismatch",
      "This authorization expired or was already used; start again": "expired-or-used",
    };
    const detail = error?.description;
    if (stage === "github-consent" && Object.hasOwn(consentErrors, detail)) {
      const reason = consentErrors[detail];
      const description = reason.includes("cookie")
        ? "Restart the connection and open the new link in the same browser with cookies enabled."
        : "Restart the connection and submit the new sign-in form once.";
      return signInPage({
        title: "Sign-in could not continue",
        description,
        body: "<code>github-consent/" + reason + "</code>",
        status: 400,
      });
    }
    return new Response(`Authorization failed (${stage}). Restart the connection from your client.`, {
      status: 400, headers: { "Cache-Control": "no-store" },
    });
  }
}

async function hostRequest(request, env, path, device, tenant = null) {
  if (path === hostPrefix + "poll") {
    if (request.headers.get("X-Local-Commander-Heartbeat") === "1") {
      if (tenant) await saas.touchDevice(env.SAAS_DB, tenant.account, tenant.deviceId);
      else await relay(env, "/heartbeat", { device }, "@dashboard");
    }
    return relay(env, "/poll", {}, device, tenant);
  }
  if (path !== hostPrefix + "result") return new Response(null, { status: 404 });
  const raw = await request.text();
  if (raw.length > 620_000) return new Response(null, { status: 413 });
  try { return await relay(env, "/result", JSON.parse(raw), device, tenant); }
  catch { return new Response(null, { status: 400 }); }
}

const oauthOptions = {
  apiRoute: "/mcp",
  apiHandler: {
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const tenantMode = saasEnabled(env);
      let account = null;
      if (tenantMode) {
        account = await saas.accountForGrant(env.SAAS_DB, ctx.props?.tenant, ctx.props?.epoch);
        if (!account) return new Response(null, { status: 403 });
      } else if (ctx.props?.owner !== true) return new Response(null, { status: 403 });
      if (path.startsWith(hostPrefix)) {
        if (ctx.props.role !== "host") return new Response(null, { status: 403 });
        if (tenantMode) {
          const device = await saas.activeDevice(env.SAAS_DB, account, ctx.props.device);
          if (!device || device.id !== ctx.props.deviceId) return new Response(null, { status: 403 });
          return hostRequest(request, env, path, device.name, { account, deviceId: device.id });
        }
        return hostRequest(request, env, path, ctx.props.device ?? "default");
      }
      if (path === "/mcp/dashboard") {
        if (tenantMode || ctx.props.role !== "dashboard") return new Response(null, { status: 403 });
        return relay(env, "/devices", {}, "@dashboard");
      }
      if (path !== "/mcp") return new Response(null, { status: 404 });
      if (tenantMode ? ctx.props.role !== "mcp" : ["host", "dashboard"].includes(ctx.props.role)) {
        return new Response(null, { status: 403 });
      }
      const raw = await request.text();
      if (raw.length > 65536) return new Response(null, { status: 413 });
      let message;
      try { message = JSON.parse(raw); } catch { return rpc(null, null, -32700, "Parse error"); }
      if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
        return rpc(null, null, -32600, "Invalid request");
      }
      const { id, method, params } = message;
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "initialize") {
        const supported = ["2025-03-26", "2025-06-18", "2025-11-25"];
        const version = params?.protocolVersion;
        return rpc(id, {
          protocolVersion: supported.includes(version) ? version : supported.at(-1),
          capabilities: { tools: {} },
          serverInfo: { name: "local-commander", version: "0.2.0" },
        });
      }
      if (method === "ping") return rpc(id, {});
      if (method === "tools/list") return rpc(id, { tools: [schema, shellSchema, jobStatusSchema, listDevicesSchema, imageSchema] });
      if (method !== "tools/call") return rpc(id, null, -32601, "Method not found");
      const args = params?.arguments ?? {};
      if (params?.name === listDevicesSchema.name && typeof args === "object" &&
          !Array.isArray(args) && Object.keys(args).length === 0) {
        const devices = tenantMode ? await saas.listActiveDevices(env.SAAS_DB, account) :
          (await (await relay(env, "/devices", {}, "@dashboard")).json()).devices;
        const now = Date.now();
        const rows = devices.map(({ name, lastSeen }) =>
          name + " · " + (lastSeen && now - lastSeen < 90_000 ? "Online" : "Offline") +
          (lastSeen ? " · " + new Date(lastSeen).toISOString() : ""));
        return rpc(id, { content: [{ type: "text", text: rows.join("\n") || "No devices have checked in yet." }] });
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) return rpc(id, null, -32602, "Invalid arguments");
      const { device = "default", ...toolArgs } = args;
      if (typeof device !== "string" || !devicePattern.test(device)) {
        return rpc(id, null, -32602, "Invalid device name");
      }
      let job;
      if (params.name === schema.name && Object.keys(toolArgs).length === 1 && tools.includes(toolArgs.tool)) {
        job = { tool: toolArgs.tool };
      } else if (params.name === shellSchema.name && Object.keys(toolArgs).every((key) => ["command", "permission", "mode"].includes(key)) &&
          (toolArgs.permission === undefined || ["once", "session"].includes(toolArgs.permission)) &&
          (toolArgs.mode === undefined || ["foreground", "background"].includes(toolArgs.mode)) && typeof toolArgs.command === "string" &&
          toolArgs.command.length <= 65536 && toolArgs.command.trim() && !toolArgs.command.includes("\0")) {
        job = { tool: shellSchema.name, command: toolArgs.command, permission: toolArgs.permission, mode: toolArgs.mode };
      } else if (params.name === imageSchema.name && Object.keys(toolArgs).every(key => ["path", "max_size"].includes(key)) &&
          typeof toolArgs.path === "string" && toolArgs.path.length > 0 && toolArgs.path.length <= 4096 && !toolArgs.path.includes("\0") &&
          (toolArgs.max_size === undefined || Number.isInteger(toolArgs.max_size) && toolArgs.max_size >= 128 && toolArgs.max_size <= 1536)) {
        job = { tool: imageSchema.name, path: toolArgs.path, max_size: toolArgs.max_size ?? 1024 };
      } else if (params.name === jobStatusSchema.name && Object.keys(toolArgs).length === 1 &&
          typeof toolArgs.job_id === "string" && /^[0-9a-f]{32}$/.test(toolArgs.job_id)) {
        job = { tool: jobStatusSchema.name, job_id: toolArgs.job_id };
      } else {
        return rpc(id, null, -32602, "Invalid tool or arguments");
      }
      let tenant = null;
      if (tenantMode) {
        const registered = await saas.activeDevice(env.SAAS_DB, account, device);
        if (!registered) return rpc(id, failure("No active device with that name in your account."));
        tenant = { account, deviceId: registered.id };
      }
      const response = await relay(env, "/call", job, device, tenant);
      return rpc(id, await response.json());
    },
  },
  defaultHandler: { fetch: authorize },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: ["mcp:read", hostScope, "dashboard:read"],
  accessTokenTTL: 3600,
  clientIdMetadataDocumentEnabled: false,
};

let oauth;

function rpc(id, result, code, message) {
  return json({ jsonrpc: "2.0", id, ...(code ? { error: { code, message } } : { result }) });
}

function relay(env, path, data, device, tenant = null) {
  const lane = tenant ? "tenant:" + tenant.account.id + ":device:" + tenant.deviceId :
    device === "default" ? "single-host" : "device:" + device;
  const stub = env.RELAY.get(env.RELAY.idFromName(lane));
  return stub.fetch("https://relay.internal" + path, { method: "POST", body: JSON.stringify(data) });
}

function failure(text) {
  return { content: [{ type: "text", text }], isError: true };
}

export class Relay extends DurableObject {
  pending = new Map();

  async alarm() {
    await this.ctx.storage.delete("pairing");
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/pairing/create") {
      const record = await request.json();
      return this.ctx.blockConcurrencyWhile(async () => {
        const storage = this.ctx.storage;
        const existing = await storage.get("pairing");
        if (existing && Date.now() < existing.expires) return new Response(null, { status: 409 });
        const expires = Date.now() + 300_000;
        await storage.setAlarm(expires);
        await storage.put("pairing", { ...record, expires, attempts: 0 });
        return new Response(null, { status: 204 });
      });
    }
    if (pathname === "/pairing/redeem") {
      const { pin, challenge, device, clientId } = await request.json();
      return this.ctx.blockConcurrencyWhile(async () => {
        const storage = this.ctx.storage;
        const record = await storage.get("pairing");
        if (!record || Date.now() >= record.expires) return json({ error: "expired" }, 410);
        if (record.challenge !== challenge) return json({ error: "invalid_request" }, 403);
        if (device && record.device && device !== record.device) return json({ error: "invalid_device" }, 403);
        if (clientId && record.clientId && clientId !== record.clientId) return json({ error: "invalid_client" }, 403);
        if (record.attempts >= 5 || !record.code) return json({ error: "locked" }, 429);
        if (await equalSecret(pin, record.pin)) {
          const code = record.code;
          await storage.delete("pairing");
          return json({ code });
        }
        const attempts = record.attempts + 1;
        await storage.put("pairing", attempts === 5
          ? { expires: record.expires, attempts, challenge, device: record.device, clientId: record.clientId }
          : { ...record, attempts });
        return json({ error: attempts === 5 ? "locked" : "incorrect", remaining: 5 - attempts },
                    attempts === 5 ? 429 : 400);
      });
    }
    if (pathname === "/heartbeat") {
      const { device } = await request.json();
      await this.ctx.storage.put("device:" + device, Date.now());
      return new Response(null, { status: 204 });
    }
    if (pathname === "/headless-users/list") {
      const entries = await this.ctx.storage.list({ prefix: "hluser:" });
      const users = [];
      for (const [key, val] of entries) {
        if (!val) continue;
        users.push({
          username: key.slice(7),
          allowedDevices: val.allowedDevices ?? [],
          revoked: Boolean(val.revoked),
          expiresAt: val.expiresAt ?? null,
          createdAt: val.createdAt ?? null,
          createdBy: val.createdBy ?? "davlug3",
          lastUsedAt: val.lastUsedAt ?? null,
        });
      }
      return json({ users });
    }
    if (pathname === "/headless-users/grant") {
      const { username, passwordHash, salt, iterations, allowedDevices, expiresAt, createdBy } = await request.json();
      await this.ctx.storage.put("hluser:" + username, {
        passwordHash,
        salt,
        iterations,
        allowedDevices,
        expiresAt: expiresAt ?? null,
        revoked: false,
        createdAt: Date.now(),
        createdBy: createdBy ?? "davlug3",
        lastUsedAt: null,
      });
      return json({ ok: true, username });
    }
    if (pathname === "/headless-users/revoke") {
      const { username } = await request.json();
      const existing = await this.ctx.storage.get("hluser:" + username);
      if (!existing) return json({ error: "not_found" }, 404);
      await this.ctx.storage.put("hluser:" + username, { ...existing, revoked: true });
      return json({ ok: true, username, revoked: true });
    }
    if (pathname === "/headless-users/verify") {
      const { username, password, device } = await request.json();
      const user = await this.ctx.storage.get("hluser:" + username);
      if (!user || user.revoked) return json({ ok: false, error: "unauthorized" }, 403);
      if (user.expiresAt && Date.now() >= user.expiresAt) return json({ ok: false, error: "expired" }, 403);
      const allowed = Array.isArray(user.allowedDevices) ? user.allowedDevices : [];
      if (device && !allowed.includes("*") && !allowed.includes(device)) {
        return json({ ok: false, error: "device_not_allowed" }, 403);
      }
      const keyMaterial = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveBits"],
      );
      const derived = await crypto.subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt: Uint8Array.from(atob(user.salt), c => c.charCodeAt(0)), iterations: user.iterations || 100_000 },
        keyMaterial,
        256,
      );
      const candidateHex = Array.from(new Uint8Array(derived), b => b.toString(16).padStart(2, "0")).join("");
      const ok = await equalSecret(candidateHex, user.passwordHash);
      if (!ok) return json({ ok: false, error: "unauthorized" }, 403);
      await this.ctx.storage.put("hluser:" + username, { ...user, lastUsedAt: Date.now() });
      return json({ ok: true, username, allowedDevices: allowed });
    }
    if (pathname === "/devices") {
      const devices = await this.ctx.storage.list({ prefix: "device:", limit: 128 });
      return json({ devices: Array.from(devices, ([key, lastSeen]) => ({ name: key.slice(7), lastSeen })) });
    }
    if (pathname === "/call") {
      const payload = await request.json();
      if (this.pending.size >= 4) return json(failure("Local Commander is busy."));
      const id = crypto.randomUUID();
      const expiresAt = Date.now() + (payload.tool === shellSchema.name ? 70_000 : 25_000);
      const result = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          resolve(failure("The local host did not respond. Check that connect.py is running."));
        }, expiresAt - Date.now());
        this.pending.set(id, { payload, resolve, timer, expiresAt, claimed: false });
      });
      return json(result);
    }
    if (pathname === "/poll") {
      for (const [id, job] of this.pending) {
        if (job.claimed) continue;
        job.claimed = true;
        return json({ id, ...job.payload, remainingMs: Math.max(0, job.expiresAt - Date.now()) });
      }
      return new Response(null, { status: 204 });
    }
    if (pathname !== "/result") return new Response(null, { status: 404 });
    const { id, text, failed, image } = await request.json();
    const job = this.pending.get(id);
    if (!job?.claimed || typeof text !== "string" || text.length > 16_384 || typeof failed !== "boolean") {
      return new Response(null, { status: 400 });
    }
    const content = resultContent(job.payload.tool, text, failed, image);
    if (!content) return new Response(null, { status: 400 });
    this.pending.delete(id);
    clearTimeout(job.timer);
    job.resolve({ content, isError: failed });
    return new Response(null, { status: 204 });
  }
}

function remoteDashboard() {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander · Devices</title>
<style nonce="${nonce}">${UI_STYLES}</style>
<body><main><div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander</div><h1>Devices</h1><p id="state" role="status">Sign in to view your devices.</p>
<button id="sign-in">Sign in</button><ul id="devices"></ul></main>
<script nonce="${nonce}">
const statusLine = document.querySelector("#state");
const button = document.querySelector("#sign-in");
const list = document.querySelector("#devices");
const callback = location.origin + location.pathname;
const resource = location.origin + "/mcp";
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2,"0")).join("");
async function post(path, body, headers={}) {
  const response = await fetch(path,{method:"POST",body,headers,cache:"no-store"});
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}
button.onclick = async () => {
  button.disabled = true;
  try {
    const registration = await post("/register",JSON.stringify({
      client_name:"Local Commander dashboard",redirect_uris:[callback],
      token_endpoint_auth_method:"none",grant_types:["authorization_code"],response_types:["code"]
    }),{"Content-Type":"application/json"});
    const verifier=random(), state=random();
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
    const challenge=btoa(String.fromCharCode(...new Uint8Array(hash))).split("+").join("-").split("/").join("_").split("=")[0];
    sessionStorage.setItem("lc-dashboard-oauth",JSON.stringify({client_id:registration.client_id,verifier,state}));
    location.assign("/authorize?"+new URLSearchParams({
      client_id:registration.client_id,redirect_uri:callback,resource,response_type:"code",
      scope:"dashboard:read",state,code_challenge:challenge,code_challenge_method:"S256"
    }));
  } catch { statusLine.textContent="Could not start sign-in. Try again."; button.disabled=false; }
};
async function refresh(token) {
  try {
    const data=await post("/mcp/dashboard", "{}", {Authorization:"Bearer "+token,"Content-Type":"application/json"});
    list.replaceChildren(...data.devices.map(device => {
      const item=document.createElement("li");
      const age=Date.now()-device.lastSeen;
      item.textContent=device.name+" · "+(age < 90000 ? "Online" : "Offline")+" · "+
        new Date(device.lastSeen).toLocaleString();
      return item;
    }));
    statusLine.textContent=data.devices.length?"Last check-in shown in your local time.":"No devices have checked in yet.";
    setTimeout(()=>refresh(token),15000);
  } catch {
    list.replaceChildren();
    statusLine.textContent="Could not load devices. Sign in again.";
    button.hidden=false;
  }
}
async function finish() {
  const params=new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return;
  history.replaceState(null,"",location.pathname);
  const pending=JSON.parse(sessionStorage.getItem("lc-dashboard-oauth") || "null");
  sessionStorage.removeItem("lc-dashboard-oauth");
  try {
    if (!pending || params.get("state")!==pending.state || params.get("iss")!==location.origin || !params.has("code")) throw new Error();
    const token=await post("/token",new URLSearchParams({
      grant_type:"authorization_code",client_id:pending.client_id,code_verifier:pending.verifier,
      code:params.get("code"),redirect_uri:callback,resource
    }));
    button.hidden=true;
    await refresh(token.access_token);
  } catch { statusLine.textContent="Sign-in did not complete. Try again."; }
}
finish();
</script></html>`, { headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" +
      nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  }});
}

function headlessPairPage() {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander · Pairing</title>
<style nonce="${nonce}">${UI_STYLES}</style>
<body class="auth"><main><div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander</div><h1>Pairing code</h1><p id="message" role="status">Start pairing from your terminal.</p>
<div class="pair-actions"><textarea id="code" rows="3" readonly hidden aria-label="One-time pairing code"></textarea><button id="copy" type="button" hidden>Copy code</button></div></main>
<script nonce="${nonce}">
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const code = params.get("code"), state = params.get("state"), pin = params.get("pin");
const shortCode = pin && /^[0-9]{6}$/.test(pin);
if (shortCode || (code && state && params.get("iss") === location.origin)) {
  const field = document.getElementById("code");
  field.value = shortCode ? pin : state + ":" + code;
  if (shortCode) {
    field.rows = 1;
    field.setAttribute("data-pin", "");
  }
  field.hidden = false;
  const copy = document.getElementById("copy");
  const message = document.getElementById("message");
  copy.hidden = false;
  message.textContent = "Enter this code in the terminal that started pairing.";
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      message.textContent = "Code copied. Paste it into your terminal.";
    } catch {
      field.focus();
      field.select();
      message.textContent = "The code is selected. Copy it and paste it into your terminal.";
    }
  };
}
</script></html>`, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce +
      "'; style-src 'nonce-" + nonce + "'; frame-ancestors 'none'; base-uri 'none'",
  }});
}

const repositoryURL = "https://github.com/davlug3/local-commander";
const installerURL = "https://raw.githubusercontent.com/davlug3/local-commander/main/install.sh";

async function readmeHome() {
  let upstream;
  try {
    upstream = await fetch("https://api.github.com/repos/davlug3/local-commander/readme?ref=main", {
      headers: { Accept: "application/vnd.github.html+json", "User-Agent": "LocalCommander" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200": 300, "300-599": 0 } },
    });
    const type = upstream.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (!upstream.ok || !["text/html", "application/vnd.github.html+json"].includes(type)) {
      throw new Error("GitHub README unavailable");
    }
  } catch {
    return new Response("README temporarily unavailable. Visit " + repositoryURL + " or use /install.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const readme = await upstream.text();
  const nonce = crypto.randomUUID();
  const page = new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander</title>
<style nonce="${nonce}">
${UI_STYLES}
nav{display:flex;flex-wrap:wrap;gap:16px;padding-bottom:16px;border-bottom:1px solid var(--edge)}
article{overflow-wrap:anywhere}
article ul,article ol{display:block;padding-inline-start:1.6rem}
article ul{list-style:disc}
article li{padding:0;margin:.45rem 0;border:0;background:none}
article li a{display:inline;min-height:0;margin:0}
article ol > li > pre{margin-top:.75rem}
article pre{min-height:0;overflow:auto;white-space:pre}
article code{display:inline}
article img{max-width:100%;height:auto}
</style></head>
<body><main><nav aria-label="Local Commander"><a href="/install">Installer</a><a href="/dashboard">Dashboard</a><a href="${repositoryURL}">GitHub</a></nav>
<article>${readme}</article></main></body></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'nonce-" + nonce +
        "'; img-src https://github.com https://raw.githubusercontent.com https://githubusercontent.com https://*.githubusercontent.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
  const rewrite = (attribute, base) => ({ element(element) {
    const raw = element.getAttribute(attribute);
    if (!raw || raw.startsWith("#")) return;
    try {
      const url = new URL(raw, base);
      if (url.protocol === "https:") element.setAttribute(attribute, url.href);
      else element.removeAttribute(attribute);
    } catch { element.removeAttribute(attribute); }
  }});
  return new HTMLRewriter()
    .on("article a[href]", rewrite("href", repositoryURL + "/blob/main/"))
    .on("article img[src]", rewrite("src", installerURL.replace(/install\.sh$/, "")))
    .transform(page);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.origin !== env.RELAY_ORIGIN) return new Response(null, { status: 404 });
    if (saasEnabled(env)) {
      if (!env.SAAS_DB) return new Response("The account database is unavailable.", { status: 503 });
      const response = await webRequest(request, env);
      if (response) return response;
      if (url.pathname.startsWith("/pair/") || url.pathname.startsWith("/pair-pin/")) {
        return new Response(null, { status: 404 });
      }
      const token = saas.headlessToken(request);
      if (token && url.pathname.startsWith(hostPrefix)) {
        if (request.method !== "POST") return new Response(null, { status: 405 });
        const session = await saas.accountForHost(env.SAAS_DB, token);
        if (!session) return new Response(null, { status: 401 });
        return hostRequest(request, env, url.pathname, session.name, { account: session, deviceId: session.device_id });
      }
    }
    if (!saasEnabled(env) && (request.method === "GET" || request.method === "HEAD") && url.pathname === "/") {
      const response = await readmeHome();
      return request.method === "HEAD" ? new Response(null, response) : response;
    }
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/install" && !saasEnabled(env)) {
      return Response.redirect(installerURL, 302);
    }
    if (request.method === "GET" && url.pathname === "/dashboard") return remoteDashboard();
    if (url.pathname.startsWith("/admin/headless-users")) {
      const authHeader = request.headers.get("Authorization") ?? "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!bearer) return json({ error: "unauthorized" }, 401);
      const tokenInfo = await oauth.verifyToken?.(bearer).catch(() => null);
      const isOwner = Boolean(tokenInfo?.props?.owner && tokenInfo?.props?.admin);
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (request.method === "GET" && url.pathname === "/admin/headless-users") {
        const res = await relay(env, "/headless-users/list", {}, "admin:headless");
        return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/admin/headless-users") {
        const raw = await request.text();
        if (raw.length > 2048) return json({ error: "invalid_request" }, 400);
        let body;
        try { body = JSON.parse(raw); } catch { return json({ error: "invalid_request" }, 400); }
        const username = String(body?.username ?? "").trim();
        const password = String(body?.password ?? "");
        const allowedDevices = Array.isArray(body?.allowed_devices) ? body.allowed_devices.map(String) : ["*"];
        const ttlHours = Number(body?.ttl_hours ?? 0);
        if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(username) || password.length < 16) {
          return json({ error: "invalid_username_or_password" }, 400);
        }
        const saltBytes = crypto.getRandomValues(new Uint8Array(16));
        const salt = btoa(String.fromCharCode(...saltBytes));
        const iterations = 100_000;
        const keyMaterial = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
        const derived = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations }, keyMaterial, 256);
        const passwordHash = Array.from(new Uint8Array(derived), b => b.toString(16).padStart(2, "0")).join("");
        const expiresAt = ttlHours > 0 ? Date.now() + ttlHours * 3600_000 : null;
        const res = await relay(env, "/headless-users/grant", {
          username, passwordHash, salt, iterations, allowedDevices, expiresAt, createdBy: "davlug3"
        }, "admin:headless");
        return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
      if (request.method === "POST" && url.pathname === "/admin/headless-users/revoke") {
        const body = await request.json().catch(() => ({}));
        const username = String(body?.username ?? "").trim();
        if (!username) return json({ error: "invalid_request" }, 400);
        const res = await relay(env, "/headless-users/revoke", { username }, "admin:headless");
        return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
      return json({ error: "not_found" }, 404);
    }
    if (request.method === "POST" && url.pathname === "/pair-pin/redeem") {
      const raw = await request.text();
      if (raw.length > 2048) return json({ error: "invalid_request" }, 400);
      let body;
      try { body = JSON.parse(raw); } catch { return json({ error: "invalid_request" }, 400); }
      const { state, pin, verifier, device, client_id: clientId, username, password } = body ?? {};
      if (typeof state !== "string" || !pairingKey.test(state) ||
          typeof pin !== "string" || !/^[0-9]{6}$/.test(pin) ||
          typeof verifier !== "string" || !/^[A-Za-z0-9_-]{64}$/.test(verifier) ||
          typeof username !== "string" || !username.trim() ||
          typeof password !== "string" || !password) {
        return json({ error: "invalid_request" }, 400);
      }
      if (device !== undefined && (typeof device !== "string" || !devicePattern.test(device))) {
        return json({ error: "invalid_request" }, 400);
      }
      if (clientId !== undefined && (typeof clientId !== "string" || clientId.length > 256)) {
        return json({ error: "invalid_request" }, 400);
      }
      const verifyRes = await relay(env, "/headless-users/verify", { username: username.trim(), password, device }, "admin:headless");
      if (!verifyRes.ok) {
        return json({ error: "headless_unauthorized" }, 403);
      }
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      return relay(env, "/pairing/redeem", { pin, challenge, device, clientId }, "@pair:" + state);
    }
    if (request.method === "GET" &&
        (url.pathname.startsWith("/pair/") || url.pathname.startsWith("/pair-pin/")) &&
        devicePattern.test(url.pathname.split("/").at(-1))) {
      return headlessPairPage();
    }
    oauth ??= new OAuthProvider({
      ...oauthOptions,
      resourceMetadata: {
        resource: env.RELAY_ORIGIN + "/mcp",
        authorization_servers: [env.RELAY_ORIGIN],
      },
      requiredScopes: ["mcp:read"],
    });
    return oauth.fetch(request, env, ctx);
  },
  async scheduled(_controller, env) {
    if (saasEnabled(env) && env.SAAS_DB) await saas.cleanup(env.SAAS_DB);
  },
};
