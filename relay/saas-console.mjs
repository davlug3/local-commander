const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const flag = (value) => value === 1 || value === true || value === '1';
const date = (value) => {
  if (!value) return 'Never';
  const numeric = /^\d+$/.test(String(value)) ? Number(value) : null;
  const instant = new Date(numeric === null ? value : numeric < 1e11 ? numeric * 1000 : numeric);
  return Number.isNaN(instant.valueOf()) ? escape(value) : '<time datetime="' +
    instant.toISOString() + '">' + instant.toISOString().slice(0, 16).replace('T', ' ') + ' UTC</time>';
};
const currentPassword = (id) => `<label for="${id}">Current account password</label>
<input id="${id}" type="password" name="current_password" autocomplete="current-password" required maxlength="256">`;

export const consoleStyle = `
.lc-console {
  color:var(--lc-black); font-family:var(--lc-font); font-weight:400;
  max-width:90rem; margin-inline:auto; min-width:0;
}
.lc-console *, .lc-console *::before, .lc-console *::after { box-sizing:border-box; }
.lc-console > header { padding:clamp(1.5rem,5vw,4rem) 0 clamp(1.25rem,3vw,2rem); }
.lc-console h1, .lc-console h2 { font-weight:400; text-transform:uppercase; text-wrap:balance; }
.lc-console h1 { margin:.5rem 0 1rem; font-size:clamp(1.9rem,5vw,3rem); line-height:1; letter-spacing:-.01em; }
.lc-console h2 { margin:0 0 .75rem; font-size:clamp(1.25rem,3vw,1.5rem); line-height:1.16; }
.lc-console p { color:var(--lc-iron); overflow-wrap:anywhere; }
.lc-console .lc-kicker, .lc-console label, .lc-console .lc-note, .lc-console summary, .lc-console time {
  font-size:.6875rem; line-height:1.4; font-weight:400; text-transform:uppercase; letter-spacing:.055em;
}
.lc-console .lc-kicker { margin:0; color:var(--lc-ash); }
.lc-console .lc-grid {
  display:grid; grid-template-columns:repeat(2,minmax(0,1fr));
  border-block-end:1px solid var(--lc-rule); border-inline-start:1px solid var(--lc-rule);
}
.lc-console .lc-panel {
  min-width:0; background:var(--lc-white); border:1px solid var(--lc-rule);
  padding:clamp(1rem,3vw,2rem);
}
.lc-console .lc-grid > .lc-panel { border-inline-start:0; border-block-end:0; }
.lc-console .lc-grid > .lc-panel:last-child:nth-child(odd) { grid-column:1 / -1; }
.lc-console .lc-single { max-width:34rem; margin:clamp(1.25rem,6vw,5rem) auto; }
.lc-console .lc-stack > .lc-panel + .lc-panel { border-block-start:0; }
.lc-console form { display:grid; gap:.65rem; }
.lc-console label:not(:first-child) { margin-block-start:.2rem; }
.lc-console button { justify-self:start; max-width:100%; }
.lc-console .lc-line { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.5rem 1rem; }
.lc-console .lc-line > div { min-width:0; }
.lc-console .lc-log { margin:0; padding:0; list-style:none; }
.lc-console .lc-log li { padding:.85rem 0; border-block-end:1px solid var(--lc-rule); overflow-wrap:anywhere; }
.lc-console .lc-log li:last-child { border-block-end:0; padding-block-end:0; }
.lc-console .lc-tag {
  display:inline-block; flex-shrink:0; padding:.25rem .6rem; border:1px solid var(--lc-black);
  border-radius:var(--lc-pill); background:var(--lc-black); color:var(--lc-white);
  font-size:.6875rem; font-weight:400; line-height:1.2; letter-spacing:.055em; text-transform:uppercase;
}
.lc-console .lc-tag.is-off { background:var(--lc-white); color:var(--lc-black); }
.lc-console .lc-note, .lc-console time { color:var(--lc-ash); font-variant-numeric:tabular-nums; }
.lc-console .lc-alert {
  padding:.75rem 1rem; border:1px solid var(--lc-black); border-inline-start-width:3px;
  background:var(--lc-mist); color:var(--lc-black);
}
.lc-console details { margin-block-start:.65rem; border-block-start:1px solid var(--lc-rule); }
.lc-console summary { width:fit-content; max-width:100%; min-height:44px; padding:.9rem 0; cursor:pointer; color:var(--lc-black); }
.lc-console summary:hover { text-decoration:underline; text-underline-offset:.2em; }
.lc-console details > form { margin:.25rem 0 1rem; }
.lc-console .lc-row-title { font-weight:400; overflow-wrap:anywhere; }
.lc-console :is(a, button, input, summary):focus-visible { outline:2px solid var(--lc-black); outline-offset:3px; }
.lc-console pre { min-height:0; padding:1rem; border:1px solid var(--lc-rule); background:var(--lc-mist); white-space:pre-wrap; overflow-wrap:anywhere; }
@media (max-width:42rem) {
  .lc-console .lc-grid { grid-template-columns:minmax(0,1fr); }
  .lc-console > header.lc-line { align-items:flex-start; }
}
`;

