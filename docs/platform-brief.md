# Private platform discussion document

`/api/admin/platform-brief` serves the read-only discussion document and its
illustrations. Every private file requires a current active, activated
administrator session outside VIEW AS. The existing ECO login is unchanged.
The homepage adds a real-administrator-only DEVELOPMENT BRIEF launcher. The
document and its private assets are loaded only when that workspace is opened;
they are not included in the normal trading application bundle.

The launcher reuses ECO's workspace window, expand/close controls and theme.
Only the exact `?embed=1` document query can return SAMEORIGIN and
`frame-ancestors 'self'`, after live authorization and immutable-file validation.
Standalone documents, assets, sign-in handoffs and every failure remain
DENY/`frame-ancestors 'none'`. No cross-origin framing is permitted. Verify the
actual staged headers as well as an in-browser frame, since local development
does not model Vercel's global-header precedence.

The retained iframe preserves unfinished edits across ordinary close/reopen.
The verified private script signals readiness to the same-origin host. A failed
or unfinished document load is retried when reopened; a successfully loaded
document is retained, so retry does not discard an existing draft.
Identity and real-view authority changes destroy that workspace, rather than
carrying private content into another account or VIEW AS. The child signals
Escape and Tab boundaries only to its own origin; the visible host validates
the message origin and exact iframe source. Image-viewer Escape closes the image
before the enclosing workspace. The public bundle contains only the fixed
launcher/embed integration, never private document prose or draft text.

The document HTML, stylesheet, interaction script and screenshots are private
publication material. Keep them out of this public repository and `public/` or
`dist/`. They reside in the private bucket pinned by `ecoPlatformBriefBucket`.
Only the immutable version prefix, exact filenames, MIME types, byte lengths and
SHA-256 checksums belong in `server/platformBrief/manifest.ts`. Upload and verify
the matching immutable objects before releasing a changed manifest. Never
overwrite an existing version or use public URLs as an authentication workaround.

The server checks each file before returning its bytes with private/no-store
headers. Supabase intentionally serves stored HTML as plaintext; the known
plaintext HTML response is accepted only when its exact manifest-pinned bytes
match. Other MIME mismatches, stale/missing files, corrupt bytes, provider errors
and invalid routes fail closed. No signed storage URL or server key reaches the
browser. The normal application data and ERP/credit release gates are unchanged.

Signed-out visitors see a generic sign-in handoff, not the document. Its fixed
links use ECO's normal sign-in and this document only; there is no configurable
return URL. The small public handoff script checks the existing session on entry
and when that tab regains focus. It does not poll in the background or load in
the normal trading application.

The handoff embeds the canonical `src/design-system.css`; its explicit Vercel
`includeFiles` entry is required. Its actions use the shared variants and CAPS
labels. It follows ECO's saved theme, defaulting to light just like normal sign-in.

## Owner draft text

The published document remains the immutable, manifest-pinned bundle described
above. `/api/admin/platform-brief-draft` is a separate text-only draft service;
it cannot publish, replace or remove document assets. Every request requires the
real active, activated administrator outside VIEW AS. The server derives the
Storage path from that real account, so one administrator cannot select or read
another administrator's draft.

`GET` returns `{ownerId, baseVersion, revision, blocks}`. `POST` accepts exactly
the same fields, where `ownerId` and `baseVersion` are stale-tab preconditions and
`revision` is the expected current revision. The session remains authoritative.
`blocks` is an object of at most 100 semantic text keys matching
`^[a-z][a-z0-9-]{0,63}$`; each value is at most 8,192 UTF-8 bytes. Empty text is
allowed. The document must assign text with `textContent`, never `innerHTML`.
Images, layout, scripts and styles are not draft fields and stay immutable.

Each successful save creates, without upsert, the next 12-digit JSON object under
`drafts/<published manifest prefix>/<real user UUID>/`. The private
`eco-platform-brief-drafts` bucket must allow only `application/json` objects up
to 131,072 bytes. Listing is descending with a limit of one. Filename, stored
revision, published base version, MIME type and byte bounds must all agree; an
unexpected latest object fails closed. A stale revision, account switch, changed
publication or concurrent create returns a conflict and never overwrites history.
The API never returns a Storage URL or server credential.

Draft provisioning is operational, not a database migration: verify the bucket
is private and add it to the protected backup inventory before production use.
Immutable objects retain draft history but do not create a database audit row.
There is intentionally no publish/finalise API; a later reviewed release still
requires new immutable publication assets and manifest pins.

Backend regressions cover authorization, VIEW AS, query validation, immutable
file verification, binary transport, cookies, headers, bounded storage failures
and the sign-in handoff. Draft regressions additionally cover owner isolation,
stale-account and revision conflicts, create-only storage, strict text validation,
bounded JSON transport and malformed stored revisions. Private operator checks additionally exercise real
staging sign-ins and all document images. Screenshots and session evidence stay
outside public source. A development preview does not establish a live ERP feed
or release of buyer/credit features.
