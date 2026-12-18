# Local Commander SaaS preview

The account-based Worker has a marketing homepage, a connection guide, email/password registration and sign-in, a device dashboard, and a platform admin console. It uses the existing MCP relay and Python host client. The SaaS deployment is a separate Worker; the single-owner Worker keeps its existing settings and behavior.

## Account and device boundaries

- Every account gets a unique tenant ID. Each registered device gets an opaque ID inside that tenant. Names such as `laptop` are not global identifiers.
- An MCP client must obtain consent from an active account. Its grant can only discover and request work on that account's devices. Host credentials cannot act as MCP client credentials.
- Headless mode starts disabled. Enable it in the dashboard and set a different password than your account password. The password is hashed with salted scrypt. It exchanges for a 20-minute token bound to the account and device; it is not an API key.
- Changing the headless password or disabling headless mode invalidates all of that account's headless tokens. Revoking a device invalidates both host login paths for that device name. Already authorized, running operations cannot be recalled by these actions. Use a new device name to enroll again.
- **Headless only changes how the host signs in.** Shell access remains off unless explicitly enabled on the host, and local approval rules still apply. Start the preview without `--allow-shell` or `--approve-all-session`.
- A platform administrator can list accounts, suspend or restore members, and review account security events. That role does not grant access to customer devices or command output. Suspension invalidates web and host sessions and old OAuth grants. Restoring an account requires fresh sign-ins.
- The dashboard records password changes, device revocations, and account suspensions/restorations. It does not persist command contents or output.

## Sign in from a terminal

Use the client from the same source revision as the SaaS relay:

```sh
python3 connect.py https://YOUR-RELAY --headless --account you@example.com --device my-laptop
```

The client prompts for the password without echoing it. For unattended POSIX startup, set `LC_HEADLESS_PASSWORD_FILE` to a regular file owned by the current user, readable only by that user. The file contains one password; keep it outside the checkout. It refuses symlinks or group/public access and never accepts the password as a command-line argument. The old six-digit flow is retained only for the standalone relay and is unavailable on the SaaS Worker.

## Verify locally

Requires Node 24+ and Python 3. From the repository root:

```sh
python3 -m unittest discover -s tests
cd relay
npm ci
npm test
npm run test:integration
```

The integration test boots the bundled Worker in local workerd with disposable D1, KV, and Durable Object bindings. It uses synthetic accounts only and never contacts or deploys to Cloudflare production. It checks OAuth, the dashboard, headless credential rotation, cross-account device routing, and admin isolation.

## Stage before launch

1. Copy `wrangler.saas.example.toml` to `wrangler.saas.toml`. In Cloudflare, use a new Worker, a new KV namespace, and a new D1 database. Fill in their IDs and the exact HTTPS origin. Do not reuse production IDs or grant access to existing customer devices.
2. Apply the D1 migration to the explicit staging database. Use the config for every command: `npx wrangler d1 migrations apply SAAS_DB --remote -c wrangler.saas.toml`.
3. Keep signup closed unless you are provisioning accounts in a restricted test environment. In protected staging, open signup long enough for test identities to register, then set it back to closed. Password login accepts an email as username but does not yet verify that address or offer recovery.
4. From the D1 administration console, promote an existing, independently verified staging account to `platform_admin` by its immutable account ID. There is no public admin registration, automatic email-based promotion, or default password. Confirm the SQL target and verify only one intended row changed.
5. Run `npx wrangler deploy -c wrangler.saas.toml` only when ready to deploy staging. Verify production-runtime scrypt behavior, HTTPS cookies, OAuth registration/consent, rotation, suspension, and isolation with two accounts using the same device name. Existing installations are not migrated automatically.
6. Before public signup: add verified email, secure account recovery and admin MFA; add edge rate limits and account quotas; verify alerting and tested backup/restore; decide pricing and billing; complete a separate security review. This preview does not contain paid plans, email delivery, GitHub sign-in for SaaS accounts, or a migration for old tokens.

If staging fails, leave the standalone relay as-is, close staging signup, and roll back staging only. Do not copy old authorization grants into the SaaS namespaces.

References: [Cloudflare Node.js crypto](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/), [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/), [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
