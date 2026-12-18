export const marketingStyle = `
.lc-home { --lc-catalog-inset: clamp(1rem, 4vw, 4rem); color: var(--lc-black);
  background: var(--lc-white); font: 400 1rem/1.5 var(--lc-font); text-align: left; }
.lc-home :where(h1,h2,h3,p,ol,dl,dd,figure,pre) { margin: 0; }
.lc-home :where(h1,h2,h3) { font-weight: 400; text-transform: uppercase; text-align: left; }
.lc-home h1 { margin-block: .7rem 1rem; font-size: clamp(2.5rem, 5vw, 3rem);
  line-height: .97; letter-spacing: -.48px; }
.lc-home h2 { margin-block: .6rem .8rem; font-size: clamp(1.75rem, 3vw, 2rem); line-height: .97; letter-spacing: -.005em; }
.lc-home h3 { margin-block: .6rem .5rem; font-size: clamp(1.15rem, 2vw, 1.5rem); line-height: 1.12; }
.lc-home p { color: var(--lc-iron); max-width: 47ch; }
.lc-home .lc-kicker, .lc-home .lc-prompt-label, .lc-home .lc-cell dt {
  font-size: .6875rem; line-height: 1.15; text-transform: uppercase;
  letter-spacing: .045em; font-weight: 400; font-variant-numeric: tabular-nums; }
.lc-home .lc-kicker { color: var(--lc-ash); }
.lc-home .lc-hero { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  border-block: 1px solid var(--lc-rule); }
.lc-home .lc-hero-copy, .lc-home .lc-hero-spec { display: grid; align-content: center;
  min-width: 0; min-height: clamp(24rem, 37vw, 33rem); padding: var(--lc-catalog-inset); }
.lc-home .lc-hero-spec { border-inline-start: 1px solid var(--lc-rule); background: var(--lc-mist); }
.lc-home .lc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: 1.5rem; }
.lc-home a.lc-button { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px;
  padding: .65rem 1.375rem; border: 1px solid var(--lc-black); border-radius: var(--lc-pill);
  color: var(--lc-black); background: var(--lc-white); text-decoration: none;
  text-transform: uppercase; font: 400 .6875rem/1.15 var(--lc-font); letter-spacing: .045em; }
.lc-home a.lc-button-primary { color: var(--lc-white); background: var(--lc-black); }
.lc-home a.lc-button:hover { color: var(--lc-white); background: var(--lc-black); }
.lc-home a.lc-button-primary:hover { color: var(--lc-black); background: var(--lc-white); }
.lc-home a.lc-button:focus-visible { outline: 2px solid var(--lc-black); outline-offset: 3px; }
.lc-home .lc-equipment { border: 1px solid var(--lc-black); background: var(--lc-white); }
.lc-home .lc-equipment figcaption { display: flex; flex-wrap: wrap; gap: .5rem 1rem; justify-content: space-between;
  padding: .75rem 1rem; color: var(--lc-white); background: var(--lc-black); }
.lc-home .lc-equipment pre { min-height: 0; border: 0; padding: 1.25rem 1rem;
  color: var(--lc-black); background: var(--lc-white); white-space: pre-wrap; overflow-wrap: anywhere;
  text-transform: none; font: 400 clamp(.75rem, 1.3vw, .875rem)/1.5 ui-monospace, monospace; }
.lc-home .lc-manifest { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--lc-rule); }
.lc-home .lc-manifest > div { min-width: 0; padding: .75rem; }
.lc-home .lc-manifest > div + div { border-inline-start: 1px solid var(--lc-rule); }
.lc-home .lc-manifest dt { color: var(--lc-ash); }
.lc-home .lc-manifest dd { margin-top: .3rem; font-size: .8125rem; overflow-wrap: anywhere; }
.lc-home .lc-band { padding: clamp(2.5rem, 6vw, 5rem) var(--lc-catalog-inset) 1.5rem; }
.lc-home .lc-grid, .lc-home .lc-setup-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 0; border-block: 1px solid var(--lc-rule); }
.lc-home .lc-grid > *, .lc-home .lc-setup-list > li { min-width: 0; padding: clamp(1rem, 2vw, 1.5rem) var(--lc-catalog-inset); border: 0; }
.lc-home .lc-grid > * + *, .lc-home .lc-setup-list > li + li { border-inline-start: 1px solid var(--lc-rule); }
.lc-home .lc-setup-list { list-style-type: none; }
.lc-home .lc-spec-close { padding: 0 var(--lc-catalog-inset) clamp(2.5rem, 6vw, 5rem); }
@media (max-width: 46rem) {
  .lc-home .lc-hero, .lc-home .lc-grid, .lc-home .lc-setup-list { grid-template-columns: 1fr; }
  .lc-home .lc-hero-copy, .lc-home .lc-hero-spec { min-height: auto; padding-block: 2rem; }
  .lc-home .lc-hero-spec, .lc-home .lc-grid > * + *, .lc-home .lc-setup-list > li + li {
    border-inline-start: 0; border-top: 1px solid var(--lc-rule); }
}
`;

