const form = document.querySelector('form');
const code = document.querySelector('input');
const pause = document.querySelector('#pause');
const status = document.querySelector('[role="status"]');
let paused = false, revision = 0;

async function apply(command) {
  const current = ++revision;
  try {
    const result = await chrome.runtime.sendMessage(command);
    if (current !== revision) return;
    if (!result?.ok) throw new Error(result?.message || 'ECO CONNECTION UNAVAILABLE.');
    if (result.connected && command.type === 'configure') code.value = '';
    pause.hidden = !result.connected;
    paused = Boolean(result.paused);
    pause.textContent = paused ? 'RESUME' : 'PAUSE';
    status.textContent = result.connected ?
      (paused ? 'PAUSED' : [result.status, result.lastIssue].filter(Boolean).join('\n').toUpperCase()) : (result.status || '').toUpperCase();
  } catch (error) {
    if (current !== revision) return;
    if (command.type === 'pause') await apply({ type: 'state' });
    if (current === revision || current + 1 === revision) status.textContent = error.message.toUpperCase();
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try { await apply({ type: 'configure', code: code.value.trim() }); }
  finally { button.disabled = false; }
});
pause.addEventListener('click', async () => {
  pause.disabled = true;
  try { await apply({ type: 'pause', paused: !paused }); }
  finally { pause.disabled = false; }
});
void apply({ type: 'state' });
setInterval(() => {
  if (!pause.disabled && !pause.hidden && !code.value && !paused && !form.querySelector('button').disabled) void apply({ type: 'state' });
}, 3000);
