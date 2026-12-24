import { ReleaseNotice, useBuyerCreditAvailable } from './ReleaseGate';
import { isBuyerCreditWorkspace } from '../shared/ecoRelease';
import LocationWorkspace from "./LocationWorkspace";
import { CreditWorkspace } from "./CreditRecords";
import SupplierWorkspace from "./SupplierWorkspace";
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
} from "lucide-react";
import EnquiryPage from "./EnquiryPage";
import RecordsPage from "./RecordsPage";
import { LiveLostRecords } from "./LiveLostRecords";
import { useTestWorkspace } from "./TestWorkspace";
import FixtureHistory from "./FixtureHistory";
import { BuyerProfileDirectory } from "./BuyerProfile";
import LostReasonSettings from "./LostReasonSettings";
import Administration, { FeedbackAdmin, FeedbackWorkspace } from './Administration';
import ParserReports from './ParserReports';
import PrivacyDetails from './PrivacyDetails';
import { PersonalDetails, Preferences, SpcTools } from './ProfileMenu';
import { useAccess } from './auth';
import { ContributionPage } from "./OperationsPages";
import type { OpenModal } from "./types";
import type { OpenWorkspace, WorkspaceId, WorkspaceNavigationContext } from "./workspaceNavigation";
import { canOpenDevelopmentBrief } from './workspaceNavigation';
export type { WorkspaceId } from "./workspaceNavigation";

export { workspaceTitles } from "./workspaceNavigation";

type Props = {
  id: WorkspaceId;
  visible: boolean;
  open: OpenModal;
  onOpen: OpenWorkspace;
  onClose: () => void;
  context?: WorkspaceNavigationContext;
  onAdminOperationPending?: (reference: string | null) => void;
};

export function WorkspaceModule({ id, visible, open, onOpen, onClose, context, onAdminOperationPending }: Props) {
  const buyerCreditAvailable = useBuyerCreditAvailable();
  const { dataMode } = useTestWorkspace();
  if (isBuyerCreditWorkspace(id) && !buyerCreditAvailable) return <ReleaseNotice />;
  let content;
  switch (id) {
    case "enquiry":
      content = <EnquiryPage open={open} onOpen={onOpen} context={context} />;
      break;
    case "fixtures":
      content = <FixtureHistory open={open} visible={visible} />;
      break;
    case "lost":
      content = dataMode === "live" ? <LiveLostRecords onOpen={onOpen} /> : <RecordsPage open={open} kind="lost" />;
      break;

    case "counterparties":
      content = <BuyerProfileDirectory open={open} initialBuyerId={context?.buyerId} />;
      break;
    case "feedback":
      content = <FeedbackWorkspace />;
      break;
    case "ports":
    case "countries":
      content = <LocationWorkspace visible={visible} open={open} onOpen={onOpen} context={context} />;
      break;
    case "singapore-suppliers":
      content = <SupplierWorkspace open={open} onOpen={onOpen} context={context} singapore />;
      break;
    case "suppliers":
      content = <SupplierWorkspace open={open} onOpen={onOpen} context={context} />;
      break;
    case "credit-request":
      content = <CreditWorkspace open={open} onOpen={onOpen} initialAttentionOnly={context?.attentionOnly} navigationContext={context} />;
      break;
    case "settings":
      content = <SettingsWorkspace reviewId={context?.reviewId} open={open} onAdminOperationPending={onAdminOperationPending} />;
      break;
    case "development-brief":
      content = <DevelopmentBrief visible={visible} onClose={onClose} />;
      break;
  }
  return (
    <div className={`workspace-module workspace-module-${id}`}>
      {context?.returnTo && context.returnTo !== id && ["ports", "countries"].includes(id) && (
        <button className="button secondary workspace-return" onClick={() => onOpen(context.returnTo!, context.returnTo !== "enquiry" ? { portId: context.portId, returnTo: context.returnTo } : undefined)}>
          <ArrowLeft size={16} /> {context.returnTo !== "enquiry" ? "Countries & Ports" : "Enquiries"}
        </button>
      )}
      {content}
    </div>
  );
}

