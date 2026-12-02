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

The retained iframe preserves the reading position across ordinary close/reopen.
The verified private script signals readiness to the same-origin host. A failed
or unfinished document load is retried when reopened; a successfully loaded
document is retained without an extra download.
Identity and real-view authority changes destroy that workspace, rather than
carrying private content into another account or VIEW AS. The child signals
Escape and Tab boundaries only to its own origin; the visible host validates
the message origin and exact iframe source. Image-viewer Escape closes the image
before the enclosing workspace. The public bundle contains only the fixed
launcher/embed integration, never private document prose or screenshots.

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

## Read-only publication

The shared brief has no editor or draft endpoint. Reading it does not fetch
personal drafts, create records or modify trading data. Only the signed-out
handoff can check the session; the signed-in document has `connect-src 'none'`.
Historical versions and the private `eco-platform-brief-drafts` bucket remain
in the protected backup inventory. Do not remove those records. Future wording
and screenshot changes use a new immutable, reviewed publication as above.
