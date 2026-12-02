# Persistent release verification

ECO already uses persistent, host-only sign-in cookies with refresh and live
revocation checks. A different raw deployment URL is a different cookie host,
so asking the owner to sign in to every release creates unnecessary repetition.

Interactive release checks use the fixed `ecoVerificationOrigin` exported from
`config/ecoConnections.ts`, in the same isolated browser profile. This is a
production-configured release-check address, not the isolated development
backend or permission to create fictional production business records.

For that release only, pass `ECO_VERIFICATION_ORIGIN` with its exact pinned
value when staging the production deployment with `--prod --skip-domain`.
The server accepts it only with the exact ECO Vercel team/project, production
environment, canonical production origin and a valid raw deployment hostname.
Any mismatch fails configuration closed. No provider secret is changed.

The opt-in replaces the one supplemental `deploymentOrigin`; it does not add
an unrestricted third origin. The canonical live origin remains accepted.
Without the opt-in, existing raw-deployment behavior is unchanged. With it,
use the fixed address for sign-in, CSRF-protected writes and private documents;
the raw hostname is intentionally not an authenticated application origin.

Before using `vercel alias set <exact-staged-deployment> <fixed-host>`:

1. Verify the linked Vercel team/project and exact staged source/tree.
2. Confirm this alias is unused or already owned by this ECO project.
3. Move only the verification alias, never the canonical or production aliases.
4. Verify its assignment, TLS and deployment protection before user sign-in.
5. Verify the staged authenticated flow and all quality gates, then promote
   that exact production-configured deployment without rebuilding.

Keep Vercel deployment protection enabled. If the browser needs temporary
platform access, use the supported narrowly scoped access mechanism, retain
the credential only in memory, and revoke only that temporary access after
verification. This never replaces ECO sign-in or grants an application role.

The first visit to this fixed address requires a normal ECO sign-in. Future
release checks reuse its cookies in the same persistent browser profile.
Do not export sessions, widen the cookie Domain, retain passwords in scripts,
or weaken HttpOnly, Secure, SameSite, logout or administrator revocation.
Browser storage removal, explicit logout or revocation can still require
another sign-in. Do not promise that sign-in can never be requested again.
