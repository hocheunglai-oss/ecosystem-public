import { drawWaterNightStill } from '../waterNightPalette';

// The relay carries a limited presentation tree, never HTML, scripts, arbitrary
// URLs, event listeners, cookies, application state or browser input streams.
const tags = new Set(('div main article aside section header footer nav span p em b strong small h1 h2 h3 h4 h5 h6 ' +
  'button label input select option optgroup textarea table tbody thead tfoot tr td th colgroup col ' +
  'details summary dl dt dd ul ol li form fieldset legend time output dialog img a i br hr pre code mark sup sub progress').split(' '));
const svg = new Set('svg g path polyline polygon rect circle line ellipse text image'.split(' '));
const attrs = /^(class|role|type|placeholder|disabled|readonly|required|hidden|open|multiple|colspan|rowspan|rows|cols|min|max|step|maxlength|dir|aria-(label|selected|checked|current|pressed|expanded|disabled|hidden)|data-(theme|mode|group|design|interface|window-size|workspace|trader-hud|account-panel|label|size|status|grade|visibility|view|selected|tone|role|preserve-case|email-value|case-sensitive-value|state|active|background)|viewBox|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|d|width|height|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|points)$/;
const excluded = '[data-remote],.test-workspace-control,.password-settings,.password-field,.personal-password,.users-access,.hud-personal-menu,.personal-settings .button-row,' +
  'input:is([type=password],[type=file],[type=hidden]),[autocomplete*="password" i],[autocomplete="one-time-code"],[hidden],dialog:not([open]),[popover]:not(:popover-open)';
