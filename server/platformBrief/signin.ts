import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_BRIEF_PATH } from '../../shared/platformBrief.ts';

// This shell is public and generic. Private document content stays in Storage.
// Vercel includes this exact canonical file for this function. Missing CSS fails
// closed rather than substituting an independent palette or control system.
const sharedStyle = readFileSync(join(process.cwd(), 'src/design-system.css'), 'utf8');
const style = sharedStyle + `\nbody{margin:0;background:var(--ui-canvas);color:var(--ui-ink);font-family:var(--ui-font)}#root *{box-sizing:border-box}.brief-signin{max-width:38rem;margin:10vh auto;padding:1.5rem}.brief-signin nav{display:flex;flex-wrap:wrap;gap:1rem;margin:1.5rem 0}.brief-signin p{overflow-wrap:anywhere}`;
const styleHash = createHash('sha256').update(style).digest('base64');

export const platformBriefSignInPolicy = `default-src 'none'; script-src 'self'; style-src 'sha256-${styleHash}'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'`;
export const platformBriefSignInHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>ECO SIGN IN</title><style>${style}</style><script defer src="${PLATFORM_BRIEF_PATH}?signin=1"></script></head>
<body><main id="root"><section class="workspace-module brief-signin"><h1>SIGN IN TO ECO TO OPEN THIS DOCUMENT</h1><nav aria-label="DOCUMENT ACCESS"><a class="ui-button ui-button--primary" href="/" target="_blank" rel="noopener">SIGN IN</a><a class="ui-button ui-button--secondary" href="${PLATFORM_BRIEF_PATH}">OPEN DOCUMENT</a></nav><p id="signin-status" role="status" aria-live="polite">AFTER SIGNING IN, RETURN TO THIS TAB TO OPEN THE DOCUMENT.</p></section></main></body></html>`;

export const platformBriefSignInScript = `(() => {
  'use strict';
  const status = document.getElementById('signin-status');
  const say = message => { if (status) status.textContent = message; };
  function syncTheme() {
    let theme = 'light';
    try { if (window.localStorage.getItem('ecosystem.theme.v1') === 'dark') theme = 'dark'; } catch {}
    document.documentElement.dataset.theme = theme;
  }
  let checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const response = await fetch('/api/access/session', {
        credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) { say('SIGN IN TO ECO, THEN RETURN TO THIS TAB.'); return; }
      if (!response.ok) { say('ACCESS COULD NOT BE CHECKED. PLEASE TRY AGAIN.'); return; }
      const result = await response.json(), user = result && result.user;
      if (!user || user.isActive !== true || user.activated !== true) {
        say('YOUR ACCOUNT IS NOT READY TO OPEN THIS DOCUMENT.'); return;
      }
      if (user.isAdmin !== true || result.preview !== null) {
        say('ADMINISTRATOR ACCESS OUTSIDE VIEW AS IS REQUIRED.'); return;
      }
      window.location.replace(${JSON.stringify(PLATFORM_BRIEF_PATH)});
    } catch { say('ACCESS COULD NOT BE CHECKED. PLEASE TRY AGAIN.'); }
    finally { checking = false; }
  }
  window.addEventListener('storage', syncTheme);
  window.addEventListener('focus', () => { syncTheme(); void check(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { syncTheme(); void check(); } });
  syncTheme();
  void check();
})();`;