function auditList(audit) {
  return audit.length ? `<ul class="lc-log">${audit.map((row) => `<li class="lc-line">
<span>${escape(row.action)}</span>${date(row.created_at)}</li>`).join('')}</ul>` :
    '<p>No security events have been recorded yet.</p>';
}

export function authPage(signup, notice = '', signupsOpen = true) {
  const title = signup ? 'Create your account' : 'Sign in';
  const destination = signup ? '/sign-up' : '/sign-in';
  return `<section class="lc-console"><div class="lc-panel lc-single">
<p class="lc-kicker">Local Commander account</p><h1>${title}</h1>
<p>${signup ? 'Use an email address as your username. This release does not send verification or password-recovery email. Save your password in a password manager.' : 'Use your account password, not the separate headless password.'}</p>
${notice ? `<p role="alert" class="lc-alert">${escape(notice)}</p>` : ''}
<form method="post" action="${destination}">
<label for="lc-email">Email address</label>
<input id="lc-email" type="email" name="email" autocomplete="username" required maxlength="254">
<label for="lc-password">Account password</label>
<input id="lc-password" type="password" name="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required maxlength="256">
<button class="primary" type="submit">${title}</button>
</form>
${signup ? '<p>Already have an account? <a href="/sign-in">Sign in</a>.</p>' :
  signupsOpen ? '<p>New to Local Commander? <a href="/sign-up">Create an account</a>.</p>' : ''}
</div></section>`;
}

export function accountPage(account, devices, audit = []) {
  const active = flag(account.headless_enabled);
  const deviceRows = devices.length ? `<ul class="lc-log">${devices.map((device, index) => {
    const revoked = flag(device.revoked);
    return `<li><div class="lc-line"><strong class="lc-row-title">${escape(device.name)}</strong>
<span class="lc-tag${revoked || !device.last_seen || Date.now() - device.last_seen >= 90_000 ? ' is-off' : ''}">${revoked ? 'Revoked' : device.last_seen && Date.now() - device.last_seen < 90_000 ? 'Online' : 'Offline'}</span></div>
<div class="lc-note">Last seen: ${date(device.last_seen)}</div>
${revoked ? '' : `<details><summary>Revoke this device</summary>
<form method="post" action="/dashboard/devices/revoke">
<input type="hidden" name="device" value="${escape(device.name)}">
${currentPassword('lc-device-' + index)}
<button type="submit">Revoke device</button></form></details>`}</li>`;
  }).join('')}</ul>` : '<p>No devices have checked in. See the <a href="/docs">connection guide</a> to get started.</p>';
  return `<section class="lc-console"><header class="lc-line"><div>
<p class="lc-kicker">Account console</p><h1>Your dashboard</h1><p>${escape(account.email)}</p></div>
<div class="lc-line">${account.role === 'platform_admin' ? '<a href="/admin">Platform admin</a>' : ''}
<form method="post" action="/sign-out"><button type="submit">Sign out</button></form></div></header>
<div class="lc-grid">
<section class="lc-panel" aria-labelledby="lc-headless-title">
<div class="lc-line"><h2 id="lc-headless-title">Headless mode</h2><span class="lc-tag${active ? '' : ' is-off'}">${active ? 'Enabled' : 'Disabled'}</span></div>
<p>Connect from a terminal without opening a browser. The headless password is separate from your account password and does not approve shell commands.</p>
<form method="post" action="/dashboard/headless">
<input type="hidden" name="mode" value="enable">
${currentPassword('lc-headless-account')}
<label for="lc-headless-password">${active ? 'New headless password' : 'Headless password'}</label>
<input id="lc-headless-password" name="password" type="password" autocomplete="new-password" required maxlength="256">
<button class="primary" type="submit">${active ? 'Change headless password' : 'Enable headless mode'}</button>
</form>
${active ? `<details><summary>Disable headless mode</summary>
<form method="post" action="/dashboard/headless">
<input type="hidden" name="mode" value="disable">
${currentPassword('lc-headless-disable')}
<button type="submit">Disable headless mode</button></form></details>` : ''}
</section>
<section class="lc-panel"><h2>Devices</h2>${deviceRows}</section>
<section class="lc-panel"><h2>Security activity</h2>${auditList(audit)}</section>
</div></section>`;
}

