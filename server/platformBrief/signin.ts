import { createHash } from 'node:crypto';
import { PLATFORM_BRIEF_PATH } from '../../shared/platformBrief.ts';

// This shell is public and generic. Private document content stays in Storage.
const style = `:root{color-scheme:light dark}body{margin:0;background:Canvas;color:CanvasText;font:16px/1.6 system-ui,sans-serif}main{box-sizing:border-box;max-width:38rem;margin:10vh auto;padding:1.5rem}h1{font-size:1.5rem;line-height:1.35}nav{display:flex;flex-wrap:wrap;gap:1rem;margin:1.5rem 0}a{display:inline-block;padding:.65rem 1rem;border:1px solid GrayText;border-radius:.5rem;color:LinkText;text-decoration:none}a:focus-visible{outline:3px solid Highlight;outline-offset:3px}p{overflow-wrap:anywhere}`;
const styleHash = createHash('sha256').update(style).digest('base64');

export const platformBriefSignInPolicy = `default-src 'none'; script-src 'self'; style-src 'sha256-${styleHash}'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'`;
export const platformBriefSignInHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>ECO sign in</title><style>${style}</style><script defer src="${PLATFORM_BRIEF_PATH}?signin=1"></script></head>
<body><main><h1>Sign in to ECO to open this document</h1><nav aria-label="Document access"><a href="/" target="_blank" rel="noopener">SIGN IN</a><a href="${PLATFORM_BRIEF_PATH}">OPEN DOCUMENT</a></nav><p id="signin-status" role="status" aria-live="polite">After signing in, return to this tab to open the document.</p></main></body></html>`;

export const platformBriefSignInScript = `(() => {
  'use strict';
  const status = document.getElementById('signin-status');
  const say = message => { if (status) status.textContent = message; };
  let checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const response = await fetch('/api/access/session', {
        credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) { say('Sign in to ECO, then return to this tab.'); return; }
      if (!response.ok) { say('Access could not be checked. Please try again.'); return; }
      const result = await response.json(), user = result && result.user;
      if (!user || user.isActive !== true || user.activated !== true) {
        say('Your account is not ready to open this document.'); return;
      }
      if (user.isAdmin !== true || result.preview !== null) {
        say('Administrator access outside VIEW AS is required.'); return;
      }
      window.location.replace(${JSON.stringify(PLATFORM_BRIEF_PATH)});
    } catch { say('Access could not be checked. Please try again.'); }
    finally { checking = false; }
  }
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void check(); });
  void check();
})();`;
