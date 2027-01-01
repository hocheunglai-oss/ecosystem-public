import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TriangleAlert, ArrowUpRight, Bell, Mail, MessageCircle, X } from "lucide-react";
import { useInbox, type IncomingEnquiry, type InboxChannel } from "./inbox";
import { useDemo } from "./store";
import { canTrade } from "./lib/model";
import { incomingScenarios } from "./lib/incomingScenarios";
import { enquiryVesselName } from './lib/parser';
import { PhoneChangeRequestQueue, usePhoneChangeRequests } from './PhoneChangeRequests';
import { useTimeZone } from './displayPreferences';
import { notificationTime } from './lib/localTime';
import BackupAlert from './BackupAlert';
import "./demo-scenarios.css";
import './inbox-notifications.css';

function preview(item: IncomingEnquiry) {
  if (item.splitRequestId) return 'MULTIPLE' + (item.splitCount ? ' · ' + item.splitCount : '');
  if (item.batchId && item.batchSize) return item.batchSize + ' ENQUIRIES';
  return enquiryVesselName(item.rawText)
    || item.subject?.trim() || item.rawText.split(/\r?\n/).find(line => line.trim())?.trim() || "Enquiry";
}
const source = (item: IncomingEnquiry, test: boolean) =>
  `${item.channel === 'whatsapp' ? 'WhatsApp' : item.channel === 'manual' ? 'Manual' : 'Email'}${test ? ' (demo)' : ''}`;

function BannerRow({ open, dismiss, label, children, warning }: {
  open: () => void; dismiss: () => void; label: string; children: React.ReactNode; warning?: boolean;
}) {
  return <div className={warning ? 'backup-alert backup-alert-heading delivery-warning' : 'inbox-banner-row'}>
    <button type="button" className="inbox-banner-open" onClick={open}>{children}<ArrowUpRight size={17} /></button>
    <button type="button" className="inbox-banner-close" aria-label={label} onClick={dismiss}><X size={15} /></button>
  </div>;
}

function DeliveryWarning({ open }: { open: () => void }) {
  const { deliveryFailures, dismissDeliveryWarning } = useInbox();
  return deliveryFailures > 0 ? <BannerRow warning open={open} dismiss={dismissDeliveryWarning} label="Dismiss WhatsApp delivery alert">
    <TriangleAlert size={16} /><span>WhatsApp delivery · Check enquiries ({deliveryFailures})</span>
  </BannerRow> : null;
}

const dispatcherWarning = (
  <strong className="backup-alert" role="alert">SPC WHATSAPP DISPATCHER STALLED · CHECK WHATSAPP WEB.</strong>
);

