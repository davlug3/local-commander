export const marketingStyle = `
.lc-home { --lc-ink: #ecf3ee; --lc-muted: #adbbb2; --lc-line: #354940; --lc-panel: #1b2923; --lc-accent: #b9f58e;
  box-sizing: border-box; color: var(--lc-ink); background: #101b16; padding: clamp(1.25rem,4vw,3rem);
  border-radius: 1rem; font: 1rem/1.6 system-ui,sans-serif; }
.lc-home *, .lc-home *::before, .lc-home *::after { box-sizing: inherit; }
.lc-home p { color: var(--lc-muted); margin: 0; }
.lc-home a { color: var(--lc-ink); text-underline-offset: .2em; }
.lc-home a:focus-visible { outline: 2px solid var(--lc-accent); outline-offset: 4px; }
.lc-home nav, .lc-home footer { display:flex; justify-content:space-between; align-items:center; gap:.75rem 1.5rem; flex-wrap:wrap; }
.lc-home nav { padding-bottom: 1.25rem; border-bottom: 1px solid var(--lc-line); }
.lc-home nav a, .lc-home footer a { display:inline-flex; align-items:center; min-height:44px; }
.lc-home .lc-brand { font-weight:800; letter-spacing:-.02em; }
.lc-home .lc-links { display:flex; align-items:center; flex-wrap:wrap; gap:.5rem 1.25rem; }
.lc-home .lc-hero { display:grid; grid-template-columns: 1.2fr minmax(0,1fr); align-items:center; gap:clamp(2rem,5vw,4rem); padding:clamp(2.5rem,7vw,6rem) 0; }
.lc-home .lc-kicker { color:var(--lc-accent); font: 700 .78rem/1.5 ui-monospace,monospace; text-transform:uppercase; letter-spacing:.11em; }
.lc-home h1 { margin:.6rem 0 1rem; color:var(--lc-ink); font-size:clamp(2.5rem,6.4vw,5rem); letter-spacing:-.065em; line-height:.98; text-wrap:balance; }
.lc-home h2 { color:var(--lc-ink); margin:0 0 1rem; font-size:clamp(1.75rem,4vw,2.65rem); letter-spacing:-.045em; line-height:1.12; }
.lc-home h3 { color:var(--lc-ink); margin:.4rem 0 .4rem; font-size:1.1rem; }
.lc-home .lc-actions { margin-top:1.5rem; display:flex; flex-wrap:wrap; gap:.6rem .9rem; align-items:center; }
.lc-home .lc-button { min-height:44px; display:inline-flex; align-items:center; padding:.5rem 1rem; border-radius:.4rem;
  background:var(--lc-accent); color:#152617; font-weight:750; text-decoration:none; }
.lc-home .lc-button:hover { background:#d9f9c4; }
.lc-home .lc-text-button { min-height:44px; display:inline-flex; align-items:center; }
.lc-home .lc-console, .lc-home .lc-card { border:1px solid var(--lc-line); border-radius:.75rem; background:var(--lc-panel); }
.lc-home .lc-console { overflow:hidden; margin:0; }
.lc-home .lc-console figcaption { padding:.6rem 1rem; border-bottom:1px solid var(--lc-line); font-size:.82rem; }
.lc-home .lc-console pre { margin:0; min-height:0; border:0; color:var(--lc-ink); background:none; padding:1rem;
  white-space:pre-wrap; overflow-wrap:anywhere; font: .86rem/1.8 ui-monospace,monospace; }
.lc-home .lc-prompt { color:var(--lc-accent); }
.lc-home .lc-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:.8rem; }
.lc-home .lc-card { padding:1.15rem; }
.lc-home .lc-card p { font-size:.95rem; }
.lc-home .lc-steps { padding:clamp(2.3rem,6vw,4rem) 0; }
.lc-home .lc-steps ol { margin:0; padding-left:1.45rem; }
.lc-home .lc-steps li { margin:.45rem 0; padding:0; border:0; color:var(--lc-muted); }
.lc-home .lc-steps li::marker { color:var(--lc-accent); font-weight:700; }
.lc-home .lc-steps strong { color:var(--lc-ink); }
.lc-home footer { border-top:1px solid var(--lc-line); padding-top:1rem; }
@media (max-width:48rem) { .lc-home .lc-hero { grid-template-columns:1fr; } }
@media (max-width:42rem) { .lc-home .lc-grid { grid-template-columns:1fr; } }
`;

export function marketingPage() {
  return `<div class="lc-home">
    <nav aria-label="Product navigation">
      <a class="lc-brand" href="/">Local Commander</a>
      <div class="lc-links"><a href="/docs">Docs</a><a href="/sign-in">Sign in</a></div>
    </nav>
    <section class="lc-hero" aria-labelledby="lc-hero-title">
      <div>
        <p class="lc-kicker">Your workspace stays yours</p>
        <h1 id="lc-hero-title">Your tools. Your machine. Your call.</h1>
        <p>Connect an MCP client to your Linux, WSL, or Termux workspace. Check Git status and monitor jobs without moving the project off your machine.</p>
        <div class="lc-actions">
          <a class="lc-button" href="/sign-up">Create an account</a>
          <a class="lc-text-button" href="/docs">Read the setup guide</a>
        </div>
      </div>
      <figure class="lc-console">
        <figcaption>Example · connected workspace</figcaption>
        <pre><span class="lc-prompt">$</span> git status --short
 M src/config.ts
?? tests/config.test.ts

<span class="lc-prompt">✓</span> Status returned from your device.</pre>
      </figure>
    </section>
    <section aria-labelledby="lc-controls-title">
      <h2 id="lc-controls-title">You choose what connects</h2>
      <div class="lc-grid">
        <article class="lc-card"><p class="lc-kicker">01 · Accounts</p><h3>Separate workspaces</h3><p>Your account keeps connections and device activity separate from other accounts. The same device name on two accounts does not link them.</p></article>
        <article class="lc-card"><p class="lc-kicker">02 · Headless</p><h3>No browser on the host</h3><p>Headless mode starts off. Turn it on in account settings and set a separate, reusable headless password that you can change or revoke.</p></article>
        <article class="lc-card"><p class="lc-kicker">03 · Shell</p><h3>Local approval controls</h3><p>Signing in does not grant shell access. Enable shell access on the host separately and choose whether to approve commands one at a time or for the session.</p></article>
      </div>
    </section>
    <section class="lc-steps" aria-labelledby="lc-start-title">
      <h2 id="lc-start-title">From account to workspace</h2>
      <ol>
        <li><strong>Create your account.</strong> Start with the default security settings, or enable headless mode if your host has no browser.</li>
        <li><strong>Connect your device.</strong> Run the host client from the project directory on Linux, WSL, or Termux.</li>
        <li><strong>Connect your MCP client.</strong> Select your device and check its Git status to verify the connection.</li>
      </ol>
      <div class="lc-actions"><a class="lc-button" href="/sign-up">Get started</a></div>
    </section>
    <footer><span class="lc-brand">Local Commander</span><div class="lc-links"><a href="/docs">Documentation</a><a href="/sign-in">Sign in</a></div></footer>
  </div>`;
}
