import { useMobileInterface } from './mobile';
import { useId, useRef, type ReactNode } from 'react';
import { Search, Settings2, X } from 'lucide-react';

export function ProfileSearch({ query, onChange }: { query: string; onChange: (value: string) => void }) {
  return <label className="knowledge-profile-search">
    <Search size={14} aria-hidden="true" />
    <input aria-label="Search all tabs" placeholder="Search all tabs" maxLength={160} value={query}
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); onChange(""); } }} />
    {query && <button type="button" aria-label="Clear information search" onClick={() => onChange("")}><X size={13} /></button>}
  </label>;
}

export function ProfileSettings({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const mobile = useMobileInterface();
  // Keep portals owned by the menu mounted if a desktop window narrows.
  return <div className="knowledge-settings" hidden={mobile}>
    {!mobile && <button type="button" className="icon-button" aria-label={label} title="Settings" popoverTarget={id}
      onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (menu.current) {
          menu.current.style.top = `${bounds.bottom + 6}px`;
          menu.current.style.right = `${window.innerWidth - bounds.right}px`;
        }
      }}><Settings2 size={17} /></button>}
    <div id={id} ref={menu} popover={mobile ? undefined : "auto"} className="knowledge-settings-panel"
      onClickCapture={event => {
        if (event.target instanceof Element && event.currentTarget.contains(event.target) && event.target.closest("button")) {
          event.currentTarget.hidePopover();
        }
      }}>
      {children}
    </div>
  </div>;
}