function DevelopmentBrief({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { user: realUser } = useAccess();
  const allowed = canOpenDevelopmentBrief(realUser);
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const lastVisible = useRef(visible);
  useLayoutEffect(() => {
    const reopening = visible && !lastVisible.current;
    lastVisible.current = visible;
    if (!visible || !allowed) return;
    // Retry a blocked/unavailable document, but keep the reading position in a loaded document.
    if (reopening && !ready.current && frame.current) frame.current.src = frame.current.src;
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'eco-brief-ready') ready.current = true;
      if (event.data?.type === 'eco-brief-close') onClose();
      if (event.data?.type === 'eco-brief-focus' && ['previous', 'next'].includes(event.data.direction)) {
        frame.current?.closest('dialog')?.querySelector<HTMLButtonElement>(event.data.direction === 'previous' ? '.window-close' : '.window-foot button:not(:disabled)')?.focus();
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [visible, allowed, onClose]);
  return allowed ? <iframe ref={frame} className="development-brief-frame" title="DEVELOPMENT BRIEF" src="/api/admin/platform-brief?embed=1" loading="lazy" tabIndex={0} /> : null;
}

const PasswordSettings = lazy(() => import('./PasswordSettings')
  .catch(() => ({ default: () => <p role="alert">Refresh to load password settings.</p> })));
const UsersAccess = lazy(() => import('./UsersAccess'));

function SettingsWorkspace({ open, reviewId, onAdminOperationPending }: { reviewId?: string; open: OpenModal; onAdminOperationPending?: (reference: string | null) => void }) {
  const { user } = useAccess();
  const { developerMode } = useTestWorkspace();
  const [tab, setTab] = useState<
    'personal' | 'privacy' | 'users' | 'feedback' | 'parser-reports' | 'lost-reasons' | 'audit' | 'health' | 'system' | 'contribution'
  >(reviewId ? 'users' : 'personal');
  useLayoutEffect(() => { if (reviewId) setTab('users'); }, [reviewId]);
  const [pendingReference, setPendingReference] = useState<string | null>(null);
  const onPendingChange = useCallback((reference: string | null) => {
    setPendingReference(reference); onAdminOperationPending?.(reference);
  }, [onAdminOperationPending]);
  if (!user) return null;
  const accountTabs = [['personal', 'Personal details'], ['privacy', 'Privacy']] as const;
  const adminTabs = [['users', 'User Management'], ['feedback', 'Feedback'], ['parser-reports', 'Parser Reports'], ['lost-reasons', 'Lost reasons'], ['audit', 'Audit Log'], ['health', 'System Health'], ['system', 'System Information'], ['contribution', 'Contribution']] as const;
  const visibleAdminTabs = user.isAdmin ? adminTabs.filter(([id]) => id !== 'contribution' || developerMode) : [];
  const [dispatcherTarget, setDispatcherTarget] = useState<HTMLDivElement | null>(null);
  const selectedTab = [...accountTabs, ...visibleAdminTabs].some(([id]) => id === tab) ? tab : 'personal';
  function tabButton([id, label]: (typeof accountTabs | typeof adminTabs)[number]) {
    return <button key={id} type="button" disabled={Boolean(pendingReference)} className={selectedTab === id ? 'active' : ''}
      aria-current={selectedTab === id ? 'page' : undefined} onClick={() => setTab(id)}>
      {label}
    </button>;
  }
  return (
    <>
      <div className="module-settings-toolbar">
        <nav className="tabs settings-nav" aria-label="Settings">
          <div className="settings-nav-group">{accountTabs.map(tabButton)}</div>
          {visibleAdminTabs.length > 0 && <div className="settings-nav-group">{visibleAdminTabs.map(tabButton)}</div>}
        </nav>
      </div>
      {selectedTab === 'personal' && <div className="personal-settings">
        <PersonalDetails dispatcherTarget={dispatcherTarget} />
        <section className="personal-password" aria-labelledby="password-heading"><h2 id="password-heading">Change password</h2><Suspense fallback={null}><PasswordSettings /></Suspense></section>
        <Preferences />
        <SpcTools setDispatcherTarget={setDispatcherTarget} />
      </div>}
      {selectedTab === 'privacy' && <PrivacyDetails />}
      {selectedTab === 'users' && <Suspense fallback={null}><UsersAccess reviewId={reviewId} onPendingChange={onPendingChange} /></Suspense>}
      {selectedTab === 'feedback' && <FeedbackAdmin />}
      {selectedTab === 'parser-reports' && <ParserReports />}
      {selectedTab === 'lost-reasons' && <LostReasonSettings />}
      {(selectedTab === 'audit' || selectedTab === 'health' || selectedTab === 'system') && <Administration section={selectedTab} />}
      {selectedTab === 'contribution' && <ContributionPage open={open} />}
    </>
  );
}
