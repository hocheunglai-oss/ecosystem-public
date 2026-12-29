import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AccessUser } from '../../shared/access';
import { accessRequest } from '../auth';
import { Modal } from '../ui';
import { closeRequest, connect, type Link, type Peer } from './connection';
import { displayScreen, type Screen } from './screen';
import './remote.css';

function Directory({ user, request }: { user: AccessUser; request(peer: Peer): void }) {
  const [users,setUsers] = useState<AccessUser[]>();
  const [query,setQuery] = useState('');
  const [error,setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void accessRequest<{users: AccessUser[]}>('users',undefined,abort.signal)
      .then(result => setUsers(result.users.filter(u => u.id !== user.id && u.activated && u.isActive)
        .sort((a,b) => a.displayName.localeCompare(b.displayName))))
      .catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  },[user.id]);
  const rows = users?.filter(u => [u.displayName,u.officeName,u.email].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="remote-directory">
    <input type="search" aria-label="Search users" placeholder="Search users" value={query} onChange={e=>setQuery(e.target.value)} />
    <div className="remote-users">
      {rows?.map(u => <button key={u.id} type="button" onClick={()=>request({id:u.id,name:u.displayName})}>
        <span>{u.displayName}<small data-email-value>{u.email}</small></span><span>{u.officeName}</span>
      </button>)}
      {!rows?.length && <p role="status">{error ? 'Users unavailable' : rows ? 'No users found' : 'Loading users…'}</p>}
    </div>
  </div>;
}

function ConnectionBar({ name, end }: { name:string; end():void }) {
  return <div className="remote-status" data-remote="">
    <strong role="status">Admin connected · {name}</strong>
    <button type="button" className="ui-button ui-button--danger" onClick={end}>Disconnect</button>
  </div>;
}

// A modal workspace makes the rest of the page inert. Keep Disconnect in the
// current top layer even when another workspace or nested editor opens.
function Indicator({ name, end }: { name:string; end():void }) {
  const [host,setHost] = useState<Element>();
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = document.getElementById('root')!;
    const refresh = () => setHost([...root.querySelectorAll('dialog[open]')].at(-1) ?? root);
    const observer = new MutationObserver(refresh);
    observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
    refresh();
    return () => observer.disconnect();
  },[]);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!host || !node) return;
    node.showPopover();
    const root = document.getElementById('root')!;
    const measure = () => root.style.setProperty('--remote-top',node.getBoundingClientRect().bottom+6+'px');
    const size = new ResizeObserver(measure);
    size.observe(node);
    measure();
    return () => { size.disconnect(); root.style.removeProperty('--remote-top'); };
  },[host]);
  return host && createPortal(<div popover="manual" data-remote="" className="remote-indicator" ref={bar}>
    <ConnectionBar name={name} end={end} />
  </div>,host);
}

function Viewer({ name, end, screen, link }: { name:string; end():void; screen?:Screen; link:Link }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const render = useRef<ReturnType<typeof displayScreen> | null>(null);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    render.current = displayScreen(frame.current!,link.send);
    return () => d.close();
  },[link]);
  useLayoutEffect(() => {
    if (!screen) return;
    const iframe = frame.current!, surface = iframe.parentElement!;
    function resize() {
      const scale = Math.min(1,surface.clientWidth/screen!.width,surface.clientHeight/screen!.height);
      iframe.style.transform = 'translate(-50%, -50%) scale('+scale+')';
    }
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    resize();
    try { render.current!(screen); } catch { end(); }
    return () => observer.disconnect();
  },[screen]);
  return <dialog ref={dialog} aria-label="Remote" data-remote="" className="remote-viewer" onCancel={end}>
    <ConnectionBar name={name} end={end}/>
    <div className="remote-surface">
      {!screen && <span role="status">Connecting…</span>}
      <iframe title="Remote ECO" ref={frame} width={screen?.width ?? 0} height={screen?.height ?? 0} />
    </div>
  </dialog>;
}

export default function Remote({ user, directory, hide }: { user:AccessUser; directory:boolean; hide():void }): React.ReactNode {
  const [session,setSession] = useState<{peer:Peer;controller:boolean;connected:boolean}>();
  const [message,setMessage] = useState('');
  const [dismissed,setDismissed] = useState('');
  const [screen,setScreen] = useState<Screen>();
  const link = useRef<Link | null>(null);
  const invitation = user.remoteInvitation?.id !== dismissed ? user.remoteInvitation : undefined;
  function finish(text = '') {
    link.current?.end();
    link.current = null;
    setScreen(undefined); setSession(undefined); hide(); setMessage(text);
  }
  useLayoutEffect(()=>()=>link.current?.end(),[]);

  function start(peer: Peer,controller: boolean) {
    if (link.current) return;
    if (!controller) setDismissed(peer.id);
    hide();
    setSession({peer,controller,connected:false});
    link.current = connect(peer,controller,()=>setSession({peer,controller,connected:true}),setScreen,finish);
  }
  function close() {
    if (invitation && !session) { setDismissed(invitation.id); closeRequest(invitation.id); }
    finish();
  }
  let panel;
  if (session?.connected) {
    panel = session.controller ? <Viewer name={session.peer.name} end={close} screen={screen} link={link.current!} /> :
      <Indicator name={session.peer.name} end={close} />;
  } else if (directory || invitation || session || message) {
    panel = <div data-remote="">
      <Modal title="Remote" onClose={close}>
        {session ? <div className="remote-prompt">
          <p role="status">{session.controller ? 'Waiting for approval' : 'Connecting'} · {session.peer.name}</p>
          <button className="ui-button" onClick={close}>Cancel</button>
        </div> : invitation ? <div className="remote-prompt">
          <p><strong>{invitation.name}</strong> requests control of this ECO tab, including visible private remarks.</p>
          <div className="remote-actions">
            <button type="button" className="ui-button" onClick={close}>Decline</button>
            <button type="button" className="ui-button ui-button--primary" onClick={()=>start(invitation,false)}>Approve</button>
          </div>
        </div> : message ? <div className="remote-prompt"><p role="status">{message}</p>
          <button type="button" className="ui-button" onClick={close}>Close</button></div>
          : <Directory user={user} request={peer=>start(peer,true)}/>}
      </Modal>
    </div>;
  }
  return panel && createPortal(panel,document.getElementById('root')!);
}
