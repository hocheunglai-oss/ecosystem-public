const form = document.querySelector('form');
const code = document.querySelector('input');
const pairing = document.querySelector('details');
const actions = document.querySelector('#actions');
const pause = document.querySelector('#pause');
const disconnect = document.querySelector('#disconnect');
const confirmation = document.querySelector('#confirm');
const cancel = document.querySelector('#cancel');
const status = document.querySelector('#status');
const issue = document.querySelector('#issue');
let connected, paused = false, revision = 0;

function showConfirmation(show) {
  actions.hidden = !connected || show;
  confirmation.hidden = !show;
  pairing.hidden = show;
}

function render(result) {
  if (connected !== result.connected) {
    connected = result.connected;
    pairing.open = !connected;
    showConfirmation(false);
  }
  paused = Boolean(result.paused);
  pause.textContent = paused ? 'RESUME' : 'PAUSE';
  status.textContent = (result.status || (paused ? 'Paused' : 'Disconnected')).toUpperCase();
  status.toggleAttribute('data-online', result.status === 'Online');
  issue.textContent = (result.lastIssue || '').toUpperCase();
}

async function apply(command) {
  const current = ++revision;
  const change = command.type !== 'state';
  const controls = document.querySelectorAll('button, input');
  if (change) for (const control of controls) control.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage(command);
    if (current !== revision) return;
    if (!result?.ok) throw new Error(result?.message || 'ECO CONNECTION UNAVAILABLE.');
    if (command.type === 'disconnect' && result.connected) throw new Error('RELOAD DISPATCHER AND WHATSAPP WEB.');
    render(result);
    if (command.type === 'configure' || command.type === 'disconnect') {
      code.value = '';
      pairing.open = !connected;
      showConfirmation(false);
    }
  } catch (error) {
    if (current !== revision) return;
    const state = change ? await chrome.runtime.sendMessage({ type: 'state' }).catch(() => null) : null;
    if (current !== revision) return;
    if (change) showConfirmation(false);
    if (state?.ok) render(state);
    else {
      status.removeAttribute('data-online');
      status.textContent = 'OFFLINE';
    }
    const message = error.message.toUpperCase();
    if (!state?.ok || !issue.textContent.includes(message)) {
      issue.textContent = [message, state?.lastIssue].filter(Boolean).join('\n').toUpperCase();
    }
  } finally {
    if (change) for (const control of controls) control.disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void apply({ type: 'configure', code: code.value.trim() });
});
pause.addEventListener('click', () => void apply({ type: 'pause', paused: !paused }));
disconnect.addEventListener('click', () => {
  showConfirmation(true);
  cancel.focus();
});
cancel.addEventListener('click', () => {
  showConfirmation(false);
  disconnect.focus();
});
document.querySelector('#remove').addEventListener('click', () => void apply({ type: 'disconnect' }));
void apply({ type: 'state' });
setInterval(() => {
  if (!pause.disabled && confirmation.hidden && !code.value) void apply({ type: 'state' });
}, 3000);