export function adminPage(accounts, audit = []) {
  const rows = accounts.map((account, index) => {
    const suspended = flag(account.suspended);
    return `<li><div class="lc-line"><strong class="lc-row-title">${escape(account.email)}</strong>
<span class="lc-tag${suspended ? ' is-off' : ''}">${suspended ? 'Suspended' : 'Active'}</span></div>
<div class="lc-note">${escape(account.role)} · ${escape(account.device_count ?? 0)} devices</div>
${account.role === 'member' ? `<details><summary>${suspended ? 'Restore this account' : 'Suspend this account'}</summary>
<form method="post" action="/admin/account">
<input type="hidden" name="account_id" value="${escape(account.id)}">
<input type="hidden" name="action" value="${suspended ? 'restore' : 'suspend'}">
${currentPassword('lc-admin-' + index)}
<button type="submit">${suspended ? 'Restore account' : 'Suspend account'}</button></form></details>` : ''}</li>`;
  }).join('');
  return `<section class="lc-console"><header>
<p class="lc-kicker">Platform administration</p><h1>Accounts and security</h1>
<p>Manage account access and review platform security activity. This console does not grant access to customer devices.</p>
<p><a href="/dashboard">Back to your dashboard</a></p></header>
<div class="lc-grid"><section class="lc-panel"><h2>Accounts</h2>
${rows ? `<ul class="lc-log">${rows}</ul>` : '<p>No accounts found.</p>'}</section>
<section class="lc-panel"><h2>Security activity</h2>${auditList(audit)}</section></div></section>`;
}

export function docsPage() {
  return `<section class="lc-console lc-stack"><header>
<p class="lc-kicker">Connection guide</p><h1>Connect a device</h1>
<p>Start Local Commander on the device and in the folder you want to use. Install Python 3 first.</p></header>
<section class="lc-panel"><h2>Browser sign-in</h2>
<p>Start from the project directory and follow the local browser prompt.</p>
<pre><code>python3 connect.py https://YOUR-RELAY</code></pre>
<p>Once it connects, open your <a href="/dashboard">dashboard</a> to see the device. To connect an MCP client, use the relay’s <code>/mcp</code> endpoint and approve its access from the account that owns the device.</p>
</section>
<section class="lc-panel"><h2>Headless sign-in</h2>
<p>Sign in to your account, enable Headless Mode in the dashboard, and set a separate password.</p>
<pre><code>python3 connect.py https://YOUR-RELAY --headless --account you@example.com</code></pre>
<p>Enter the headless password at the terminal prompt. Do not put it in shell arguments. Change it or disable Headless Mode from your dashboard when access is no longer needed.</p>
</section>
<section class="lc-panel"><h2>Local shell approval</h2>
<p>Signing in pairs the device. Shell access is off by default; <code>--allow-shell</code> enables requests that still require local approval. Enable session-wide approval only for an MCP client and workspace you trust.</p></section>
</section>`;
}
