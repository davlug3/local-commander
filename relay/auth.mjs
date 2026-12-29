const devicePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const pkceValue = /^[A-Za-z0-9_-]{43}$/;
const headlessTokenPattern = /^[A-Za-z0-9_-]{32,128}$/;
const hostScope = "host:connect";
const hostPrefix = "/mcp/host/";
const dashboardScope = "dashboard:read";
const enrollmentTtlMs = 5 * 60_000;

export {
  devicePattern, hostScope, hostPrefix, pkceValue, headlessTokenPattern,
  dashboardScope, enrollmentTtlMs,
};

export function json(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
}

function canonicalGithubId(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
  return String(numeric);
}

export function allowedGithubIds(env) {
  const raw = typeof env?.GH_ACCOUNT_ID === "string" || typeof env?.GH_ACCOUNT_ID === "number"
    ? String(env.GH_ACCOUNT_ID)
    : "";
  const ids = new Set();
  for (const part of raw.split(",")) {
    const id = canonicalGithubId(part);
    if (id !== null) ids.add(id);
  }
  return ids;
}

export function isAllowedGithubUser(env, id) {
  const canonical = canonicalGithubId(id);
  return canonical !== null && allowedGithubIds(env).has(canonical);
}

export function roleFor(auth, origin) {
  const redirect = new URL(auth.redirectUri);
  if (auth.scope.includes(dashboardScope)) {
    if (auth.scope.length !== 1) throw new Error("Use only the dashboard scope.");
    return "dashboard";
  }
  if (!auth.scope.includes(hostScope)) return "mcp";
  const device = deviceFor(auth);
  const loopback = redirect.protocol === "http:" && redirect.hostname === "127.0.0.1" &&
    Boolean(redirect.port) && redirect.pathname.startsWith("/callback");
  const headless = redirect.origin === origin && redirect.pathname.startsWith("/headless/");
  if (auth.scope.length !== 1 || (!loopback && !headless) ||
      !device || redirect.search || redirect.hash || redirect.username || redirect.password) {
    throw new Error("Host authorization requires the local client callback.");
  }
  return "host";
}

export function deviceFor(auth) {
  const path = new URL(auth.redirectUri).pathname;
  if (path === "/callback") return "default";
  const device = path.startsWith("/callback/") ? path.slice(10) :
    path.startsWith("/headless/") ? path.slice(10) : "";
  return devicePattern.test(device) ? device : null;
}

export function githubEnabled(env) {
  return Boolean(env.GH_CLIENT_ID && env.GH_CLIENT_SECRET);
}

function cleanGithubLogin(value) {
  return typeof value === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(value) ? value : "";
}

