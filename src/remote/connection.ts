import { adminRequest } from '../lib/adminApi';
import { assertSessionAvailable } from '../lib/sessionGuard';
import { assertLiveDataWritable } from '../lib/testWorkspaceGuard';
import { createEndpoint } from './channel';
import { shareScreen, type Control, type Screen } from './screen';

interface Reply {
  state: 'waiting' | 'connected' | 'ended';
  id: string; key: string; sequence: number; payload: string | null; busy: boolean;
}
export interface Peer { id: string; name: string }
export interface Link {
  end(): void;
  send(command: Control): void;
}
export function closeRequest(id: string, tab = crypto.randomUUID()) {
  void adminRequest('remote', { op: 'end', id, tab }).catch(() => {});
}

export function connect(peer: Peer, controller: boolean, connected: () => void,
  update: (screen: Screen) => void, finished: (message: string) => void): Link {
  const tab = crypto.randomUUID(), queue: Control[] = [];
  let id = controller ? '' : peer.id;
  let stopped = false, timer: number | undefined;
  const abort = new AbortController();
  const post = (message: object) => adminRequest<Reply>('remote', { tab, id, ...message }, abort.signal);
  function end() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('pagehide', leave);
    if (id) { abort.abort(); closeRequest(id, tab); }
  }
  function leave() { end(); finished('Disconnected'); }
  window.addEventListener('pagehide', leave);
  function send(command: Control) {
    if (stopped || !controller) return;
    const last = queue.at(-1);
    if (last?.id === command.id && last.kind === 'focus' && command.kind === 'edit') {
      queue[queue.length-1] = command; return;
    }
    if (last?.id === command.id && command.kind === last.kind) {
      if (command.kind === 'edit') { last.value = command.value; return; }
      if (command.kind === 'scroll') {
        last.x = (last.x || 0) + (command.x || 0);
        last.y = (last.y || 0) + (command.y || 0);
        return;
      }
    }
    if (queue.length < 12) queue.push(command);
  }
  async function run() {
    const endpoint = await createEndpoint();
    if (stopped) return;
    let reply = await post({ op: controller ? 'request' : 'approve', target: peer.id, key: endpoint.key });
    if (controller) id = reply.id;
    if (stopped) { if (id) closeRequest(id,tab); return; }
    while (reply.state === 'waiting' && !stopped) {
      await new Promise(resolve => setTimeout(resolve, 1250));
      if (!stopped) reply = await post({ op:'sync' });
    }
    if (stopped) return;
    if (reply.state !== 'connected') { end(); finished('Request closed'); return; }
    const channel = await endpoint.connect(reply.key, id, controller);
    if (stopped) return;
    connected();
    const source = controller ? null : shareScreen();
    let seen = 0, sent = 0, previous = '', busy = false;
    async function sync() {
      if (stopped) return;
      assertSessionAvailable();
      assertLiveDataWritable();
      const command = !busy && queue.shift();
      const snapshot = source ? JSON.stringify(source.capture()) : '';
      const message = command ? JSON.stringify(command) : snapshot !== previous ? snapshot : '';
      const payload = message ? await channel.seal(message, ++sent) : undefined;
      if (stopped) return;
      const result = await post({ op:'sync', seen, payload, kind: command ? command.kind : undefined });
      if (stopped) return;
      if (result.state !== 'connected') { end(); finished('Disconnected'); return; }
      previous = snapshot;
      busy = result.busy;
      // Defer repaint until the recipient has applied the latest local edits.
      if (result.payload && !busy && !queue.length) {
        const value = await channel.open(result.payload, result.sequence);
        if (stopped) return;
        assertSessionAvailable();
        assertLiveDataWritable();
        seen = result.sequence;
        if (source) source.apply(value);
        else update(value);
      }
      if (!stopped) timer = window.setTimeout(() => { void sync().catch(failed); }, busy || queue.length ? 120 : 380);
    }
    await sync();
  }
  function failed(error: unknown) {
    if (stopped) return;
    end();
    finished((error as {status?:number})?.status === 409 ? 'User busy' : 'Connection unavailable');
  }
  void run().catch(failed);
  return { send, end };
}
