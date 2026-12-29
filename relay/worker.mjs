import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, authorizationErrorRedirect, getOAuthApi } from "@cloudflare/workers-oauth-provider";
import {
  devicePattern, githubCallback, githubEnabled, handleAdminRequest,
  handleHeadlessAuthorize, hostPrefix, hostScope, json, roleFor,
} from "./auth.mjs";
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
  description: "Run a Bash command on the paired host. Shell access is enabled for the lifetime of the host-client session after interactive startup confirmation or one-time headless token enrollment. Commands run without per-command approval. Use background mode for installs, builds, or other long-running commands.",
  inputSchema: {
    type: "object",
    properties: {
      device: deviceField,
      command: { type: "string", minLength: 1, maxLength: 65536 },
      mode: { type: "string", enum: ["foreground", "background"] },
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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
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
  headers.set("X-Content-Type-Options", "nosniff");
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
  const url = new URL(request.url);
  const provider = getOAuthApi({
    ...oauthOptions,
    resourceMetadata: { resource: env.RELAY_ORIGIN + "/mcp", authorization_servers: [env.RELAY_ORIGIN] },
    requiredScopes: ["mcp:read"],
  }, env);
  let stage = "authorization-request";
  try {
    if (url.pathname === "/github/callback" && request.method === "GET" && githubEnabled(env)) {
      return await githubCallback(provider, request, env, (step) => { stage = step; }, { authorizationErrorRedirect });
    }
    if (url.pathname === "/headless/authorize" && request.method === "POST") {
      return await handleHeadlessAuthorize(
        provider, await request.text(), env,
        (path, data) => relay(env, path, data, "admin:enrollments"),
      );
    }
    if (url.pathname !== "/authorize") return new Response(null, { status: 404 });
    if (request.method === "GET") {
      const auth = await provider.parseAuthRequest(request);
      const role = roleFor(auth, url.origin);
      const { handle, headers } = await provider.beginConsent(auth);
      const hidden = `<input type="hidden" name="handle" value="${escapeHtml(handle)}">`;
      const methods = githubEnabled(env) ? `<form method="post" action="/authorize">${hidden}
<button class="primary" type="submit" name="method" value="github">Sign in with GitHub</button></form>` :
        "<p>Ask the relay owner to configure GitHub sign-in.</p>";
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
        client_id: env.GH_CLIENT_ID,
        redirect_uri: env.RELAY_ORIGIN + "/github/callback",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      headers.set("Location", login);
      return new Response(null, { status: 303, headers });
    }
    return signInPage({
      title: "Sign-in failed", description: "Use GitHub sign-in to continue. Restart the connection to try again.", body: "", status: 403,
    });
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

async function hostRequest(request, env, path, device, enrollmentId) {
  const access = await relay(env, "/devices/check", { device, enrollmentId }, "admin:enrollments");
  if (!access.ok) return new Response(null, { status: 503 });
  const deviceAccess = await access.json();
  if (deviceAccess.managed && !deviceAccess.active) return new Response(null, { status: 403 });
  if (path === hostPrefix + "poll") {
    if (request.headers.get("X-Local-Commander-Heartbeat") === "1") {
      await relay(env, "/heartbeat", { device }, "@dashboard");
    }
    return relay(env, "/poll", {}, device);
  }
  if (path !== hostPrefix + "result") return new Response(null, { status: 404 });
  const raw = await request.text();
  if (raw.length > 620_000) return new Response(null, { status: 413 });
  try { return await relay(env, "/result", JSON.parse(raw), device); }
  catch { return new Response(null, { status: 400 }); }
}

const oauthOptions = {
  apiRoute: "/mcp",
  apiHandler: {
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      if (ctx.props?.owner !== true) return new Response(null, { status: 403 });
      if (path.startsWith(hostPrefix)) {
        if (ctx.props.role !== "host") return new Response(null, { status: 403 });
        return hostRequest(request, env, path, ctx.props.device ?? "default", ctx.props.enrollmentId);
      }
      if (path === "/mcp/dashboard") {
        if (ctx.props.role !== "dashboard") return new Response(null, { status: 403 });
        return relay(env, "/devices", {}, "@dashboard");
      }
      if (path !== "/mcp") return new Response(null, { status: 404 });
      if (["host", "dashboard"].includes(ctx.props.role)) {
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
        const devices = (await (await relay(env, "/devices", {}, "@dashboard")).json()).devices;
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
      } else if (params.name === shellSchema.name && Object.keys(toolArgs).every((key) => ["command", "mode"].includes(key)) &&
          (toolArgs.mode === undefined || ["foreground", "background"].includes(toolArgs.mode)) && typeof toolArgs.command === "string" &&
          toolArgs.command.length <= 65536 && toolArgs.command.trim() && !toolArgs.command.includes("\0")) {
        job = { tool: shellSchema.name, command: toolArgs.command, mode: toolArgs.mode };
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
      const response = await relay(env, "/call", job, device);
      return rpc(id, await response.json());
    },
  },
  defaultHandler: { fetch: authorize },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  scopesSupported: ["mcp:read", hostScope, "dashboard:read"],
  accessTokenTTL: 3600,
  refreshTokenTTL: 30 * 24 * 3600,
  clientIdMetadataDocumentEnabled: false,
};

let oauth;

function rpc(id, result, code, message) {
  return json({ jsonrpc: "2.0", id, ...(code ? { error: { code, message } } : { result }) });
}

function relay(env, path, data, device) {
  const lane = device === "default" ? "single-host" : "device:" + device;
  const stub = env.RELAY.get(env.RELAY.idFromName(lane));
  return stub.fetch("https://relay.internal" + path, { method: "POST", body: JSON.stringify(data) });
}

function failure(text) {
  return { content: [{ type: "text", text }], isError: true };
}

export class Relay extends DurableObject {
  pending = new Map();

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/heartbeat") {
      const { device } = await request.json();
      await this.ctx.storage.put("device:" + device, Date.now());
      return new Response(null, { status: 204 });
    }
    if (pathname === "/enrollment/create") {
      const { tokenHash, device, createdBy, expiresAt } = await request.json();
      if (!/^[a-f0-9]{64}$/.test(tokenHash ?? "") || !devicePattern.test(device ?? "") ||
          typeof createdBy !== "string" || !/^\d+$/.test(createdBy) ||
          !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return json({ error: "invalid_request" }, 400);
      const now = Date.now();
      let startAfter;
      while (true) {
        const previous = await this.ctx.storage.list({
          prefix: "enrollment:", limit: 256, ...(startAfter ? { startAfter } : {}),
        });
        if (!previous.size) break;
        let lastKey = startAfter;
        for (const [key, grant] of previous) {
          lastKey = key;
          if (grant.usedAt || now >= grant.expiresAt || grant.device === device) await this.ctx.storage.delete(key);
        }
        if (previous.size < 256 || lastKey === startAfter) break;
        startAfter = lastKey;
      }
      await this.ctx.storage.put("enrollment:" + tokenHash, {
        device, createdBy, createdAt: now, expiresAt, usedAt: null,
      });
      return json({ ok: true });
    }
    if (pathname === "/enrollment/redeem") {
      const { tokenHash, device, enrollmentId } = await request.json();
      if (!/^[a-f0-9]{64}$/.test(tokenHash ?? "") || !devicePattern.test(device ?? "") ||
          typeof enrollmentId !== "string" || !/^[0-9a-f-]{36}$/.test(enrollmentId)) {
        return json({ error: "invalid_request" }, 400);
      }
      return this.ctx.blockConcurrencyWhile(async () => {
        const storage = this.ctx.storage;
        const grant = await storage.get("enrollment:" + tokenHash);
        if (!grant) return json({ error: "unknown_token" }, 403);
        if (grant.usedAt) return json({ error: "token_already_used" }, 403);
        if (Date.now() >= grant.expiresAt) return json({ error: "token_expired" }, 403);
        if (grant.device !== device) return json({ error: "device_mismatch", expectedDevice: grant.device }, 403);
        const usedAt = Date.now();
        await storage.put("enrollment:" + tokenHash, { ...grant, usedAt });
        await storage.put("managed-device:" + device, {
          active: true, enrollmentId, enrolledAt: usedAt, enrolledBy: grant.createdBy, lastUsedAt: usedAt,
        });
        return json({ ok: true, device, createdBy: grant.createdBy });
      });
    }
    if (pathname === "/enrollment/attach-grant") {
      const { device, enrollmentId, userId, grantId } = await request.json();
      if (!devicePattern.test(device ?? "") || typeof enrollmentId !== "string" || enrollmentId.length > 64 ||
          typeof userId !== "string" || !/^\d+$/.test(userId) ||
          typeof grantId !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(grantId)) {
        return json({ error: "invalid_request" }, 400);
      }
      return this.ctx.blockConcurrencyWhile(async () => {
        const key = "managed-device:" + device;
        const record = await this.ctx.storage.get(key);
        if (!record || record.active !== true || record.enrollmentId !== enrollmentId) {
          return json({ error: "stale_enrollment" }, 409);
        }
        await this.ctx.storage.put(key, { ...record, oauthGrantId: grantId, oauthUserId: userId });
        return json({ ok: true });
      });
    }
    if (pathname === "/devices/get") {
      const { device } = await request.json();
      if (!devicePattern.test(device ?? "")) return json({ error: "invalid_request" }, 400);
      const record = await this.ctx.storage.get("managed-device:" + device);
      return json({ record: record || null });
    }
    if (pathname === "/devices/check") {
      const { device, enrollmentId } = await request.json();
      if (!devicePattern.test(device ?? "")) return json({ error: "invalid_request" }, 400);
      const record = await this.ctx.storage.get("managed-device:" + device);
      return json(record ? {
        managed: true, active: record.active === true && record.enrollmentId === enrollmentId,
      } : { managed: false, active: true });
    }
    if (pathname === "/devices/list-managed") {
      const entries = await this.ctx.storage.list({ prefix: "managed-device:", limit: 128 });
      const devices = [];
      for (const [key, value] of entries) {
        const name = key.slice("managed-device:".length);
        devices.push({
          name,
          active: value.active === true,
          enrolledAt: value.enrolledAt ?? null,
          enrolledBy: value.enrolledBy ?? null,
          lastUsedAt: value.lastUsedAt ?? null,
          lastSeen: (await this.ctx.storage.get("device:" + name)) ?? null,
          ...(value.oauthGrantId ? { oauthGrantId: value.oauthGrantId } : {}),
          ...(value.oauthUserId ? { oauthUserId: value.oauthUserId } : {}),
        });
      }
      return json({ devices });
    }
    if (pathname === "/devices/revoke") {
      const { device } = await request.json();
      if (!devicePattern.test(device ?? "")) return json({ error: "invalid_request" }, 400);
      const key = "managed-device:" + device;
      const record = await this.ctx.storage.get(key);
      if (!record) return json({ error: "not_found" }, 404);
      await this.ctx.storage.put(key, { ...record, active: false, revokedAt: Date.now() });
      return json({ ok: true, device, revoked: true });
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
    "X-Content-Type-Options": "nosniff",
  }});
}

function adminDashboard() {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Commander · Admin</title>
<style nonce="${nonce}">${UI_STYLES}
.panel{background:var(--card);border:1px solid var(--edge);border-radius:8px;padding:18px;margin:18px 0}
.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.actions input{max-width:18rem}
.token{font-family:var(--mono);overflow-wrap:anywhere;white-space:pre-wrap}
.device{display:flex;gap:14px;align-items:center;justify-content:space-between}
.device button{min-height:36px;padding:5px 12px}
.device-meta{display:block;color:var(--muted);font-size:.85rem;margin-top:3px}
.device-buttons{display:flex;gap:8px;flex-wrap:wrap}
.identity{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0 4px;padding:12px 16px;border:1px solid var(--edge);border-radius:8px;background:var(--card)}
.identity strong{font-family:var(--mono)}
.identity .muted{color:var(--muted)}
</style>
<body><main><div class="brand"><span class="mark" aria-hidden="true">&gt;_</span>Local Commander / Admin</div>
<h1>Device enrollment</h1><p id="state" role="status">Sign in with an allowlisted GitHub account to manage headless devices.</p>
<button id="sign-in" class="primary">Sign in</button>
<section id="controls" hidden>
<div id="identity" class="identity" aria-label="Signed-in GitHub account" hidden></div>
<div class="panel"><h2>Enroll a device</h2><p>Create a one-time token for a specific device. It expires in five minutes and can only be used once. The client must run with the exact same <code>--device</code> name (enter <code>colab</code> for a Colab runtime using the default notebook settings). Generating a new token for a device replaces any unredeemed token for that device, and redeeming one invalidates that device's previous sessions.</p>
<form id="enroll"><label for="device">Device name (must match client --device)</label><div class="actions"><input id="device" name="device" required pattern="[a-z0-9][a-z0-9-]{0,31}" maxlength="32" value="laptop"><button class="primary" type="submit">Generate token</button></div></form>
<div id="token-panel" hidden><p>Copy this token now. It will not be shown again.</p><textarea id="token" class="token" rows="3" readonly></textarea><p>Minted for device <code id="token-device"></code> — client must use <code>--device</code> <strong id="token-device-name"></strong>.</p><label for="one-liner">One-line setup command (downloads, sets LOCAL_COMMANDER_KEY, and starts the client; embeds the token so it may appear in shell history)</label><textarea id="one-liner" class="token" rows="4" readonly></textarea><div class="actions"><button id="copy" type="button">Copy token</button><button id="copy-cmd" type="button">Copy one-line command</button><span id="expiry"></span></div></div>
</div>
<div class="panel"><h2>Managed devices</h2><p><strong>Extend session</strong> adds 30 days to a device's sign-in without restarting the client (or, if its session already expired, gives you a fresh token below). <strong>Revoke</strong> blocks its existing host session immediately.</p><ul id="devices"></ul></div>
<div class="actions"><button id="sign-out" type="button">Sign out</button></div>
</section></main>
<script nonce="${nonce}">
const stateLine=document.querySelector("#state"), signIn=document.querySelector("#sign-in"), controls=document.querySelector("#controls");
const callback=location.origin+location.pathname, resource=location.origin+"/mcp", storageKey="lc-admin-session-v1";
let accessToken="", refreshInFlight=null;
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
function readStoredSession(){try{const s=JSON.parse(localStorage.getItem(storageKey)||"null");return s&&typeof s.client_id==="string"&&s.client_id&&typeof s.refresh_token==="string"&&s.refresh_token?s:null;}catch{return null;}}
function clearStoredSession(){try{localStorage.removeItem(storageKey);}catch{}}
function adoptToken(token,clientId){const prev=readStoredSession()||{};const session={client_id:clientId||prev.client_id||"",access_token:token.access_token,refresh_token:token.refresh_token||prev.refresh_token||"",expires_at:Date.now()+(Number(token.expires_in)||3600)*1000};accessToken=session.access_token;try{localStorage.setItem(storageKey,JSON.stringify(session));}catch{}}
async function tokenRequest(params){try{const response=await fetch("/token",{method:"POST",body:new URLSearchParams(params),cache:"no-store"});const data=await response.json().catch(()=>({}));return {ok:response.ok,status:response.status,data};}catch{return {ok:false,status:0,data:{}};}}
async function refreshAccessToken(){
  if(refreshInFlight)return refreshInFlight;
  refreshInFlight=(async()=>{
    const session=readStoredSession();
    if(!session)return false;
    const result=await tokenRequest({grant_type:"refresh_token",client_id:session.client_id,refresh_token:session.refresh_token,resource,scope:"dashboard:read"});
    if(!result.ok){if(result.status===400||result.status===401)clearStoredSession();return false;}
    if(typeof result.data.access_token!=="string"||!result.data.access_token||typeof result.data.refresh_token!=="string"||!result.data.refresh_token)return false;
    adoptToken(result.data,session.client_id);
    return true;
  })().finally(()=>{refreshInFlight=null;});
  return refreshInFlight;
}
async function post(path,body,headers={}){const response=await fetch(path,{method:"POST",body,headers,cache:"no-store"});if(!response.ok){const e=new Error("Request failed");e.status=response.status;throw e;}return response.json();}
async function api(path,method="GET",body,retried=false){const response=await fetch(path,{method,headers:{Authorization:"Bearer "+accessToken,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,cache:"no-store"});if(response.status===401&&!retried&&await refreshAccessToken())return api(path,method,body,true);if(!response.ok){const e=new Error("Admin request failed");e.status=response.status;throw e;}return response.json();}
signIn.onclick=async()=>{signIn.disabled=true;try{const registration=await post("/register",JSON.stringify({client_name:"Local Commander admin",redirect_uris:[callback],token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"]}),{"Content-Type":"application/json"});const verifier=random(),state=random();const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));const challenge=btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");sessionStorage.setItem("lc-admin-oauth",JSON.stringify({client_id:registration.client_id,verifier,state}));location.assign("/authorize?"+new URLSearchParams({client_id:registration.client_id,redirect_uri:callback,resource,response_type:"code",scope:"dashboard:read",state,code_challenge:challenge,code_challenge_method:"S256"}));}catch{stateLine.textContent="Could not start sign-in. Try again.";signIn.disabled=false;}};
function showMintedToken(data){document.querySelector("#token").value=data.token;document.querySelector("#token-device").textContent=data.device;document.querySelector("#token-device-name").textContent=data.device;document.querySelector("#one-liner").value='curl -fsSL '+location.origin+'/install | bash && LOCAL_COMMANDER_KEY="'+data.token+'" python3 "$HOME/.local/share/local-commander/connect.py" --headless --device '+data.device+' '+location.origin;document.querySelector("#token-panel").hidden=false;document.querySelector("#expiry").textContent="Expires "+new Date(data.expiresAt).toLocaleTimeString();}
async function loadDevices(){
  const data=await api("/admin/devices");
  const list=document.querySelector("#devices");
  list.replaceChildren();
  for(const device of data.devices){
    const item=document.createElement("li"),row=document.createElement("div"),info=document.createElement("div"),label=document.createElement("span"),meta=document.createElement("span");
    row.className="device";
    label.textContent=device.name+" · "+(device.active?"Active":"Revoked");
    meta.className="device-meta";
    const parts=[];
    if(device.lastSeen)parts.push((Date.now()-device.lastSeen<90000?"Online":"Offline")+" (last seen "+new Date(device.lastSeen).toLocaleTimeString()+")");
    if(device.enrolledAt)parts.push("Enrolled "+new Date(device.enrolledAt).toLocaleString());
    if(device.active)parts.push(device.sessionExpiresAt?"Session expires "+new Date(device.sessionExpiresAt).toLocaleString():"Session expiry unknown · click Extend session to refresh");
    meta.textContent=parts.join(" · ");
    info.append(label,meta);
    row.append(info);
    if(device.active){
      const buttons=document.createElement("div");buttons.className="device-buttons";
      const extend=document.createElement("button");extend.type="button";extend.textContent="Extend session";
      extend.onclick=async()=>{
        extend.disabled=true;
        try{
          const result=await api("/admin/devices/extend","POST",{device:device.name});
          if(result.extendedGrants>0){
            stateLine.textContent="Extended session for "+device.name+" until "+new Date(result.sessionExpiresAt).toLocaleString()+". Keep the client running — no restart or new token needed.";
          }else{
            showMintedToken(result);
            stateLine.textContent="The previous session for "+device.name+" had already expired. A fresh token is ready below — run the one-line command on "+device.name+" within 5 minutes.";
          }
          await loadDevices();
        }catch{stateLine.textContent="Could not extend session for "+device.name+".";}
        finally{extend.disabled=false;}
      };
      const revoke=document.createElement("button");revoke.type="button";revoke.textContent="Revoke";
      revoke.onclick=async()=>{revoke.disabled=true;try{await api("/admin/devices/revoke","POST",{device:device.name});await loadDevices();}catch{stateLine.textContent="Could not revoke device.";revoke.disabled=false;}};
      buttons.append(extend,revoke);
      row.append(buttons);
    }
    item.append(row);list.append(item);
  }
  if(!data.devices.length){const item=document.createElement("li");item.textContent="No managed devices yet.";list.append(item);}
}
document.querySelector("#enroll").onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{const data=await api("/admin/enrollments","POST",{device:document.querySelector("#device").value});showMintedToken(data);stateLine.textContent="Enrollment token created for device "+data.device+". Copy the token or the one-line setup command.";await loadDevices();}catch{stateLine.textContent="Could not create enrollment token. Check the device name and sign-in.";}finally{button.disabled=false;}};
async function copyField(selector,label){const field=document.querySelector(selector);try{await navigator.clipboard.writeText(field.value);stateLine.textContent=label+" copied.";}catch{field.focus();field.select();stateLine.textContent=label+" selected. Press Ctrl/Cmd-C to copy.";}}
document.querySelector("#copy").onclick=()=>copyField("#token","Token");
document.querySelector("#copy-cmd").onclick=()=>copyField("#one-liner","One-line setup command");
function renderIdentity(me){const box=document.querySelector("#identity");box.replaceChildren();const tag=document.createElement("span");tag.className="muted";tag.textContent="GitHub:";box.append(tag);if(me.login){const handle=document.createElement("strong");handle.textContent="@"+me.login;box.append(handle);}if(me.name){const full=document.createElement("span");full.textContent=me.name;box.append(full);}const id=document.createElement("span");id.className="muted";id.textContent="ID "+me.id;box.append(id);if(!me.login){const note=document.createElement("span");note.className="muted";note.textContent="· sign in again to show username";box.append(note);}box.hidden=false;}
function showSignedOut(message){accessToken="";controls.hidden=true;signIn.hidden=false;signIn.disabled=false;const box=document.querySelector("#identity");box.hidden=true;box.replaceChildren();document.querySelector("#token").value="";document.querySelector("#one-liner").value="";document.querySelector("#token-panel").hidden=true;document.querySelector("#devices").replaceChildren();stateLine.textContent=message;}
async function enterAdmin(){const me=await api("/admin/me");signIn.hidden=true;controls.hidden=false;renderIdentity(me);stateLine.textContent=me.login?"Signed in with GitHub as @"+me.login+".":"Authenticated with GitHub ID "+me.id+".";try{await loadDevices();}catch{stateLine.textContent="Signed in as "+(me.login?"@"+me.login:"GitHub ID "+me.id)+", but could not load managed devices yet.";}}
function signOut(revoke,message){const session=readStoredSession();clearStoredSession();showSignedOut(message||"Signed out. Sign in again to manage devices.");if(revoke!==false&&session){fetch("/token",{method:"POST",body:new URLSearchParams({token:session.refresh_token,token_type_hint:"refresh_token",client_id:session.client_id}),cache:"no-store"}).catch(()=>{});}}
document.querySelector("#sign-out").onclick=()=>signOut(true,"Signed out. Sign in again to manage devices.");
async function init(){
  const params=new URLSearchParams(location.search);
  if(params.has("code")||params.has("error")){
    history.replaceState(null,"",location.pathname);
    const pending=JSON.parse(sessionStorage.getItem("lc-admin-oauth")||"null");
    sessionStorage.removeItem("lc-admin-oauth");
    try{
      if(!pending||params.get("state")!==pending.state||params.get("iss")!==location.origin||!params.has("code"))throw new Error();
      const result=await tokenRequest({grant_type:"authorization_code",client_id:pending.client_id,code_verifier:pending.verifier,code:params.get("code"),redirect_uri:callback,resource});
      if(!result.ok||typeof result.data.access_token!=="string"||!result.data.access_token||typeof result.data.refresh_token!=="string"||!result.data.refresh_token)throw new Error();
      adoptToken(result.data,pending.client_id);
      await enterAdmin();
    }catch(error){
      signOut(false,error&&error.status===403?"This GitHub account is not an allowlisted administrator.":"Sign-in did not complete or this account is not an administrator.");
    }
    return;
  }
  const session=readStoredSession();
  if(!session){showSignedOut("Sign in with an allowlisted GitHub account to manage headless devices.");return;}
  showSignedOut("Restoring GitHub sign-in...");
  signIn.hidden=true;
  let lastStatus=0;
  if(session.access_token&&session.expires_at>Date.now()+30000){
    accessToken=session.access_token;
    try{await enterAdmin();return;}catch(error){lastStatus=error&&error.status||0;if(lastStatus===403){clearStoredSession();signOut(false,"This GitHub account is not an allowlisted administrator.");return;}}
  }
  if(await refreshAccessToken()){
    try{await enterAdmin();return;}catch(error){lastStatus=error&&error.status||0;if(lastStatus===401||lastStatus===403)clearStoredSession();}
  }
  if(!readStoredSession()){
    signOut(false,lastStatus===403?"This GitHub account is not an allowlisted administrator.":"Saved GitHub session expired. Sign in again.");
  }else{
    showSignedOut("Could not restore sign-in automatically. Click Sign in to continue.");
  }
}
init();
</script></html>`, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce +
      "'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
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
<body><main><nav aria-label="Local Commander"><a href="/install">Installer</a><a href="/dashboard">Dashboard</a><a href="/admin">Admin</a><a href="${repositoryURL}">GitHub</a></nav>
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
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/") {
      const response = await readmeHome();
      return request.method === "HEAD" ? new Response(null, response) : response;
    }
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/install") {
      return Response.redirect(installerURL, 302);
    }
    if (request.method === "GET" && url.pathname === "/dashboard") return remoteDashboard();
    if (request.method === "GET" && url.pathname === "/admin") return adminDashboard();
    oauth ??= new OAuthProvider({
      ...oauthOptions,
      resourceMetadata: {
        resource: env.RELAY_ORIGIN + "/mcp",
        authorization_servers: [env.RELAY_ORIGIN],
      },
      requiredScopes: ["mcp:read"],
    });
    if (["/authorize", "/github/callback", "/headless/authorize"].includes(url.pathname)) {
      return authorize(request, env);
    }
    if (url.pathname.startsWith("/admin/")) {
      return handleAdminRequest(request, env, {
        verifyToken: (bearer) => getOAuthApi({
          ...oauthOptions,
          resourceMetadata: { resource: env.RELAY_ORIGIN + "/mcp", authorization_servers: [env.RELAY_ORIGIN] },
          requiredScopes: ["mcp:read"],
        }, env).unwrapToken(bearer).catch(() => null),
        relay: (path, data) => relay(env, path, data, "admin:enrollments"),
      });
    }
    return oauth.fetch(request, env, ctx);
  },
  async scheduled(_controller, env) {
  },
};