const actionable = 'button,input,textarea,select,summary,[role=button],[role=tab],[role=option],[role=menuitem],[tabindex],label,tr,td,th';
const navigation = new Set(['Enter','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
type Branch = {
  tag: string; id: number; attrs: Record<string,string>; children: (Branch|string)[];
  value?: string; checked?: boolean; scroll?: [number, number]; dialogHeight?: number; popover?: [number, number];
};
export type Screen = { width: number; height: number; scroll: number; theme: string; mobile: boolean; root: Branch };
export type Control = { id: number; kind: 'edit'|'click'|'double'|'focus'|'key'|'scroll'; value?: string; x?: number; y?: number };

function field(e: Element): e is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return e.matches('input,select,textarea');
}
function allowed(tag: string) { return tags.has(tag) || svg.has(tag); }
function attribute(name: string, value: string) {
  return attrs.test(name) && !/url\s*\(/i.test(value) ||
    (name === 'href' && value === '/logo-transparent.png') ||
    (name === 'src' && /^\/flowing-water-(diffuse|watercolour)-poster\.jpg$/.test(value));
}

export function shareScreen() {
  let next = 0;
  const ids = new WeakMap<Element, { id: number; label: string }>();
  const targets = new Map<number, Element>();
  function read(e: Element): Branch | undefined {
    const tag = e.localName;
    if (!allowed(tag) || e.matches(excluded)) return;
    // Do not include content of closed disclosures.
    if (e.parentElement instanceof HTMLDetailsElement && !e.parentElement.open && tag !== 'summary') return;
    // A recycled row/button with a different caption is a different target.
    const label = e.matches('button,summary,tr,td,th,[role=button],[role=option]') ? e.textContent || '' : '';
    let entry = ids.get(e);
    if (!entry || entry.label !== label) { entry = { id: ++next, label }; ids.set(e, entry); }
    targets.set(entry.id, e);
    const node: Branch = { tag, id: entry.id, attrs: {}, children: [] };
    for (const { name, value } of e.attributes) if (attribute(name, value)) node.attrs[name] = value;
    if (e.scrollLeft || e.scrollTop) node.scroll = [e.scrollLeft, e.scrollTop];
    // The connection banner reduces the recipient's available dialog height.
    if (e instanceof HTMLDialogElement) node.dialogHeight = e.offsetHeight;
    if (e.matches(':popover-open')) {
      const { left, top } = e.getBoundingClientRect();
      node.popover = [left,top];
    }
    if (field(e)) node.value = e.value;
    if (tag === 'option') node.value = (e as HTMLOptionElement).value;
    if (e instanceof HTMLInputElement) node.checked = e.checked;
    if (tag !== 'textarea') for (const c of e.childNodes) {
      if (c instanceof Element) {
        const child = read(c);
        if (child) node.children.push(child);
      } else if (c.nodeType === Node.TEXT_NODE && c.nodeValue) node.children.push(c.nodeValue);
    }
    return node;
  }
  return {
    capture(): Screen {
      targets.clear();
      const root = document.getElementById('root')!;
      if (!root.querySelector('.immersive-app.is-signed-in')) throw new Error('Workspace closed');
      return { width: innerWidth, height: innerHeight, scroll: window.scrollY, theme: document.documentElement.dataset.theme || 'light',
        mobile: document.documentElement.dataset.interface === 'mobile', root: read(root)! };
    },
    apply(command: Control) {
      const e = targets.get(command.id);
      if (!(e instanceof HTMLElement) || !e.isConnected || e.closest(excluded + ',a,[inert],:disabled,[aria-disabled=true]')) return;
      if (!e.checkVisibility() || !e.closest('#root .immersive-app.is-signed-in')) return;
      if (command.kind !== 'scroll') e.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
      const box = e.getBoundingClientRect();
      const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
      const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !e.contains(hit)) return;
      if (command.kind === 'scroll') {
        let parent: HTMLElement | null = e;
        const dx = Number(command.x) || 0, dy = Number(command.y) || 0;
        while (parent && parent.id !== 'root') {
          if ((dy && parent.scrollHeight > parent.clientHeight && /scroll|auto/.test(getComputedStyle(parent).overflowY)) ||
              (dx && parent.scrollWidth > parent.clientWidth && /scroll|auto/.test(getComputedStyle(parent).overflowX))) {
            parent.scrollBy(dx, dy); return;
          }
          parent = parent.parentElement;
        }
        window.scrollBy(dx,dy);
        return;
      }
      if (!e.matches(actionable) || e.matches('label') && (e as HTMLLabelElement).control?.closest(excluded)) return;
      if (e.matches('button,summary,tr,td,th,[role=button],[role=option]') && ids.get(e)?.label !== e.textContent) return;
      if (command.kind === 'click') { e.focus({ preventScroll: true }); e.click(); }
      if (command.kind === 'double') e.dispatchEvent(new MouseEvent('dblclick',{ bubbles: true, cancelable: true }));
      if (!field(e) || !(e instanceof HTMLSelectElement) && e.readOnly) return;
      if (command.kind === 'focus') e.focus({ preventScroll: true });
      if (command.kind === 'key' && command.value && navigation.has(command.value)) {
        e.dispatchEvent(new KeyboardEvent('keydown',{ key: command.value, bubbles: true, cancelable: true }));
      }
      if (command.kind === 'edit' && typeof command.value === 'string' && command.value.length <= 16000 &&
          !e.matches('[type=checkbox],[type=radio],[type=submit],[type=button]')) {
        e.focus({ preventScroll:true });
        const proto = e instanceof HTMLInputElement ? HTMLInputElement.prototype :
          e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(e, command.value);
        e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      }
    },
  };
}

// Only the local ECO stylesheet and fixed artwork are used in the inert replica.
// No peer markup is parsed, even if an approved browser sends a malformed tree.
export function displayScreen(frame: HTMLIFrameElement, send: (c: Control) => void) {
  const doc = frame.contentDocument!;
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'";
  doc.head.append(policy);
  for (const css of document.querySelectorAll('link[rel=stylesheet],style')) doc.head.append(css.cloneNode(true));
  const style = doc.createElement('style');
  style.textContent = '.ecosystem-logo svg{display:block;width:100%;height:auto} #root .flowing-water-image{visibility:visible!important} *{animation:none!important;transition:none!important}';
  doc.head.append(style);
  let rendering = false;
  const id = (e: Element) => Number(e.getAttribute('data-target'));
  doc.addEventListener('submit', e => e.preventDefault(), true);
  for (const type of ['click','dblclick']) doc.addEventListener(type, event => {
    const e = (event.target as Element).closest(actionable);
    if (!e) return;
    if (field(e) && !e.matches('[type=radio],[type=checkbox]')) return;
    event.preventDefault();
    send({ kind: type === 'click' ? 'click' : 'double', id: id(e) });
  }, true);
  doc.addEventListener('focusin', event => {
    if (rendering) return;
    const e = event.target as Element;
    if (field(e) && !e.matches('[type=radio],[type=checkbox]')) send({kind:'focus',id:id(e)});
  });
  doc.addEventListener('input', event => {
    const e = event.target as Element;
    if (field(e) && !e.matches('[type=radio],[type=checkbox]')) send({kind:'edit',id:id(e),value:e.value});
  });
  doc.addEventListener('keydown', event => {
    const e = event.target as Element;
    if (field(e) && navigation.has(event.key)) send({kind:'key',id:id(e),value:event.key});
  });
  doc.addEventListener('wheel', event => {
    event.preventDefault();
    send({kind:'scroll',id:id(event.target as Element),x:event.deltaX,y:event.deltaY});
  }, { passive: false });
  let touch: Touch | undefined;
  doc.addEventListener('touchstart', e => { touch=e.touches[0]; });
  doc.addEventListener('touchmove', e => {
    if (!touch || e.touches.length !== 1) return;
    e.preventDefault();
    const next = e.touches[0];
    send({kind:'scroll',id:id(e.target as Element),x:touch.clientX-next.clientX,y:touch.clientY-next.clientY});
    touch=next;
  },{ passive:false });
  const night = doc.createElement('canvas');
  night.className = 'flowing-water-night-still';
  let poster = '';
  return (screen: Screen) => {
    const restore: (()=>void)[] = [];
    const dialogs: HTMLDialogElement[] = [];
    const focused = doc.activeElement;
    const last = focused && field(focused) ? id(focused) : 0;
    const caret = focused && field(focused) && 'selectionStart' in focused ? focused.selectionStart : null;
    function render(node: Branch): Element {
      if (!allowed(node.tag) || !Number.isSafeInteger(node.id)) throw new Error('Invalid element');
      const e = svg.has(node.tag) ? doc.createElementNS('http://www.w3.org/2000/svg',node.tag) : doc.createElement(node.tag);
      e.setAttribute('data-target',String(node.id));
      for (const [name,value] of Object.entries(node.attrs)) {
        if (!attribute(name,value) || (name === 'href' && node.tag !== 'image') || (name === 'src' && node.tag !== 'img')) continue;
        e.setAttribute(name,value);
      }
      if (e.matches('input[type=password],input[type=file]')) throw new Error('Invalid field');
      if (node.tag === 'dialog') {
        const dialog = e as HTMLDialogElement;
        dialog.removeAttribute('open');
        if (node.dialogHeight && Number.isSafeInteger(node.dialogHeight) && node.dialogHeight > 0)
          dialog.style.maxHeight = node.dialogHeight + 'px';
        dialogs.push(dialog);
      }
      if (node.tag === 'div' && node.popover?.length === 2 && node.popover.every(Number.isFinite)) {
        const menu = e as HTMLDivElement;
        menu.popover = 'manual';
        menu.style.left = node.popover[0] + 'px';
        menu.style.top = node.popover[1] + 'px';
        restore.push(()=>menu.showPopover());
      }
      for (const child of node.children) e.append(typeof child === 'string' ? child : render(child));
      if (typeof node.value === 'string' && (field(e) || node.tag === 'option')) (e as HTMLInputElement).value=node.value;
      if (node.checked) (e as HTMLInputElement).checked=true;
      if (node.scroll) restore.push(()=>e.scrollTo(...node.scroll!));
      return e;
    }
    doc.documentElement.dataset.theme = screen.theme === 'dark' ? 'dark' : 'light';
    doc.documentElement.dataset.interface = screen.mobile ? 'mobile' : 'desktop';
    const root = render(screen.root);
    root.id='root';
    const image = root.querySelector<HTMLImageElement>('img.flowing-water-image');
    if (screen.theme === 'dark' && image?.src) {
      image.after(night);
      if (poster !== image.src) {
        poster = image.src;
        void image.decode().then(() => {
          if (poster === image.src) night.dataset.ready = String(drawWaterNightStill(night, image));
        }).catch(() => { poster = ''; });
      }
    }
    rendering = true;
    doc.body.replaceChildren(root);
    for (const dialog of dialogs) dialog.showModal();
    doc.defaultView?.scrollTo(0,screen.scroll);
    for (const apply of restore) apply();
    if (last) {
      const next = root.querySelector<HTMLInputElement>('[data-target="'+last+'"]');
      next?.focus({preventScroll:true});
      if (next && caret !== null && next.selectionStart !== null) next.setSelectionRange(caret,caret);
    }
    rendering = false;
  };
}