export function marketingPage({ signupsOpen = false } = {}) {
  const accountHref = signupsOpen ? "/sign-up" : "/sign-in";
  const accountLabel = signupsOpen ? "Create an account" : "Sign in";
  const firstStepTitle = signupsOpen ? "Create your account" : "Sign in to your account";
  return `<div class="lc-home">
    <section class="lc-hero" aria-labelledby="lc-hero-title">
      <div class="lc-hero-copy">
        <p class="lc-kicker">LC / Workspace connection</p>
        <h1 id="lc-hero-title">Your tools. Your machine. Your call.</h1>
        <p>Connect an MCP client to your Linux, WSL, or Termux workspace. Check Git status and monitor jobs without moving the project off your machine.</p>
        <div class="lc-actions">
          <a class="lc-button lc-button-primary" href="${accountHref}">${accountLabel}</a>
          <a class="lc-button" href="/docs">Read the setup guide</a>
        </div>
      </div>
      <div class="lc-hero-spec">
        <figure class="lc-equipment">
          <figcaption class="lc-prompt-label"><span>Connected workspace</span><span>01 / Example</span></figcaption>
          <pre><code>$ git status --short
 M src/config.ts
?? tests/config.test.ts</code></pre>
          <dl class="lc-manifest">
            <div class="lc-cell"><dt>Device</dt><dd>Workstation</dd></div>
            <div class="lc-cell"><dt>Client</dt><dd>MCP</dd></div>
            <div class="lc-cell"><dt>Shell</dt><dd>Local approval</dd></div>
          </dl>
        </figure>
      </div>
    </section>
    <section aria-labelledby="lc-controls-title">
      <div class="lc-band">
        <p class="lc-kicker">System / 01</p>
        <h2 id="lc-controls-title">You choose what connects</h2>
      </div>
      <div class="lc-grid">
        <article><p class="lc-kicker">01 / Accounts</p><h3>Separate workspaces</h3><p>Your account keeps connections and device activity separate from other accounts. The same device name on two accounts does not link them.</p></article>
        <article><p class="lc-kicker">02 / Headless</p><h3>No browser on the host</h3><p>Headless mode starts off. Turn it on in account settings and set a separate, reusable password that you can change or revoke.</p></article>
        <article><p class="lc-kicker">03 / Shell</p><h3>Local approval controls</h3><p>Signing in does not grant shell access. Enable shell access on the host separately and choose whether to approve commands one at a time or for the session.</p></article>
      </div>
    </section>
    <section aria-labelledby="lc-start-title">
      <div class="lc-band">
        <p class="lc-kicker">System / 02</p>
        <h2 id="lc-start-title">From account to workspace</h2>
      </div>
      <ol class="lc-setup-list" role="list">
        <li><p class="lc-kicker">Step 01</p><h3>${firstStepTitle}</h3><p>Keep the default security settings, or enable headless mode if your host has no browser.</p></li>
        <li><p class="lc-kicker">Step 02</p><h3>Connect your device</h3><p>Run the host client from the project directory on Linux, WSL, or Termux.</p></li>
        <li><p class="lc-kicker">Step 03</p><h3>Connect your MCP client</h3><p>Select your device and check its Git status to verify the connection.</p></li>
      </ol>
      <div class="lc-spec-close"><div class="lc-actions"><a class="lc-button" href="/docs">View installation steps</a></div></div>
    </section>
  </div>`;
}