function cleanGithubName(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

export async function approve(provider, auth, headers, env, userId, github = {}) {
  if (!isAllowedGithubUser(env, userId)) {
    throw new Error("GitHub account is not allowed.");
  }
  const role = roleFor(auth, env.RELAY_ORIGIN);
  const login = cleanGithubLogin(github.login);
  const name = cleanGithubName(github.name);
  const { redirectTo } = await provider.completeAuthorization({
    request: auth,
    userId: String(userId),
    metadata: {},
    scope: auth.scope,
    props: {
      owner: true,
      admin: role === "dashboard",
      role,
      ...(login ? { githubLogin: login } : {}),
      ...(name ? { githubName: name } : {}),
      ...(role === "host" ? { device: deviceFor(auth) } : {}),
    },
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 303, headers });
}

export async function githubCallback(provider, request, env, setStage, deps = {}) {
  const fetchImpl = deps.fetch ?? fetch;
  const authorizationErrorRedirect = deps.authorizationErrorRedirect ?? ((auth, error) => {
    const url = new URL(auth.redirectUri);
    url.searchParams.set("error", error);
    if (auth.state) url.searchParams.set("state", auth.state);
    return url.href;
  });
  setStage("github-callback-state");
  const { request: auth, data, headers } = await provider.finishUpstream(request);
  const code = new URL(request.url).searchParams.get("code");
  if (!code) {
    headers.set("Location", authorizationErrorRedirect(auth, "access_denied"));
    return new Response(null, { status: 303, headers });
  }
  setStage("github-token-exchange/request-failed");
  const body = new URLSearchParams({
    client_id: env.GH_CLIENT_ID,
    client_secret: env.GH_CLIENT_SECRET,
    redirect_uri: env.RELAY_ORIGIN + "/github/callback",
    code,
    code_verifier: data.verifier,
  }).toString();
  let token;
  try {
    token = await fetchImpl("https://github.com/login/oauth/access_token", {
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
  const user = await fetchImpl("https://api.github.com/user", {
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
  if (!Number.isSafeInteger(profile.id) || !isAllowedGithubUser(env, profile.id)) {
    setStage("github-allowlist-mismatch");
    throw new Error("GitHub account is not allowed.");
  }
  setStage("localcommander-grant");
  return approve(provider, auth, headers, env, String(profile.id), { login: profile.login, name: profile.name });
}

export async function handleHeadlessAuthorize(provider, raw, env, relay) {
  if (typeof raw !== "string" || raw.length > 8192) return json({ error: "invalid_request" }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return json({ error: "invalid_request" }, 400); }
  const token = input?.enrollment_token;
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof token !== "string" || !headlessTokenPattern.test(token) ||
      allowedGithubIds(env).size === 0) {
    return json({ error: "unauthorized" }, 401);
  }

  let auth, device;
  try {
    const params = new URLSearchParams({
      client_id: String(input.client_id ?? ""),
      redirect_uri: String(input.redirect_uri ?? ""),
      resource: String(input.resource ?? ""),
      response_type: String(input.response_type ?? ""),
      scope: String(input.scope ?? ""),
      state: String(input.state ?? ""),
      code_challenge: String(input.code_challenge ?? ""),
      code_challenge_method: String(input.code_challenge_method ?? ""),
    });
    const authRequest = new Request(env.RELAY_ORIGIN + "/authorize?" + params);
    auth = await provider.parseAuthRequest(authRequest);
    device = deviceFor(auth);
    if (roleFor(auth, env.RELAY_ORIGIN) !== "host" ||
        !new URL(auth.redirectUri).pathname.startsWith("/headless/") ||
        auth.codeChallengeMethod !== "S256" || !pkceValue.test(auth.codeChallenge ?? "") ||
        !pkceValue.test(auth.state ?? "") || !device) {
      return json({ error: "invalid_request" }, 400);
    }
  } catch {
    return json({ error: "invalid_request" }, 400);
  }

  const enrollmentId = crypto.randomUUID();
  let redeemed, grant;
  try {
    redeemed = await relay("/enrollment/redeem", {
      tokenHash: await sha256Hex(token), device, enrollmentId,
    });
  } catch {
    return json({ error: "temporarily_unavailable" }, 503);
  }
  if (!redeemed.ok) {
    let failure = null;
    try { failure = await redeemed.json(); } catch {}
    const known = ["unknown_token", "token_already_used", "token_expired", "device_mismatch"];
    const code = known.includes(failure?.error) ? failure.error : "invalid_or_expired_enrollment";
    const body = { error: code };
    if (code === "device_mismatch" && typeof failure?.expectedDevice === "string" && devicePattern.test(failure.expectedDevice)) {
      body.expectedDevice = failure.expectedDevice;
    }
    return json(body, 403);
  }
  try { grant = await redeemed.json(); } catch { return json({ error: "authorization_failed" }, 400); }

  // The one-time token is already consumed here. If grant creation fails below,
  // the client must mint a fresh token in /admin rather than retrying this one.
  if (!isAllowedGithubUser(env, grant?.createdBy)) {
    return json({ error: "forbidden" }, 403);
  }
  let redirectTo;
  try {
    ({ redirectTo } = await provider.completeAuthorization({
      request: auth,
      userId: String(grant.createdBy),
      metadata: {},
      scope: auth.scope,
      props: { owner: true, admin: false, role: "host", device, enrollmentId },
    }));
  } catch {
    return json({ error: "authorization_failed" }, 400);
  }
  const completed = new URL(redirectTo);
  if (completed.origin !== env.RELAY_ORIGIN || completed.pathname !== new URL(auth.redirectUri).pathname ||
      completed.searchParams.get("state") !== auth.state || !completed.searchParams.get("code")) {
    return json({ error: "authorization_failed" }, 400);
  }
  return json({ code: completed.searchParams.get("code"), state: auth.state });
}

export async function handleAdminRequest(request, env, deps) {
  const { verifyToken, relay } = deps;
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/admin/")) return json({ error: "not_found" }, 404);

  const authHeader = request.headers.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer) return json({ error: "unauthorized" }, 401);

  const tokenInfo = await verifyToken(bearer);
  const adminProps = tokenInfo?.grant?.props;
  const audience = tokenInfo?.audience;
  const validAudience = audience === env.RELAY_ORIGIN + "/mcp" ||
    (Array.isArray(audience) && audience.includes(env.RELAY_ORIGIN + "/mcp"));
  if (!tokenInfo || !validAudience || !Array.isArray(tokenInfo.scope) ||
      tokenInfo.scope.length !== 1 || tokenInfo.scope[0] !== dashboardScope ||
      adminProps?.owner !== true || adminProps?.admin !== true || adminProps?.role !== "dashboard" ||
      !isAllowedGithubUser(env, tokenInfo.userId)) {
    return json({ error: "forbidden" }, 403);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin !== null && origin !== env.RELAY_ORIGIN) return json({ error: "forbidden" }, 403);
  }

  if (request.method === "GET" && url.pathname === "/admin/me") {
    const login = cleanGithubLogin(adminProps.githubLogin);
    const name = cleanGithubName(adminProps.githubName);
    return json({ id: String(tokenInfo.userId), login: login || null, name: name || null });
  }

  if (request.method === "POST" && url.pathname === "/admin/enrollments") {
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: "invalid_request" }, 400);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "invalid_request" }, 400); }
    const device = String(body?.device ?? "");
    if (!devicePattern.test(device)) return json({ error: "invalid_device" }, 400);
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const enrollmentToken = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const expiresAt = Date.now() + enrollmentTtlMs;
    const created = await relay("/enrollment/create", {
      tokenHash: await sha256Hex(enrollmentToken), device,
      createdBy: String(tokenInfo.userId), expiresAt,
    });
    if (!created.ok) return json({ error: "could_not_create_enrollment" }, 503);
    return json({ token: enrollmentToken, device, expiresAt });
  }
  if (request.method === "GET" && url.pathname === "/admin/devices") {
    const result = await relay("/devices/list-managed", {});
    return new Response(await result.text(), { status: result.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  if (request.method === "POST" && url.pathname === "/admin/devices/revoke") {
    const raw = await request.text();
    if (raw.length > 2048) return json({ error: "invalid_request" }, 400);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "invalid_request" }, 400); }
    const device = String(body?.device ?? "");
    if (!devicePattern.test(device)) return json({ error: "invalid_device" }, 400);
    const result = await relay("/devices/revoke", { device });
    return new Response(await result.text(), { status: result.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  return json({ error: "not_found" }, 404);
}
