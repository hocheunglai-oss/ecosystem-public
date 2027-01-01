import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, CalendarDays, ChevronDown, ChevronRight, Ellipsis, TriangleAlert, X } from 'lucide-react';
import { fixtureSchedule } from './lib/fixtureSchedule';
import { formatHolidayDate } from './lib/publicHolidays';
import './mobile-enquiry.css';

export function EnquiryEtaField({ day, eta, editable, change, mobile, children }: {
  mobile: boolean; children: ReactNode;
  day: string; eta: string; editable: boolean; change: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!mobile) return <div className="center-eta">{children}</div>;
  const schedule = fixtureSchedule({ eta, createdAt: day });
  const from = schedule?.eta || '';
  const to = schedule?.etaEnd || '';
  const date = (value: string) => formatHolidayDate(value, true).replace('SEPT', 'SEP');
  function setDates(first: string, last: string) {
    if (last && last < first) return;
    change(first ? date(first) + (last && last !== first ? ' - ' + date(last) : '') : '');
  }
  return <>
    <div className="center-eta">
      {children}
      {from && <span className="phone-dates" aria-hidden="true">
        {date(from)}{to && <><br/>{date(to)}</>}
      </span>}
      {editable && <button type="button" className="phone-calendar" aria-label="ETA calendar"
        aria-expanded={open} onClick={() => setOpen(!open)}><CalendarDays size={17}/></button>}
    </div>
    {editable && open && <div className="phone-range">
      <label className="field"><span>From</span>
        <input type="date" aria-label="ETA from" value={from} max={to || undefined}
          onChange={event => setDates(event.target.value, to)} />
      </label>
      <label className="field"><span>To</span>
        <input type="date" aria-label="ETA to" value={to} min={from} disabled={!from}
          onChange={event => setDates(from, event.target.value)} />
      </label>
    </div>}
  </>;
}

export function MobileSummary({ vessel, status, unread, retry, failed }: {
  vessel: string; status?: string; unread?: boolean; retry?: boolean; failed?: boolean;
}) {
  return <span className="phone-summary">
    <strong>{unread && <i className="live-dot" aria-label="Unread" />}{vessel}</strong>
    {status && <span className="center-queue-status">{failed && <TriangleAlert size={13} />}{status}</span>}
    {!retry && <ChevronRight size={16} />}
  </span>;
}

export function MobileHeader({ title, back, toBatch, close, children }: {
  title: string; back: () => void; toBatch: boolean; close: () => void; children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    backButton.current?.focus({ preventScroll: true });
    function dismiss(event: PointerEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  return <header className="phone-header">
    <button ref={backButton} className="icon-button" aria-label={toBatch ? 'Back to bulk review' : 'Back to enquiries'} onClick={back}><ArrowLeft size={18}/></button>
    <strong>{title || 'New enquiry'}</strong>
    {children && <details ref={menu} onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) {
        event.preventDefault();
        menu.current.open = false;
        menu.current.querySelector('summary')?.focus();
      }
    }}>
      <summary className="icon-button" aria-label="Enquiry actions"><Ellipsis size={20}/></summary>
      <div onClick={e => { if (menu.current && (e.target as Element).closest('button')) menu.current.open = false; }}>{children}</div>
    </details>}
    <button className="icon-button" aria-label="Close workspace" onClick={close}><X size={20}/></button>
  </header>;
}

export function MobileRemarks({ expanded, children }: { expanded?: boolean; children: ReactNode }) {
  return <details className="phone-fold" open={expanded}>
    <summary>Remarks<ChevronDown size={17}/></summary>
    <div className="field">{children}</div>
  </details>;
}
