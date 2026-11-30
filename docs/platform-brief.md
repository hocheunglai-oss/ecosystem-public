# Private platform discussion document

`/api/admin/platform-brief` serves the read-only discussion document and its
illustrations. Every private file requires a current active, activated
administrator session outside VIEW AS. The existing ECO login is unchanged.
Nothing is added to the normal trading application bundle.

The document HTML, stylesheet, print script and screenshots are private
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

Backend regressions cover authorization, VIEW AS, query validation, immutable
file verification, binary transport, cookies, headers, bounded storage failures
and the sign-in handoff. Private operator checks additionally exercise real
staging sign-ins and all document images. Screenshots and session evidence stay
outside public source. A development preview does not establish a live ERP feed
or release of buyer/credit features.