export function InboxMenu({ onOpen, expanded, setExpanded, target }: {
  onOpen: (batchId?: string) => void;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  target: HTMLElement | null;
}) {
  const { actor } = useDemo();
  const { notifications, select, receiveDemo, dismiss, clearNotifications, testAvailable, deliveryFailures, dispatcherStalled, unreadCount, loading, busy, error, retry, hasMore, loadMore } =
    useInbox();
  const { timeZone } = useTimeZone();
  const { pendingCount } = usePhoneChangeRequests();
  const [scenarioChannel, setScenarioChannel] = useState<InboxChannel | null>(null);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!expanded) setScenarioChannel(null); }, [expanded]);
  useEffect(() => {
    if (!expanded || !target || !hasMore || loading || busy || error || !list.current) return;
    // The page scrolls on phones; on desktop the list has its own scroll container.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) loadMore();
    });
    observer.observe(list.current.querySelector('.inbox-notification-row:last-child') ?? list.current);
    return () => observer.disconnect();
  }, [expanded, target, hasMore, loading, busy, error, loadMore, notifications.at(-1)?.id]);
  const unread = unreadCount + pendingCount + Number(dispatcherStalled) + deliveryFailures;
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExpanded(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded, setExpanded]);
  const arrivalTime = expanded ? notificationTime(timeZone) : null;
  const contents = arrivalTime && (
    <section id={panelId} className="inbox-dropdown account-inline-panel" aria-label="Notifications">
      <div className="inbox-heading">
        <h2>Notifications</h2>
        <div className="inbox-heading-actions">
          <button type="button" className="ui-button ui-button--secondary inbox-clear-all"
            disabled={busy || (!notifications.length && !unreadCount)}
            title="Clear all enquiry notifications" onClick={clearNotifications}>Clear all</button>
          <button type="button" className="ui-button ui-button--icon inbox-inline-close" aria-label="Close notifications" onClick={() => {
            setExpanded(false);
            toggle.current?.focus({ preventScroll: true });
          }}><X size={16} /></button>
        </div>
      </div>
      <div className="inbox-scroll">
        <DeliveryWarning open={() => { setExpanded(false); onOpen(); }} />
        {dispatcherStalled && dispatcherWarning}
        <PhoneChangeRequestQueue compact />
        <BackupAlert enabled={!testAvailable} />
        {testAvailable && canTrade(actor) && <div className="inbox-arrivals">
          <button type="button" aria-expanded={scenarioChannel === "whatsapp"} onClick={() => setScenarioChannel(value => value === "whatsapp" ? null : "whatsapp")}>
            <MessageCircle size={15} />
            WhatsApp (demo)
          </button>
          <button type="button" aria-expanded={scenarioChannel === "email"} onClick={() => setScenarioChannel(value => value === "email" ? null : "email")}>
            <Mail size={15} />
            Email (demo)
          </button>
        </div>}
        {testAvailable && scenarioChannel && canTrade(actor) && <section className="inbox-scenarios" aria-label="Enquiry scenarios">
          <header><strong>{scenarioChannel === "whatsapp" ? "WhatsApp" : "Email"} · Demo scenarios</strong><button type="button" aria-label="Close scenarios" onClick={() => setScenarioChannel(null)}><X size={14} /></button></header>
          {incomingScenarios.map(scenario => <button key={scenario.id} type="button" onClick={() => {
            receiveDemo(scenarioChannel, scenario.id);
            setScenarioChannel(null);
            setExpanded(false);
            toggle.current?.focus({ preventScroll: true });
          }}>{scenario.label}<ArrowUpRight size={13} /></button>)}
        </section>}
        <div ref={list} className="inbox-list" aria-busy={loading || busy}>
          {error && <div className="inbox-message" role="alert"><span>{error}</span><button type="button" className="ui-button ui-button--secondary" disabled={loading || busy} onClick={retry}>Retry</button></div>}
          {!error && !notifications.length && !unreadCount && <p className="inbox-empty" role="status">No enquiry notifications.</p>}
          {notifications.length > 0 && <ul className="inbox-notifications">{notifications.map((item) => {
            const title = preview(item);
            return <li className={`inbox-notification-row${item.read ? '' : ' is-unread'}`} key={item.id}>
              <button
                type="button"
                className={`inbox-item${item.read ? "" : " is-unread"}`}
                onClick={() => {
                  select(item.id, true);
                  setExpanded(false);
                  onOpen(item.batchId);
                }}
              >
                <span className="inbox-source">
                  <span>{item.channel === "whatsapp" ? <MessageCircle size={13} aria-hidden="true" /> : <Mail size={13} aria-hidden="true" />}{source(item, testAvailable)}</span>
                  <time dateTime={item.receivedAt}>
                    {arrivalTime(item.receivedAt)}
                  </time>
                </span>
                <strong className="inbox-preview">{title}</strong>
                <span className="inbox-sender" data-preserve-case={item.channel === "email" ? "" : undefined}>{item.sender}</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
              <button
                className="ui-button ui-button--icon inbox-item-clear"
                type="button"
                disabled={busy}
                aria-label={`Clear notification for ${title}`}
                onClick={() => {
                  dismiss(item.id);
                  requestAnimationFrame(() => {
                    const next = target?.querySelector<HTMLButtonElement>(".inbox-item-clear");
                    (next ?? toggle.current)?.focus();
                  });
                }}
              >
                <X size={15} />
              </button>
            </li>;
          })}</ul>}
        </div>
      </div>
    </section>
  );

  return (
    <div className="enquiry-inbox">
      <button
        ref={toggle}
        className="inbox-toggle"
        type="button"
        aria-label={pendingCount ? `Notifications, ${pendingCount} personal detail ${pendingCount === 1 ? 'request' : 'requests'} awaiting approval` : 'Notifications'}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={() => setExpanded(!expanded)}
      >
        <Bell size={18} />
        {unread > 0 && (
          <span className="inbox-count notification-count-chip" aria-label={`${unread} unread`}>
            {unread}
          </span>
        )}
      </button>
      {expanded && target && createPortal(contents, target)}
    </div>
  );
}

export function InboxBanner({ onOpen }: { onOpen: (batchId?: string) => void }) {
  const { notifications, select, dismiss, testAvailable, dispatcherStalled } = useInbox();
  const unread = notifications.filter((item) => !item.read);
  return <>
    {dispatcherStalled && dispatcherWarning}
    <DeliveryWarning open={() => onOpen()} />
    {unread.length > 0 && <aside className="inbox-banner" aria-label="New enquiry" aria-live="polite">
      {unread.map(item => <BannerRow key={item.batchId ?? item.id} dismiss={() => dismiss(item.id)}
        label={`Dismiss enquiry notification for ${preview(item)}`} open={() => {
          select(item.id, true);
          onOpen(item.batchId);
        }}>
        {item.channel === "whatsapp" ? <MessageCircle size={18} /> : <Mail size={18} />}
        <span><small>{source(item, testAvailable)}</small><strong>{preview(item)}</strong></span>
      </BannerRow>)}
    </aside>}
  </>;
}
