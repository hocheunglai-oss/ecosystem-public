import { MobileHeader, MobileSummary, EnquiryEtaField, MobileRemarks } from './MobileEnquiry';
import { useMobileInterface } from './mobile';
import { EnquiryEtaInput } from './EnquiryEtaInput';
import { useImoHandoff } from './useImoHandoff';
import type { vesselSnippet } from './lib/vesselSnippet';
import { useTimeZone } from './displayPreferences';
import { deliveryLabel, hasEnquiryImo } from '../shared/commercialEnquiries';
import { ReleaseNotice, useBuyerCreditAvailable } from './ReleaseGate';
import { ECO_2_RELEASE_NOTICE } from '../shared/ecoRelease';
import { CreditUsage } from "./CreditUsage";
import { parserApi } from './lib/parserApi';
import { PARSER_VERSION, parserFieldKeys, publicImoSource, type ParserField, type ParserSuggestion, type ParserSnapshot, type ParserReportInput } from '../shared/parserService';
import ParserFixPanel from './ParserFixPanel';
import { captureParserSnapshot, parserFields, reviewSavedEnquiryEta } from './lib/parserCapture';
import { useAccess } from './auth';
import { useTestWorkspace } from './TestWorkspace';
import { EnquiryVesselHistory } from './EnquiryVesselHistory';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useSpcDestination } from './SpcDestinationPicker';
import { useCommercialEnquiries } from './useCommercialEnquiries';
import { FixtureHandoff } from './FixtureDialogs';
import { EnquiryDecisionDialog } from './EnquiryDecisionDialog';
import type { BatchSession } from './lib/emailBatch';
import './email-batch.css';
import type { SpcGroups, EmailBatchWrite, SentBatchWrite } from '../shared/commercialEnquiries';
import type { CommercialEnquiry, CommercialEnquiryDecision, CommercialEnquiryMutation, CommercialEnquirySummary } from '../shared/commercialEnquiries';
import { supplierPortForLocation } from '../shared/supplierPorts';
import { lazy, Suspense, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Flag, Check, Ban, Pencil, RotateCcw, Clock, Eraser, ArrowUpRight, ChevronRight, Plus, Inbox, Layers, Send, TriangleAlert } from "lucide-react";
import { useDemo } from "./store";
import { useInbox, type IncomingEnquiry } from "./inbox";
import { parseSplitOrder } from './lib/parseSplitOrder';
import { splitOrderText } from '../shared/enquirySplit';
import { productSupplierName } from "./lib/fixtureSuppliers";
import { uppercaseText } from "./lib/uppercase";
import { reportingDate } from './lib/reportingDate';
import {
  activeAccountTraders,
  canTrade,
  availableCredit,
  enquiryImoOutcomes,
  outcomeQuantityText,
  isPendingOutcome,
  getOutcomePrivateNote,
  parseProductQuantity,
  uid,
  type Enquiry,
} from "./lib/model";
import {
  acknowledgeEnquiryCautions,
  specialEnquiryRemarks,
  fuelKeys,
  fuelSpecifications,
  enquiryRemarkParts,
  enquiryViscosities,
  enquiryVesselName,
  formatEnquiry,
  isDeliveryDateWarning,
  isPortSelectionWarning,
  normalizeSuggestedPort,
  parseEnquiry,
  productsFromFields,
  singleQuantity,
  reviewEnquiryEta,
  stripCommercialDetails,
  type ParsedEnquiry,
} from "./lib/parser";
import { effectiveCreditLimit } from "./lib/credit";
import { Field, money, date, Status } from "./ui";
import SearchableSelect from "./SearchableSelect";
import { BuyerProfile } from "./BuyerProfile";
import { KnowledgePanel } from "./KnowledgeWorkspace";
import type { OpenWorkspace, WorkspaceNavigationContext } from "./workspaceNavigation";
import type { OpenModal } from "./types";

const MultipleDialog = lazy(() => import('./MultipleDialog'));
const EmailBatchDialog = lazy(() => import('./EmailBatchDialog'));
type Tab = "Enquiry" | "Intelligence" | "Credit";
const tabLabels: Record<Tab, string> = {
  Enquiry: "Enquiries",
  Intelligence: "Ports & Suppliers",
  Credit: "Buyers and Credit",
};
type EnquiryEdit = 'amend' | 'reoffer';
type Selection = { kind: "new" | "incoming" | "record"; id: string; edit?: EnquiryEdit; returnBatchId?: string };
type PendingEnquiryWrite = { input: CommercialEnquiryMutation; version: number };
type Draft = {
  raw: string;
  parsedRaw: string;
  fields: ParsedEnquiry;
  savedId: string;
  rmk: boolean;
  viscosity: string[];
  referenceDay?: string;
  original?: ParserSnapshot;
  originalRevision?: string;
  parseOrigin?: 'initial' | 'reparsed';
  manualFields?: ParserField[];
  aiRequest?: { id: string; raw: string };
  imoSuggestion?: ParserSuggestion;
  reportedEvidence?: string;
  shared?: CommercialEnquiry;
  pendingSave?: PendingEnquiryWrite;
  editVersion?: number;
  savedVersion?: number;
  source?: CommercialEnquiry['source'];
};
const blank = (): ParsedEnquiry => ({
  vessel: "",
  imo: "",
  buyerText: "",
  buyerId: "",
  portId: "",
  eta: "",
  hsfo: "",
  vlsfo: "",
  lsmgo: "",
  remarks: "",
  rmk: false,
  vlsfoMaxRemarks: [],
  products: [],
  grade: "",
  quantity: 0,
  price: 0,
  margin: 0,
  warnings: [],
  confidence: "low",
});
const empty = (): Draft => ({
  raw: "",
  parsedRaw: "",
  fields: blank(),
  savedId: "",
  rmk: false,
  viscosity: [],
});
const incomingBuyer = (item: IncomingEnquiry) =>
  item.rawText.match(/^Buyer:\s*(.+)$/im)?.[1];

function sentEnquiryText(fields: Omit<Parameters<typeof formatEnquiry>[0], 'buyerName'>) {
  const text = formatEnquiry({ ...fields, buyerName: '' });
  return text.includes('[CONFIRM ') ? fields.vessel : text.replace(/\*([^*]+)\*/g, '$1');
}

function QueueSummary({ vessel, context, status, stamp, unread, queueDate }: { queueDate: Intl.DateTimeFormat; vessel: string; context?: string; status?: string; stamp?: string; unread?: boolean }) {
  const updated = stamp && queueDate.format(new Date(stamp));
  return <span className="center-queue-summary" title={[vessel, context, status, updated].filter(Boolean).join(' · ')}>
    <strong>{vessel}</strong>
    {context && <> <span className="center-queue-context">{context}</span></>}
    {status && <> <span className="center-queue-status">{status}</span></>}
    {updated && <> <time dateTime={stamp}>{updated}{unread && <i aria-label="Unread" />}</time></>}
  </span>;
}

function DispatchAlertButton({ item, refresh }: { item: CommercialEnquirySummary; refresh: () => void }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof commercialEnquiryApi.alertDispatch>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function report() {
    setBusy(true); setError(false);
    try { setResult(await commercialEnquiryApi.alertDispatch(item)); refresh(); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  const alert = item.queue?.alert;
  const email = alert?.email ?? result?.state;
  const whatsapp = alert?.whatsapp ?? result?.whatsapp;
  const label = (state?: string) => state === 'accepted' ? 'accepted' : state === 'failed' ? 'failed'
    : state === 'unconfirmed' ? 'unconfirmed' : 'queued';
  const complete = email === 'accepted' && (!whatsapp || whatsapp === 'accepted');
  const problem = [email, whatsapp].some(state => state === 'failed' || state === 'unconfirmed');
  const text = encodeURIComponent('ECO WhatsApp delivery alert · ' + item.reference + '. Please check the dispatcher.');
  return <>
    <button type="button" className={problem ? 'ui-button--danger' : undefined}
      style={complete ? { opacity: 1, color: 'var(--ui-success)', borderColor: 'currentColor' } : email ? { opacity: 1 } : undefined}
      disabled={busy || Boolean(email)} onClick={() => void report()}>
      {complete && <Check size={14} />}
      {busy ? 'Requesting alert…' : complete ? 'Admin alerted' : problem ? 'Check admin alert' : email ? 'Alert requested' : 'Alert administrator'}
    </button>
    {email && <span role="status" style={{ flexBasis: '100%', order: 1, color: 'var(--ui-muted)', fontSize: 'var(--ui-text-meta)' }}>
      {alert?.automatic && 'Automatic · '}Email {email === 'accepted' ? 'sent' : label(email)}
      {whatsapp && ' · WhatsApp ' + label(whatsapp)}
    </span>}
    {result?.phone && (!whatsapp || whatsapp === 'failed') && <a className="ui-button" href={'https://wa.me/' + result.phone + '?text=' + text}
      target="_blank" rel="noopener noreferrer">Open WhatsApp</a>}
    {error && <span role="alert">Alert unavailable. Try again.</span>}
  </>;
}

type PageProps = { open: OpenModal; onOpen: OpenWorkspace; context?: WorkspaceNavigationContext; onClose: () => void };

export default function EnquiryPage(props: PageProps) {
  const { user: realUser } = useAccess();
  const { dataMode, generation } = useTestWorkspace();
  const accessScope = JSON.stringify([realUser?.id, realUser?.isAdmin, realUser?.isSpcTrader,
    realUser?.isManager, realUser?.isActive, realUser?.activated, realUser?.officeId, dataMode, generation]);
  return <EnquiryWorkspace key={accessScope} {...props} />;
}

function EnquiryWorkspace({ open, onOpen, context, onClose }: PageProps) {
  const { state, actor, run, notify } = useDemo();
  const { timeZone } = useTimeZone();
  const queueDate = useMemo(() => new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium' }), [timeZone]);
  const { user: realUser } = useAccess();
  const { dataMode } = useTestWorkspace();
  const live = dataMode === 'live';
  const liveEnabled = live && Boolean(realUser?.isActive && realUser.activated);
  const commercial = useCommercialEnquiries(actor.id, liveEnabled);
  const [retrying, setRetrying] = useState(false);
  const [decision, setDecision] = useState<{ enquiry: CommercialEnquirySummary; action: CommercialEnquiryDecision['action'] }>();
  const [handoff, setHandoff] = useState<CommercialEnquirySummary>();
  const [remote, setRemote] = useState<{ key: string; item: CommercialEnquiry | null } | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailReload, setDetailReload] = useState(0);
  const [linked, setLinked] = useState<Record<string, string>>({});
  const buyerCreditAvailable = useBuyerCreditAvailable();
  const { items, selected, select, clearSelection, retry: refreshInbox } = useInbox();
  const [batch, setBatch] = useState<{ id: string; sent: boolean; initialAction?: SentBatchWrite['action']; editedId?: string } | null>(
    liveEnabled && canTrade(actor) && context?.emailBatchId && !selected?.enquiryId && selected?.batchId === context.emailBatchId
      ? { id: context.emailBatchId, sent: false } : null);
  const batchSession = useMemo<BatchSession>(() => ({ results: new Map(), starts: [], edits: new Map() }), [actor.id, liveEnabled]);
  const [batchOpen, setBatchOpen] = useState<Record<string, boolean>>({});
  const incomingVessels = useMemo(() => new Map(items.map(item => [item.id, enquiryVesselName(
    item.providerMessageId.startsWith('eco:split:') ? splitOrderText(item.rawText) : item.rawText)])), [items]);
  const requested = useMemo(() => new Map(items.filter(item => item.splitRequestId).map(item =>
    [item.enquiryId || item.id, 'MULTIPLE' + (item.splitCount ? ' · ' + item.splitCount : '') + ' · '])), [items]);
  const [selection, setSelection] = useState<Selection>(
    selected
      ? { kind: "incoming", id: selected.id }
      : { kind: "new", id: "initial" },
  );
  const mobile = useMobileInterface();
  const [review, setReview] = useState(Boolean(selected && !batch));
  const container = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const newBatchTarget = useRef<HTMLDivElement>(null);
  const sentBatchTarget = useRef<HTMLDivElement>(null);
  const pendingBatchScroll = useRef(false);
  const [selectedTab, setTab] = useState<Tab>("Enquiry");
  const reviewing = mobile && review;
  const tab = mobile && !review ? 'Enquiry' : selectedTab;
  useLayoutEffect(() => {
    const dialog = container.current?.closest('dialog');
    if (mobile && dialog && tab === 'Enquiry') dialog.scrollTop = reviewing ? 0 : listScroll.current;
  }, [mobile, tab, reviewing]);
  async function back() {
    if (selectionPending.current) return;
    selectionPending.current = true;
    try {
      if (flushDraft.current && !await flushDraft.current()) return;
      setReview(false);
      setTab('Enquiry');
      clearSelection();
      if (selection.returnBatchId && drafts.current.get(key)?.shared?.status !== 'confirmed') {
        setSelection(blankSelection());
        setBatch({ id: selection.returnBatchId, sent: false, editedId: selection.id });
      }
    } finally { selectionPending.current = false; }
  }
  const [unreadOnly, setUnreadOnly] = useState(Boolean(context?.unreadOnly));
  const [epoch, setEpoch] = useState(0);
  const [, refreshDrafts] = useState(0);
  const drafts = useRef(new Map<string, Draft>());
  const flushDraft = useRef<(() => Promise<boolean>) | null>(null);
  const selectionPending = useRef(false);
  const key = `${selection.kind}:${selection.id}`;
  const incoming =
    selection.kind === "incoming"
      ? (items.find((item) => item.id === selection.id) ?? null)
      : null;
  const recordId =
    selection.kind === "record" ? selection.id : incoming?.enquiryId;
  const saved = !live ? state.enquiries.find(
    (item) => item.id === recordId && item.owner === actor.id,
  ) : undefined;
  const currentDraft = drafts.current.get(key);
  const selectedId = currentDraft?.savedId || recordId;
  const buyer = state.companies.find(item => item.id === currentDraft?.fields.buyerId);
  const active = !live ? state.enquiries.filter(
    (item) =>
      !unreadOnly && canTrade(actor) && item.owner === actor.id &&
      ["draft", "sent", "postponed"].includes(item.status),
  ) : [];
  const unlinked = items.filter(
    (item) =>
      (!unreadOnly || (!item.dismissed && !item.read) || selection.kind === 'incoming' && item.id === selection.id) && !linked[item.id] && !(live && item.enquiryId) && !(live ? [] : state.enquiries).some(
        (enquiry) =>
          enquiry.id === item.enquiryId && enquiry.owner === actor.id,
      ),
  );
  const needsDetail = liveEnabled && (selection.kind === 'record' || selection.kind === 'incoming');
  const detailLoading = needsDetail && remote?.key !== key && !detailError;
  useEffect(() => {
    setDetailError(''); setRemote(null);
    if (!needsDetail) return;
    const controller = new AbortController();
    const request = selection.kind === 'record'
      ? commercialEnquiryApi.detail(actor.id, selection.id, controller.signal)
      : commercialEnquiryApi.byInbox(actor.id, selection.id, controller.signal);
    void request.then(item => {
      if (controller.signal.aborted) return;
      setRemote({ key, item });
      if (item?.source.inboxId) setLinked(current => ({ ...current, [item.source.inboxId!]: item.id }));
    }).catch(error => { if (!controller.signal.aborted) setDetailError(error instanceof Error ? error.message : 'Enquiry is unavailable.'); });
    return () => controller.abort();
  }, [actor.id, key, needsDetail, detailReload]);
  useEffect(() => {
    if (selected && (mobile && !batch && !review || selection.kind !== 'incoming' || selection.id !== selected.id)) {
      void navigate({ kind: 'incoming', id: selected.id });
    }
  }, [selected?.id]);
  useEffect(() => {
    // Each notification is a new navigation, including when a previous review is still mounted.
    const id = context?.emailBatchId;
    pendingBatchScroll.current = Boolean(mobile && id);
    if (!mobile || !id) return;
    setTab('Enquiry');
    setReview(false);
    setBatchOpen(current => ({ ...current, [id]: false, ['sent:' + id]: false }));
    listScroll.current = 0;
  }, [context]);
  useLayoutEffect(() => {
    // Sent rows may arrive after the list opens. Prefer unsent members of a split batch.
    if (!pendingBatchScroll.current || !mobile || reviewing || tab !== 'Enquiry') return;
    const target = newBatchTarget.current ?? sentBatchTarget.current;
    if (!target) return;
    target.scrollIntoView({ block: 'nearest' });
    pendingBatchScroll.current = false;
  }, [mobile, reviewing, tab, commercial.rows]);
  useEffect(() => {
    setUnreadOnly(Boolean(context?.unreadOnly));
    if (context?.enquiryId && (liveEnabled || state.enquiries.some(item => item.id === context.enquiryId && item.owner === actor.id))) {
      void navigate({ kind: 'record', id: context.enquiryId });
    }
  }, [context, actor.id]);
  const remember = useCallback(
    (draft: Draft) => {
      drafts.current.set(key, draft);
      refreshDrafts((value) => value + 1);
    },
    [key],
  );
  function restoreProducts(fields: ParsedEnquiry, products: ParsedEnquiry['products']) {
    fields.hsfo = fields.vlsfo = fields.lsmgo = '';
    for (const product of products) fields[product.grade.toLowerCase() as 'hsfo' | 'vlsfo' | 'lsmgo'] = product.quantityText;
  }
  function initial(): Draft {
    const cached = currentDraft;
    const shared = live && remote?.key === key ? remote.item : null;
    if (cached && (!shared || cached.shared?.revision === shared.revision || cached.pendingSave || cached.editVersion !== cached.savedVersion) && !selection.edit) return cached;
    if (shared) {
      const workingText = shared.workingText ?? shared.source.rawText;
      const referenceDay = reportingDate.format(new Date(shared.createdAt));
      const fields = parseEnquiry(workingText, [], state.ports, referenceDay);
      const captured = shared.source.parsed;
      const originalCapture = workingText === shared.source.rawText ? captured : null;
      const original = originalCapture ?? captureParserSnapshot(workingText, fields, [], state.ports);
      const { reviewed } = shared;
      const { eta, warnings } = reviewSavedEnquiryEta(shared, fields.eta);
      Object.assign(fields, { vessel: reviewed.vessel, imo: reviewed.imo, buyerId: '',
        buyerText: reviewed.buyerText ?? '', portId: reviewed.portId ?? '', eta, remarks: reviewed.remarks, warnings });
      restoreProducts(fields, reviewed.products);
      const savedPort = state.ports.find(item => item.id === fields.portId);
      const savedFields = parserFields({ ...fields, eta: reviewed.eta }, fields.buyerText, savedPort?.name ?? original.fields.portText);
      // An edited source can still have fields from its original automatic parse.
      // Protect values that differ from both the receipt and working-text parses.
      const fieldValue = (value: string) => value.trim().toUpperCase();
      const manualFields = parserFieldKeys.filter(field => {
        const savedValue = fieldValue(savedFields[field]);
        return savedValue !== fieldValue(original.fields[field]) &&
          (!captured || savedValue !== fieldValue(captured.fields[field]));
      });
      return { raw: workingText, parsedRaw: workingText, fields,
        savedId: shared.id, shared, referenceDay, rmk: reviewed.rmk,
        viscosity: reviewed.viscosity, original, manualFields,
        originalRevision: crypto.randomUUID(), parseOrigin: originalCapture ? 'initial' : 'reparsed' };
    }
    if (!saved && !incoming) return empty();
    const raw = saved?.rawText || incoming?.rawText || "";
    const receivedAt = Date.parse(incoming?.receivedAt ?? '');
    const referenceDay = Number.isFinite(receivedAt) ? reportingDate.format(receivedAt) : undefined;
    const fields = (incoming?.providerMessageId.startsWith('eco:split:') ? parseSplitOrder : parseEnquiry)(raw, state.companies, state.ports, referenceDay);
    const original = captureParserSnapshot(raw, fields, state.companies, state.ports);
    if (saved) {
      Object.assign(fields, {
        vessel: saved.vessel,
        imo: saved.imo,
        buyerId: saved.buyerId,
        portId: saved.portId,
        eta: saved.eta,
        remarks: saved.remarks ?? fields.remarks,
      });
      if (saved.products?.length) {
        restoreProducts(fields, saved.products);
      } else if (!productsFromFields(fields).length && saved.quantity > 0) {
        fields[
          /HSFO|RMK/i.test(saved.grade)
            ? "hsfo"
            : /MGO/i.test(saved.grade)
              ? "lsmgo"
              : "vlsfo"
        ] = String(saved.quantity);
      }
    }
    const restoredFields = saved ? parserFields(fields, fields.buyerText, state.ports.find(place => place.id === fields.portId)?.name ?? original.fields.portText) : null;
    return {
      raw,
      parsedRaw: raw,
      referenceDay,
      original,
      ...(incoming && live ? { source: { rawText: incoming.rawText, parsed: original, parserVersion: PARSER_VERSION, inboxId: incoming.id } } : {}),
      originalRevision: crypto.randomUUID(),
      parseOrigin: saved ? 'reparsed' : 'initial',
      fields,
      savedId: saved?.id || "",
      manualFields: restoredFields ? parserFieldKeys.filter(field => restoredFields[field] !== original.fields[field]) : [],
      rmk: saved?.rmk ?? fields.rmk,
      viscosity: saved?.vlsfoMaxRemarks ?? fields.vlsfoMaxRemarks,
    };
  }
  async function navigate(next: Selection) {
    if (selectionPending.current) return;
    selectionPending.current = true;
    try {
      if (flushDraft.current && !await flushDraft.current()) return;
      if (next.kind === 'incoming') select(next.id);
      else clearSelection();
      if (mobile && !reviewing) listScroll.current = container.current?.closest('dialog')?.scrollTop ?? 0;
      setReview(true);
      // Reload when entering or leaving an edit by navigation. A successful write
      // already returns the new revision, so returning to view after saving needs no GET.
      if (next.edit !== selection.edit || next.returnBatchId !== selection.returnBatchId) {
        setRemote(null);
        setDetailReload(value => value + 1);
      }
      setSelection(next);
      setTab('Enquiry');
    } finally {
      selectionPending.current = false;
    }
  }
  function chooseRecord(id: string, edit?: EnquiryEdit) {
    void navigate({ kind: 'record', id, edit });
  }
  function newEnquiry() {
    void navigate(blankSelection());
  }
  async function reviewBatch(id: string, sent: boolean, initialAction?: SentBatchWrite['action']) {
    if (selectionPending.current || !liveEnabled || !canTrade(actor)) return;
    if (flushDraft.current && !await flushDraft.current()) return;
    setBatch({ id, sent, initialAction });
  }
  function blankSelection(): Selection { return { kind: 'new', id: uid('draft') }; }
  function clearCancelledSelection() {
    // A successful cancellation is final. Never flush the cancelled draft again.
    clearSelection();
    setReview(false);
    setSelection(blankSelection());
  }
  function sentBatchComplete(write: Omit<SentBatchWrite, 'requestId'>) {
    setBatch(null);
    for (const {id} of write.items) discardDrafts(id);
    if (write.items.some(({id}) => id === selectedId)) {
      if (write.action === 'cancel-batch') clearCancelledSelection();
      else reloadRecord();
    }
    notify(write.action === 'retry-batch' ? 'Queued one WhatsApp message for SPC.' : 'Enquiries cancelled.');
    void commercial.reload();
  }
  function batchComplete(write: Omit<EmailBatchWrite, 'requestId'>, editId?: string) {
    const links: Record<string, string> = {};
    for (const item of write.items) {
      links[item.source.inboxId!] = item.id;
      batchSession.edits.delete(item.source.inboxId!);
      drafts.current.delete('incoming:' + item.source.inboxId);
      discardDrafts(item.id);
    }
    setBatch(null);
    setLinked(current => ({ ...current, ...links }));
    setUnreadOnly(false);
    setBatchOpen(current => ({ ...current, [write.batchId]: true }));
    const sending = write.action === 'confirm-batch';
    if (sending) batchSession.results.delete(write.batchId);
    if (editId) void navigate({ kind: 'record', id: editId, returnBatchId: write.batchId });
    else if (selection.id in links || write.items.some(item => item.id === selection.id)) clearCancelledSelection();
    notify(sending ? 'Queued one WhatsApp message for SPC.' : 'Enquiry drafts saved.');
    refreshInbox();
    void commercial.reload();
  }
  function sharedSaved(item: CommercialEnquiry) {
    commercial.accept(item);
    setRemote(current => current?.item?.id === item.id ? { ...current, item } : current);
    if (item.source.inboxId) setLinked(current => ({ ...current, [item.source.inboxId!]: item.id }));
  }
  function reloadRecord(id?: string) {
    drafts.current.delete(key);
    if (id && selection.kind === 'new') setSelection({ kind: 'record', id });
    setRemote(null); setDetailError(''); setDetailReload(value => value + 1);
    setEpoch(value => value + 1);
  }
  function sharedRow(item: CommercialEnquirySummary, actionsOnly = false) {
    if (item.ownerId !== actor.id) return null;
    const singapore = item.status === 'confirmed' && item.port?.countryCode === 'SG';
    const open = !item.outcome;
    const sending = item.queue?.delivery === 'sending';
    const isDraft = item.status === 'draft';
    const canDecide = liveEnabled && !sending && (isDraft || singapore);
    const unconfirmed = item.queue?.delivery === 'manual_review';
    const canAmend = canDecide && singapore && !unconfirmed;
    const canRetry = canDecide && open && (unconfirmed || item.queue?.delivery === 'failed_before_send')
      && hasEnquiryImo(item.imo) && Boolean(item.vessel.trim() && reviewEnquiryEta(item.eta).eta && item.products.length)
      && item.products.every(product => Boolean(parseProductQuantity(product.quantityText)));
    const label = item.queue ? deliveryLabel(item.queue, item.outcome || (singapore && item.queue.delivery === 'sent' ? '(SENT TO SPC)' : undefined))
      : item.outcome || item.status;
    const name = (requested.get(item.id) || '') + ((isDraft && currentDraft?.savedId === item.id ? currentDraft.fields.vessel : '') || item.vessel || 'Enquiry');
    const text = isDraft ? name : sentEnquiryText({ vessel: name, imo: item.imo, portName: item.port?.portName ?? '', eta: item.eta, products: item.products });
    const summary = <QueueSummary queueDate={queueDate} vessel={text} context={isDraft ? item.port?.portName : undefined}
      status={!isDraft || item.outcome ? label : ''} stamp={isDraft ? item.updatedAt : item.createdAt} />;
    const retry = canRetry && <button type="button" className={mobile ? "button secondary" : undefined} disabled={retrying} onClick={() => void retryDelivery(item)}>{actionsOnly && <RotateCcw size={17}/>}RESEND</button>;
    const alertControl = canDecide && open && (unconfirmed || item.queue?.delivery === 'failed_before_send') &&
          (item.queue?.alert || (item.queue?.attempts ?? 0) >= 2 || (item.queue?.userRetries ?? 0) > 0) &&
          <DispatchAlertButton key={item.revision} item={item} refresh={() => void commercial.reload()} />;
    const mobileRow = mobile && !actionsOnly;
    const actions = canDecide && !mobileRow && <div className="center-lifecycle" aria-label={name + ' actions'}>
        {retry}
        {alertControl}
        {canAmend && open && <button type="button" onClick={() => chooseRecord(item.id, 'amend')}>{actionsOnly && <Pencil size={17}/>}AMEND</button>}
        {singapore && open && <>
          <button type="button" onClick={() => setHandoff(item)}>{actionsOnly && <Check size={17}/>}STEM</button>
          {(['lost', 'postpone'] as const).map(action =>
            <button key={action} type="button" onClick={() => void openDecision(item, action)}>{actionsOnly && (action === 'lost' ? <Flag size={17}/> : <Clock size={17}/>)}{action.toUpperCase()}</button>)}
        </>}
        {canAmend && item.outcome === 'postponed' && <button type="button" onClick={() => chooseRecord(item.id, 'reoffer')}>{actionsOnly && <RotateCcw size={17}/>}REOFFER</button>}
        <button type="button" className={mobile ? 'phone-cancel' : undefined} onClick={() => void openDecision(item, 'cancel')}>{actionsOnly && <Ban size={17}/>}CANCEL</button>
      </div>;
    if (actionsOnly) return actions;
    const failed = unconfirmed || item.queue?.delivery === 'failed_before_send';
    return <article key={item.id} className={'center-incoming-row' + (!mobile && item.id === selectedId ? ' is-selected' : '')}
      data-commercial-id={item.id} data-delivery={item.queue?.delivery}>
      <button className="center-incoming-open" aria-label={'Open ' + name} onClick={() => chooseRecord(item.id)}>{mobile ?
        <MobileSummary vessel={name} failed={failed} retry={canRetry}
          status={!isDraft && item.queue && item.queue.delivery !== 'sent' ? label : ''} /> : summary}</button>
      {mobile && retry}
      {mobile && alertControl && <div className="center-lifecycle">{alertControl}</div>}
      {actions}
    </article>;
  }
  async function retryDelivery(item: CommercialEnquirySummary) {
    if (retrying) return;
    setRetrying(true);
    try {
      const result = await commercialEnquiryApi.mutate(actor.id, {
        action: item.queue?.delivery === 'manual_review' ? 'resend-unconfirmed' : 'retry-delivery', dataMode: 'live',
        id: item.id, expectedRevision: item.revision, requestId: crypto.randomUUID() });
      sharedSaved(result.item);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Delivery could not be retried.', true);
      void commercial.reload();
    } finally {
      setRetrying(false);
    }
  }
  async function openDecision(item: CommercialEnquirySummary, action: CommercialEnquiryDecision['action']) {
    if (currentDraft?.savedId === item.id && flushDraft.current && !await flushDraft.current()) return;
    const latest = drafts.current.get(key)?.shared;
    setDecision({ enquiry: latest?.id === item.id && latest.revision >= item.revision ? latest : item, action });
  }
  function discardDrafts(id: string) {
    for (const [key, draft] of drafts.current)
      if (draft.savedId === id) drafts.current.delete(key);
  }
  function finishDecision(item: CommercialEnquiry) {
    setDecision(undefined);
    sharedSaved(item);
    discardDrafts(item.id);
    if (item.id === selectedId) {
      if (item.outcome === 'cancelled') return clearCancelledSelection();
      setReview(false);
      clearSelection();
      setSelection({ kind: 'record', id: item.id });
      setRemote({ key: 'record:' + item.id, item });
      setEpoch(value => value + 1);
    }
  }
  function amend(enquiry: Enquiry) {
    if (
      !run(
        { type: "amend-enquiry", id: enquiry.id },
        "Enquiry reopened for amendment.",
      )
    )
      return;
    discardDrafts(enquiry.id);
    drafts.current.delete(`record:${enquiry.id}`);
    chooseRecord(enquiry.id);
    setEpoch((value) => value + 1);
  }
  function queueRecord(enquiry: Enquiry, actionsOnly = false) {
    const isDraft = enquiry.status === 'draft';
    const text = isDraft ? enquiry.vessel : sentEnquiryText({
      vessel: enquiry.vessel, imo: enquiry.imo, eta: enquiry.eta, products: enquiry.products,
      portName: state.ports.find(port => port.id === enquiry.portId)?.name ?? '',
      grade: enquiry.grade, quantity: enquiry.quantity,
    });
    const actions = ["sent", "postponed"].includes(enquiry.status) && (
          <div className="center-lifecycle" aria-label={`${enquiry.vessel} actions`}>
            <button onClick={() => amend(enquiry)}>{actionsOnly && <Pencil size={17}/>}Amend</button>
            {enquiry.status === 'sent' && (['fixture', 'lost'] as const).map(kind =>
              <button key={kind} onClick={() => open({ type: "outcome", id: enquiry.id, kind })}>
                {actionsOnly && (kind === 'fixture' ? <Check size={17}/> : <Flag size={17}/>)}
                {kind === 'fixture' ? 'Stem' : 'Lost'}
              </button>)}
            <button className={mobile ? 'phone-cancel' : undefined} onClick={() => {
              if (!run({ type: 'cancel-enquiry', id: enquiry.id }, 'Enquiry cancelled.')) return;
              discardDrafts(enquiry.id);
              if (enquiry.id === selectedId) clearCancelledSelection();
            }}>{actionsOnly && <Ban size={17}/>}Cancel</button>
          </div>
        );
    if (actionsOnly) return actions;
    return (
      <article
        key={enquiry.id}
        className={`center-incoming-row${!mobile && enquiry.id === selectedId ? " is-selected" : ""}`}
        data-enquiry-id={enquiry.id}
      >
        <button
          className="center-incoming-open"
          aria-label={`Open ${enquiry.vessel}`}
          onClick={() => chooseRecord(enquiry.id)}
        >
          {mobile ? <MobileSummary vessel={enquiry.vessel} /> :
          <QueueSummary queueDate={queueDate} vessel={text} stamp={enquiry.createdAt}
            context={isDraft ? state.companies.find(company => company.id === enquiry.buyerId)?.name : undefined}
            status={enquiry.status === 'postponed' ? 'Postponed' : enquiry.status === 'sent' ? 'Confirmed' : ''} />}
        </button>
        {!mobile && actions}
      </article>
    );
  }
  function newRow(row: { kind: 'new' | 'incoming'; id: string }, vessel: string, context?: string, stamp?: string, unread?: boolean) {
    const draftKey = row.kind === 'new' ? `new:${row.id}` : undefined;
    return <article key={row.id} className={'center-incoming-row' + (!mobile && selection.id === row.id ? ' is-selected' : '')}
      data-draft-id={draftKey} data-incoming-id={draftKey ? undefined : row.id}>
      <button className="center-incoming-open" aria-label={'Open ' + vessel} onClick={() => void navigate(row)}>
        {mobile ? <MobileSummary vessel={vessel} unread={unread} /> : <QueueSummary queueDate={queueDate} vessel={vessel} context={buyerCreditAvailable ? context : undefined} stamp={stamp} unread={unread} />}
      </button>
    </article>;
  }
  function newQueue() {
    const entries = [
      ...unlinked.map(item => ({ item, name: (requested.get(item.id) || '') + (incomingVessels.get(item.id) || 'Enquiry') })),
      ...(live && !unreadOnly ? commercial.rows.filter(item => item.status === 'draft').map(item => ({ item, name: item.vessel })) : []),
    ];
    return groupEmail(entries, false, ({item, name}) => 'rawText' in item ? newRow({ kind: 'incoming', id: item.id }, name,
      incomingBuyer(item), item.receivedAt, !item.read) : sharedRow(item));
  }
  function sentQueue(postponed: boolean) {
    const rows = commercial.rows.filter(item => item.status === 'confirmed' && !item.fixture && (item.outcome === 'postponed') === postponed);
    if (postponed) return rows.map(item => sharedRow(item));
    return groupEmail(rows.map(item => ({ item, name: item.vessel })), true, ({item}) => sharedRow(item));
  }
  function groupEmail<T extends {item: IncomingEnquiry | CommercialEnquirySummary; name: string}>(
    entries: T[], sent: boolean, render: (member: T) => React.ReactNode,
  ) {
    const groups = new Map<string, T[]>();
    for (const entry of entries) {
      const {item} = entry;
      const group = liveEnabled && !unreadOnly && (!sent || 'queue' in item && item.queue?.delivery) && item.batchId || item.id;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(entry);
    }
    return [...groups].map(([id, members]) => {
      const first = members[0].item;
      if (!first.batchId || id !== first.batchId || !first.batchSize) return render(members[0]);
      const sentCount = sent ? 0 : commercial.rows.filter(row => row.batchId === id && row.status === 'confirmed').length;
      const size = Math.max(members.length, first.batchSize - sentCount);
      if (size === 1) return render(members[0]);
      const total = size === members.length ? size : first.batchSize;
      const count = total + (size === members.length ? ' ENQUIRIES' : ' IN BATCH');
      const groupKey = sent ? 'sent:' + id : id;
      const expanded = batchOpen[groupKey] ?? (!mobile && (sent || size < 3 || members.some(({item}) => item.id === selection.id)));
      const prefix = members[0].name.trim().split(/\s+/)[0]?.toUpperCase();
      const label = prefix && members.every(m => m.name.trim().split(/\s+/)[0]?.toUpperCase() === prefix)
        ? prefix : 'EMAIL';
      const canResend = sent && members.some(({item}) => 'batchCanResend' in item && item.batchCanResend);
      const compact = mobile && !expanded;
      const trader = canTrade(actor);
      const issue = compact && sent && members.find(({item}) => 'queue' in item &&
        (item.queue?.delivery === 'failed_before_send' || item.queue?.delivery === 'manual_review'))?.item;
      const warning = issue && 'queue' in issue && issue.queue ? deliveryLabel(issue.queue) : undefined;
      const badge = compact && <span className="phone-batch-count"><Layers size={16} aria-hidden="true"/>{total}</span>;
      return <div key={id} className="email-batch-group"
        ref={mobile && context?.emailBatchId === id ? (sent ? sentBatchTarget : newBatchTarget) : undefined}>
        <div className="email-batch-bar">
          <button type="button" className="email-batch-toggle" aria-expanded={expanded}
            aria-label={mobile ? label + ' · ' + count : undefined} aria-description={warning}
            onClick={() => setBatchOpen(current => ({ ...current, [groupKey]: !expanded }))}>
            {!mobile && <ChevronRight size={16} />}
            <strong>{label}{!compact && (mobile ? ' · ' : ' - ') + count}</strong>
            {warning && <TriangleAlert className="phone-batch-alert" size={17} />}
            {!trader && badge}
            {mobile && <ChevronRight size={18} />}
          </button>
          {trader && (compact ?
            <button className="phone-batch-review" type="button" aria-label="BULK REVIEW" aria-description={label + ' · ' + count} title="Bulk review"
              onClick={() => void reviewBatch(id, sent)}>{badge}</button>
            : <div className="email-batch-actions">
            {canResend && <button type="button" className="button primary" disabled={retrying}
              onClick={() => void reviewBatch(id, true, 'retry-batch')}>RESEND</button>}
            <button type="button" className="button secondary" onClick={() => void reviewBatch(id, sent)}>BULK REVIEW</button>
            {sent && <button type="button" className="button secondary" disabled={retrying}
              onClick={() => void reviewBatch(id, true, 'cancel-batch')}>CANCEL</button>}
          </div>)}
        </div>
        {expanded && members.sort((a,b) => (a.item.batchPosition ?? 0) - (b.item.batchPosition ?? 0)).map(render)}
      </div>;
    });
  }
  const localDrafts = unreadOnly ? [] : [...drafts.current.entries()].filter(([id, d]) => id.startsWith('new:') && d.raw.trim() && !d.savedId);
  const testDrafts = active.filter(item => item.status === 'draft');
  const selectedRow = commercial.rows.find(item => item.id === selectedId);
  const recordActions = reviewing && (selectedRow && selectedRow.status !== 'draft' ? sharedRow(selectedRow, true)
    : saved && saved.status !== 'draft' && queueRecord(saved, true));
  const queueRows = (rows: React.ReactNode) => mobile ? <div className="phone-rows">{rows}</div> : rows;
  const sidebar = (
      <aside className="center-sidebar" hidden={tab === "Intelligence" || reviewing}>
        {buyerCreditAvailable && buyer && <section className="center-credit-indicator" aria-label="Client credit">
          <strong className="center-client-name">{buyer.name.toUpperCase()}</strong>
          <CreditUsage enquiry limit={effectiveCreditLimit(buyer)} used={buyer.exposure} available={availableCredit(buyer)} />
        </section>}
        <section className="center-incoming" aria-label="Incoming enquiries" aria-busy={live && !unreadOnly && commercial.busy}>
          {live && !unreadOnly && <>
            {commercial.error && <div role="alert"><p>{commercial.error}</p><button className="button secondary" onClick={() => void commercial.reload()}>Retry</button></div>}
            {commercial.busy && <p role="status">Loading enquiries…</p>}
          </>}
          {unreadOnly && <div className="enquiry-unread-filter"><span>Unread</span><button className="text-button" onClick={() => setUnreadOnly(false)}>Show all</button></div>}
          <div className="center-incoming-list">
            {unreadOnly && !unlinked.length && <p className="enquiry-unread-filter">No unread enquiries</p>}
            <section className="center-queue-new" aria-label="New enquiries">
              {mobile ? <div className="phone-queue-heading">
                <h3><Inbox size={19} aria-hidden="true"/>New</h3>
                <button type="button" className="icon-button phone-new" aria-label="New enquiry" title="New enquiry"
                  onClick={newEnquiry}><Plus size={21}/></button>
              </div> : <h3>New enquiries</h3>}
              {queueRows(<>
                {localDrafts.map(([id, draft]) => newRow({ kind: 'new', id: id.slice(4) }, draft.fields.vessel || 'New enquiry', draft.fields.buyerText))}
                {newQueue()}
                {testDrafts.map(item => queueRecord(item))}
              </>)}
            </section>
            {!unreadOnly && [false, true].map(postponed => {
              const label = postponed ? 'Postponed enquiries' : 'Sent enquiries';
              const rows = live
                ? sentQueue(postponed)
                : active.filter(item => item.status === (postponed ? 'postponed' : 'sent')).map(item => queueRecord(item));
              if (postponed && !rows.length) return null;
              return <section className="center-queue-confirmed" key={label} aria-label={label}>
                <div className="center-queue-divider" role="separator" aria-label={postponed ? label : 'Incoming and confirmed enquiries'} />
                <h3>{mobile && !postponed ? <><Send size={19} aria-hidden="true"/>Sent</> : label}</h3>
                {queueRows(rows)}
              </section>;
            })}
          </div>
          {live && !unreadOnly && commercial.cursor && <button className="button secondary" disabled={commercial.busy} onClick={() => void commercial.more()}>Load more</button>}
        </section>
      </aside>
  );
  return (
    <div ref={container} className={`enquiry-center${tab === "Intelligence" ? " enquiry-center-intelligence" : ""}`}>
      {batch && liveEnabled && <Suspense fallback={<p role="status">Loading batch...</p>}>
        <EmailBatchDialog key={batch.id} batchId={batch.id} onClose={() => setBatch(null)}
          {...batch.sent ? {owner: actor.id, initialAction: batch.initialAction, onComplete: sentBatchComplete} : {session: batchSession, spcGroups: commercial.spcGroups, editedId: batch.editedId, onComplete: batchComplete}} />
      </Suspense>}
      {decision && <EnquiryDecisionDialog enquiry={decision.enquiry} action={decision.action}
        onClose={() => setDecision(undefined)} onSaved={finishDecision} />}
      {handoff && <FixtureHandoff enquiry={handoff} onClose={() => setHandoff(undefined)} onSaved={() => {
        commercial.remove(handoff.id);
        if (handoff.id === selectedId) clearCancelledSelection();
        setHandoff(undefined);
        void commercial.reload();
      }} />}
      <div className="center-main">
        {reviewing && <MobileHeader key={key} title={currentDraft?.fields.vessel || selectedRow?.vessel || incomingVessels.get(selection.id) || ''}
          back={back} toBatch={!!selection.returnBatchId && currentDraft?.shared?.status !== 'confirmed'} close={onClose} />}
        {(!mobile || review && !detailLoading && !detailError) && <div className="center-tabs" role="tablist" aria-label="Enquiries">
          {(["Enquiry", "Intelligence", "Credit"] as Tab[]).map((item) => (
            <button
              key={item}
              id={`center-tab-${item}`}
              type="button"
              role="tab"
              aria-selected={tab === item}
              aria-controls={`center-panel-${item}`}
              onClick={() => setTab(item)}
            >
              {tabLabels[item]}
            </button>
          ))}
        </div>}
        {mobile && sidebar}
        {detailLoading ? <p role="status">Loading enquiry…</p> : detailError ? <div role="alert"><p>{detailError}</p><button className="button secondary" onClick={() => reloadRecord()}>Retry</button></div> : <Composer
          key={[key, epoch, selection.edit ?? 'view'].join(':')}
          recordActions={recordActions}
          mobile={mobile}
          showEditor={!mobile || review}
          initial={initial()}
          spcGroups={commercial.spcGroups}
          liveRows={commercial.rows}
          incoming={incoming}
          onSplit={id => {
            refreshInbox();
            if (!id) return;
            drafts.current.delete(key);
            if (selectedId) discardDrafts(selectedId);
            clearCancelledSelection();
            setUnreadOnly(false);
            setBatch({ id, sent:false });
            void commercial.reload();
          }}
          tab={tab}
          open={open}
          onOpen={onOpen}
          onChange={remember}
          onNew={newEnquiry}
          operation={selection.edit}
          flushDraft={flushDraft}
          onDecision={openDecision}
          onSaved={item => {
            sharedSaved(item);
            if (selection.edit && item.status === 'confirmed') setSelection({ kind: 'record', id: item.id });
          }}
          onReload={reloadRecord}
        />}
      </div>
      {!mobile && sidebar}
    </div>
  );
}

function Composer({
  mobile, showEditor, recordActions,
  spcGroups,
  liveRows,
  initial,
  incoming, onSplit,
  tab,
  open,
  onOpen,
  onChange,
  onNew,
  operation,
  flushDraft,
  onDecision,
  onSaved,
  onReload,
}: {
  recordActions: React.ReactNode;
  mobile: boolean; showEditor: boolean;
  spcGroups?: SpcGroups;
  liveRows: CommercialEnquirySummary[];
  initial: Draft;
  incoming: IncomingEnquiry | null;
  onSplit: (id?: string) => void;
  tab: Tab;
  open: OpenModal;
  onOpen: OpenWorkspace;
  onChange: (draft: Draft) => void;
  onNew: () => void;
  operation?: EnquiryEdit;
  flushDraft: { current: (() => Promise<boolean>) | null };
  onDecision: (enquiry: CommercialEnquirySummary, action: CommercialEnquiryDecision['action']) => Promise<void>;
  onSaved: (item: CommercialEnquiry) => void;
  onReload: (id?: string) => void;
}) {
  const { state, actor, run, notify } = useDemo();
  const { dataMode, generation } = useTestWorkspace();
  const revision = useRef({ value: "", id: crypto.randomUUID() });
  const buyerCreditAvailable = useBuyerCreditAvailable();
  const { markLinked, items } = useInbox();
  const [multiple, setMultiple] = useState<string>();
  const start = useRef(initial).current;
  const [draft, renderDraft] = useState(initial);
  const currentDraft = useRef(initial);
  const setDraft = useCallback((next: Draft | ((current: Draft) => Draft)) => {
    const updated = typeof next === 'function' ? next(currentDraft.current) : next;
    currentDraft.current = updated;
    renderDraft(updated);
  }, []);
  const [sending, setSending] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveConflict, setSaveConflict] = useState(false);
  const [reloadPrompt, setReloadPrompt] = useState(false);
  const writeInFlight = useRef<Promise<boolean> | null>(null);
  const [newId] = useState(() => initial.pendingSave?.input.id ?? crypto.randomUUID());
  const saveEpoch = useRef(0);
  const saveController = useRef<AbortController | null>(null);
  useEffect(() => () => { saveEpoch.current++; saveController.current?.abort(); }, []);
  const reportRequest = useRef<{ body: string; id: string; pending: boolean } | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const reportEpoch = useRef(0);
  useEffect(() => () => { reportEpoch.current++; }, []);
  const directories = useRef({
    companies: state.companies,
    ports: state.ports,
  });
  directories.current = { companies: state.companies, ports: state.ports };
  const { raw, fields, savedId, rmk, viscosity } = draft;
  const referenceDay = draft.referenceDay ?? reportingDate.format(new Date());
  const validImo = hasEnquiryImo(fields.imo);
  const imoSuggestion = draft.imoSuggestion;
  const imoSource = publicImoSource(imoSuggestion?.sourceUrl);
  const lookupImo = validImo ? fields.imo.trim() : imoSuggestion?.value;
  const imoLookupQuery = [fields.vessel.trim(), lookupImo ? `IMO ${lookupImo}` : 'vessel IMO'].join(' ').trim();
  const hasImoLookup = Boolean(fields.vessel.trim() || lookupImo);
  useEffect(() => {
    onChange(draft);
  }, [draft, onChange]);
  function reparse(current: Draft): Draft {
    if (current.raw === current.parsedRaw) return current;
    const { companies, ports } = directories.current;
    const day = current.referenceDay ?? reportingDate.format(new Date());
    const fields = current.raw.trim() ? parseEnquiry(current.raw, companies, ports, day) : blank();
    const previous = current.original?.fields;
    const changedVessel = Boolean(
      previous?.imo && fields.imo ? fields.imo !== previous.imo
        : previous?.vessel && fields.vessel && fields.vessel.toUpperCase() !== previous.vessel.toUpperCase(),
    );
    return {
      ...current, fields: { ...fields, remarks: changedVessel ? '' : current.fields.remarks },
      parsedRaw: current.raw, referenceDay: day, aiRequest: undefined, imoSuggestion: undefined, manualFields: [], reportedEvidence: undefined,
      original: captureParserSnapshot(current.raw, fields, companies, ports),
      originalRevision: crypto.randomUUID(), parseOrigin: 'initial',
      rmk: fields.rmk, viscosity: fields.vlsfoMaxRemarks,
    };
  }
  function editDraft(change: (current: Draft) => Draft) {
    if (!saveConflict && !currentDraft.current.pendingSave) setSaveError('');
    setDraft(current => ({ ...change(current), editVersion: (current.editVersion ?? 0) + 1 }));
  }
  useEffect(() => {
    if (raw === draft.parsedRaw) return;
    const timer = window.setTimeout(() => setDraft(current => current.raw === raw ? reparse(current) : current), 280);
    return () => window.clearTimeout(timer);
  }, [raw, draft.parsedRaw, setDraft]);
  const pending = raw !== draft.parsedRaw;
  const buyer = state.companies.find((item) => item.id === fields.buyerId);
  const credit = buyer ? availableCredit(buyer) : 0;
  const creditHold = buyer?.creditStatus && buyer.creditStatus !== 'Active';
  const port = state.ports.find((item) => item.id === fields.portId);
  const unmatchedPort = draft.original?.fields.portText || raw.match(/^\s*Port:\s*(.+)$/im)?.[1]?.trim() || "";

  const saved = dataMode === 'test' ? state.enquiries.find(
    (item) => item.id === savedId && item.owner === actor.id,
  ) : undefined;
  const shared = draft.shared;
  const queue = liveRows.find(row => row.id === shared?.id && row.revision === shared.revision)?.queue ?? shared?.queue;
  const status = saveBusy ? 'Saving…' : queue ? deliveryLabel(queue, shared?.outcome)
    : shared?.outcome || shared?.status || saved?.status;
  const finalWrite = draft.pendingSave && draft.pendingSave.input.action !== 'save';
  const trader = canTrade(actor);
  const acceptsDraft = trader && !operation &&
    (dataMode === 'live' ? !shared || shared.status === 'draft' && !shared.outcome : !saved || saved.status === 'draft');
  const acceptsAmendment = trader && shared && (
    operation === 'amend' && !shared.outcome || operation === 'reoffer' && shared.outcome === 'postponed');
  const editable = !sending && !finalWrite && Boolean(acceptsDraft || acceptsAmendment);
  const receipt = incoming ?? (shared?.source.inboxId ? items.find(item => item.id === shared.source.inboxId) : undefined);
  const canSplit = dataMode === 'live' && acceptsDraft && !shared?.batchId && !receipt?.batchId && !queue;
  const request = canSplit ? receipt?.splitRequestId : undefined;
  const showMultiple = canSplit && showEditor && tab === 'Enquiry' && !sending && !aiBusy && !reportBusy &&
    (multiple === 'open' || request && request !== multiple);
  const availablePorts = buyerCreditAvailable ? state.ports : state.ports.filter(place => supplierPortForLocation(place)?.countryCode === 'SG');
  const canonicalPort = port ? supplierPortForLocation(port) : undefined;
  const singapore = dataMode === 'live' && canonicalPort?.countryCode === 'SG';
  const spc = useSpcDestination(singapore && acceptsDraft ? spcGroups : undefined);
  const currentSnapshot = parserFields(fields, buyer?.name || fields.buyerText, port?.name || (buyerCreditAvailable ? unmatchedPort : ''));
  const reviewing = !pending && hasContent(draft);
  const etaReview = reviewEnquiryEta(fields.eta, referenceDay);
  const products = useMemo(() => productsFromFields(fields), [fields]);
  const remarks = enquiryRemarkParts(fields.remarks);
  const terms = remarks.map(part => part.toUpperCase());
  const rmk500 = terms.includes(fuelSpecifications.hsfo);
  const warnings = new Set(acknowledgeEnquiryCautions(fields.warnings, rmk || rmk500, viscosity, !!etaReview.eta)
    .filter(warning => !port || !isPortSelectionWarning(warning)));
  if (dataMode === 'live') warnings.delete('Buyer is not matched. Select an entity or request a new customer.');
  for (const warning of etaReview.warnings) warnings.add(warning);
  if (reviewing) {
    if (!fields.vessel.trim()) warnings.add('Confirm vessel.');
    if (!validImo && !imoSuggestion) warnings.add(fields.imo.trim() ? 'Enter a seven-digit IMO.' : 'IMO is missing.');
    if (!fields.eta.trim()) warnings.add('Add the delivery window.');
    if (!buyerCreditAvailable && !singapore && !fields.warnings.some(isPortSelectionWarning)) warnings.add('Select the delivery port.');
    const missingQuantity = 'Confirm a product and quantity in MT.';
    if (products.length) warnings.delete(missingQuantity);
    else warnings.add(missingQuantity);
  }
  if (viscosity.length > 1) warnings.add('Select one VLSFO viscosity.');
  let validAmounts = true;
  for (const key of fuelKeys) {
    const required = key === 'vlsfo' ? viscosity.length : terms.includes(fuelSpecifications[key]);
    const warning = `Confirm the ${key.toUpperCase()} quantity in MT.`;
    if ((parseProductQuantity(fields[key])?.max ?? Infinity) <= 1_000_000) warnings.delete(warning);
    else if (fields[key].trim() || required) {
      validAmounts = false;
      warnings.add(warning);
    }
  }
  const reviewWarnings = [...warnings];
  const etaWarning = reviewWarnings.find(isDeliveryDateWarning);
  const fingerprint = JSON.stringify([raw, currentSnapshot, rmk, viscosity, dataMode, generation]);
  if (revision.current.value !== fingerprint) revision.current = { value: fingerprint, id: crypto.randomUUID() };
  const sourceRevision = revision.current.id;
  const [correction, setCorrection] = useState<{ version: string; pair: NonNullable<ReturnType<typeof vesselSnippet>> }>();
  const checkVersion = editable && !aiBusy && !pending && dataMode === 'live' && tab === 'Enquiry'
    ? JSON.stringify([actor.id, sourceRevision, draft.editVersion, fields.vessel, fields.imo]) : undefined;
  const { openImo, pasteImo } = useImoHandoff(() => checkVersion, (_, pair) => {
    if (!pair || !checkVersion) { setCorrection(undefined); notify('Check vessel and IMO'); return; }
    setCorrection({ version: checkVersion, pair });
  });
  const proposed = correction && checkVersion === correction.version ? correction.pair : undefined;
  function confirmCorrection(pair: NonNullable<typeof proposed>) {
    editDraft(current => ({ ...current, fields: { ...current.fields, ...pair }, imoSuggestion: undefined,
      manualFields: [...new Set<ParserField>([...(current.manualFields ?? []), 'imo', 'vessel'])] }));
    setCorrection(undefined);
  }
  const peers = dataMode === 'test' ? activeAccountTraders(state, fields.buyerId, actor.id, savedId) : [];
  const outcomes = dataMode === 'test' ? enquiryImoOutcomes(state, fields.imo, savedId) : [];
  const wins = outcomes.filter(item => item.kind === 'fixture').length;
  function hasContent(input: Draft) {
    const { fields, raw } = input;
    return input.rmk || input.viscosity.length > 0 || Boolean(raw.trim() ||
      fields.buyerId || fields.portId || parserFieldKeys.some(key => key !== 'portText' && fields[key].trim()));
  }
  function standard(input: Draft) {
    if (!hasContent(input)) return '';
    const { fields } = input;
    const place = directories.current.ports.find(item => item.id === fields.portId);
    return formatEnquiry({
      ...fields, products: productsFromFields(fields), buyerName: fields.buyerText, portName: place?.name || (buyerCreditAvailable ? input.original?.fields.portText : '') || '',
      rmk: input.rmk, vlsfoMaxRemarks: input.viscosity,
    });
  }
  const formatted = standard(draft);
  const preview = useRef<HTMLTextAreaElement>(null);
  const [copyResult, setCopyResult] = useState("");
  useEffect(() => setCopyResult(""), [formatted]);
  useEffect(() => {
    if (!copyResult) return;
    const timer = setTimeout(() => setCopyResult(""), 2500);
    return () => clearTimeout(timer);
  }, [copyResult]);
  const reportEvidence = JSON.stringify([fingerprint, draft.originalRevision, draft.aiRequest?.id]);
  const reported = draft.reportedEvidence === reportEvidence;
  const complete = Boolean(
    editable && !request && !spc.required && !proposed &&
      !pending &&
      !saveBusy &&
      !saveError &&
      viscosity.length <= 1 &&
      (singapore || buyerCreditAvailable && !operation) &&
      (dataMode === 'live' || buyer) &&
      (dataMode === 'live' ? canonicalPort : port) &&
      fields.vessel.trim() &&
      validImo &&
      etaReview.eta &&
      products.length &&
      validAmounts &&
      stripCommercialDetails(formatted).trim(),
  );
  function update(key: Exclude<ParserField, 'portText'> | 'buyerId' | 'portId', value: string) {
    const protectedKey = key === 'buyerId' ? 'buyerText' : key === 'portId' ? 'portText' : key;
    editDraft(current => {
      const parsed = reparse(current);
      return {
        ...parsed,
        fields: { ...parsed.fields, [key]: value },
        rmk: key === 'remarks' && rmk500 ? false : parsed.rmk,
        imoSuggestion: key === 'vessel' || key === 'imo' ? undefined : parsed.imoSuggestion,
        manualFields: [...new Set<ParserField>([...(parsed.manualFields ?? []), protectedKey])],
      };
    });
  }
  function toggleRemark(term: string) {
    update(
      "remarks",
      (terms.includes(term)
        ? remarks.filter((_, i) => terms[i] !== term)
        : [...remarks, term]
      ).join(" / "),
    );
  }
  function write(pendingWrite: PendingEnquiryWrite): Promise<boolean> {
    if (writeInFlight.current) return writeInFlight.current;
    const { input, version } = pendingWrite;
    const final = input.action !== 'save';
    setSaveError(''); setSaveConflict(false);
    setDraft(current => ({ ...current, pendingSave: pendingWrite }));
    onChange(currentDraft.current);
    const epoch = ++saveEpoch.current;
    const controller = new AbortController();
    saveController.current = controller;
    setSaveBusy(true);
    if (final) setSending(true);
    const flight = (async () => {
      try {
        const { item } = await commercialEnquiryApi.mutate(actor.id, input, controller.signal);
        if (epoch !== saveEpoch.current || controller.signal.aborted) return false;
        setDraft(current => ({ ...current, shared: item, savedId: item.id,
          pendingSave: undefined, savedVersion: version }));
        onChange(currentDraft.current);
        onSaved(item);
        if (final) {
          notify(item.queue ? deliveryLabel(item.queue) + '.' : 'Enquiry confirmed.');
        }
        return true;
      } catch (failure) {
        if (epoch !== saveEpoch.current || controller.signal.aborted) return false;
        const status = failure && typeof failure === 'object' && 'status' in failure ? Number(failure.status) : 0;
        if (status >= 400 && status < 500) setDraft(current => ({ ...current, pendingSave: undefined }));
        setSaveError(failure instanceof Error ? failure.message : 'Enquiry could not be saved. Try again.');
        setSaveConflict(status === 409);
        return false;
      } finally {
        if (epoch === saveEpoch.current && !controller.signal.aborted) {
          writeInFlight.current = null;
          setSaveBusy(false);
          setSending(false);
        }
      }
    })();
    writeInFlight.current = flight;
    return flight;
  }

  function saveLive(input: Draft, action: CommercialEnquiryMutation['action']) {
    const { fields, raw, shared } = input;
    const source = shared?.source ?? input.source ?? {
      rawText: raw, parsed: input.original ?? null, parserVersion: PARSER_VERSION, inboxId: incoming?.id ?? null,
    };
    const place = directories.current.ports.find(item => item.id === fields.portId);
    return write({ version: input.editVersion ?? 0, input: {
      action, dataMode: 'live', requestId: crypto.randomUUID(), id: shared?.id ?? newId,
      expectedRevision: shared?.revision ?? 0, source, workingText: raw,
      ...(action === 'confirm' && spc.confirm),
      reviewed: { vessel: fields.vessel.trim(), imo: fields.imo.trim(), eta: fields.eta.trim(),
        portId: (place && supplierPortForLocation(place)?.id) || null, buyerText: fields.buyerText.trim() || null,
        buyerId: null, products: productsFromFields(fields), remarks: fields.remarks, rmk: input.rmk,
        viscosity: input.viscosity, formattedText: standard(input), warnings: fields.warnings },
    } });
  }

  function saveTest(input: Draft, submit = false) {
    const { fields, raw, savedId } = input;
    const id = savedId || uid("enquiry");
    const products = productsFromFields(fields);
    const safeFormat = stripCommercialDetails(standard(input));
    const enquiry: Enquiry = {
      ...(saved || {}),
      id, owner: actor.id, buyerId: fields.buyerId, portId: fields.portId,
      vessel: fields.vessel.trim(), imo: fields.imo.trim(), eta: fields.eta.trim(),
      grade: products.map(product => product.grade).join(" / "),
      quantity: singleQuantity(products),
      price: 0, margin: 0, products, remarks: stripCommercialDetails(fields.remarks),
      rmk: input.rmk, vlsfoMaxRemarks: input.viscosity, rawText: raw, formattedText: safeFormat,
      status: "draft", createdAt: saved?.createdAt || new Date().toISOString(),
      complianceChecked: false, creditChecked: false, creditConfirmations: [],
    };
    if (!run({ type: "save-enquiry", enquiry })) return false;
    setDraft(current => ({ ...current, savedId: id, savedVersion: input.editVersion ?? 0 }));
    onChange(currentDraft.current);
    if (incoming) markLinked(incoming.id, id);
    if (submit) run({ type: "confirm-enquiry", id }, "Enquiry confirmed.");
    return true;
  }

  async function saveDraft(force = false): Promise<boolean> {
    if (!acceptsDraft) return !sending;
    if (writeInFlight.current && !await writeInFlight.current) return false;
    if (saveConflict) return false;
    let current = currentDraft.current;
    if (current.pendingSave?.input.action === 'save') {
      if (!await write(current.pendingSave)) return false;
      current = currentDraft.current;
    }
    if (current.pendingSave) return true; // Retry an outbound submission only on explicit action.
    if (!force && ((current.editVersion ?? 0) === (current.savedVersion ?? 0) || (!current.savedId && !hasContent(current)))) return true;
    const parsed = reparse(current);
    setDraft(parsed);
    return dataMode === 'live' ? saveLive(parsed, 'save') : saveTest(parsed);
  }

  useEffect(() => {
    if (!acceptsDraft || pending || saveBusy || saveError || draft.pendingSave ||
      (draft.editVersion ?? 0) === (draft.savedVersion ?? 0)) return;
    const timer = window.setTimeout(() => void saveDraft(), 850);
    return () => window.clearTimeout(timer);
  }, [draft.editVersion, draft.savedVersion, draft.pendingSave, pending, acceptsDraft, saveBusy, saveError]);
  useEffect(() => {
    const flush = () => saveDraft();
    flushDraft.current = flush;
    return () => { if (flushDraft.current === flush) flushDraft.current = null; };
  });

  function clear() {
    spc.clear();
    if (mobile) {
      const source = preview.current?.closest('.center-parser-column')?.querySelector('details');
      if (source) source.open = true;
    }
    editDraft(current => ({ ...current, ...empty(), savedId: current.savedId,
      aiRequest: undefined, imoSuggestion: undefined, original: undefined, originalRevision: undefined, manualFields: [], reportedEvidence: undefined }));
  }

  async function cancelDraft() {
    if (!acceptsDraft || finalWrite) return;
    if (!await saveDraft(!currentDraft.current.savedId)) return;
    const item = currentDraft.current.shared;
    if (item) await onDecision(item, 'cancel');
    else if (currentDraft.current.savedId && run({ type: 'cancel-enquiry', id: currentDraft.current.savedId }, 'Enquiry cancelled.')) {
      onNew();
    }
  }

  function confirm() {
    if (!complete) return;
    if (dataMode === 'live') void saveLive(currentDraft.current, operation ?? 'confirm');
    else saveTest(currentDraft.current, true);
  }
  async function copy(button: HTMLButtonElement) {
    const text = uppercaseText(stripCommercialDetails(formatted));
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      if (!button.isConnected) return;
      // Outside the open dialog the page is inert, so select the safe text inside it.
      const field = document.createElement("textarea");
      field.readOnly = true;
      field.value = text;
      field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
      button.after(field);
      try {
        field.focus({ preventScroll: true });
        field.select();
        field.setSelectionRange(0, text.length);
        copied = document.execCommand("copy");
      } catch {
        // A browser can deny both clipboard paths.
      } finally {
        field.remove();
        button.focus({ preventScroll: true });
      }
    }
    // Leave safe text selected for the native Copy menu if both methods fail.
    if (!copied && preview.current?.value === text) {
      preview.current.focus({ preventScroll: true });
      preview.current.select();
    }
    setCopyResult(copied ? "Copied." : "Copy unavailable.");
  }
  function applySuggestions(items: ParserSuggestion[], warnings: string[], requestId: string) {
    if (!editable || pending) return;
    const proposed = { ...currentSnapshot };
    const allowed: ParserSuggestion[] = [];
    let proposedImo;
    for (const item of items) {
      const { field, value } = item;
      if (draft.manualFields?.includes(field) || (field === 'buyerText' && !buyerCreditAvailable)) continue;
      if (field === 'imo') {
        if (!validImo && hasEnquiryImo(value)) proposedImo = item;
      } else {
        proposed[field] = field === 'portText' ? normalizeSuggestedPort(value) : value;
        allowed.push(item);
      }
    }
    const text = [`Vessel: ${proposed.vessel}`, `IMO: ${proposed.imo}`, `Buyer: ${proposed.buyerText}`, `Port: ${proposed.portText}`, `ETA: ${proposed.eta}`,
      ...productsFromFields(proposed).map(product => `${product.grade}: ${product.quantityText} MT`)].join('\n');
    const checked = parseEnquiry(text, state.companies, availablePorts);
    const next = { ...fields };
    let applied = 0;
    for (const item of allowed) {
      if (item.field === 'portText') {
        if (!checked.portId || checked.portId === fields.portId) continue;
        if (!buyerCreditAvailable && (port || parseEnquiry(normalizeSuggestedPort(raw), [], state.ports).portId !== checked.portId)) continue;
        next.portId = checked.portId;
      } else if (item.field === 'buyerText') { next.buyerText = proposed.buyerText; next.buyerId = checked.buyerId; }
      else { const value = checked[item.field]; if (!value && proposed[item.field]) continue; next[item.field] = value; }
      applied++;
    }
    const imoSuggestion = proposedImo && next.vessel && (!proposedImo.vessel ||
      proposedImo.vessel.trim().toUpperCase() === next.vessel.trim().toUpperCase()) ? proposedImo : undefined;
    if (!applied && !imoSuggestion) { notify('No applicable changes.'); return; }
    // AI changes to structured fields do not resolve cautions present in the original message.
    const sourceCautions = (draft.original?.warnings ?? fields.warnings).filter(warning => /^WARNING:/i.test(warning.trim()));
    next.warnings = [...new Set([...sourceCautions, ...checked.warnings, ...warnings])];
    editDraft(current => ({ ...current, fields: next, imoSuggestion, aiRequest: { id: requestId, raw } }));
    if (applied) notify('AI FIX applied.');
  }
  async function report() {
    if (reported || reportRequest.current?.pending || aiBusy || pending ||
      !raw.trim() || !draft.original || !draft.originalRevision || dataMode === 'test' && !generation) return;
    const payload: Omit<ParserReportInput, 'requestId'> = { rawText: raw, sourceRevision, parserVersion: PARSER_VERSION,
      parsed: draft.original.fields, corrected: currentSnapshot,
      capture: { original: draft.original, originalRevision: draft.originalRevision, parseOrigin: draft.parseOrigin ?? 'initial',
        submitted: { fields: currentSnapshot, standardText: formatted, warnings: reviewWarnings, rmk, viscosity: [...viscosity] } },
      notes: '', dataMode, ...(dataMode === 'test' ? { generation } : {}),
      ...(draft.aiRequest?.raw === raw ? { aiRequestId: draft.aiRequest.id } : {}) };
    const run = reportEpoch.current;
    const body = JSON.stringify(payload);
    if (reportRequest.current?.body !== body) reportRequest.current = { body, id: crypto.randomUUID(), pending: false };
    const request = reportRequest.current;
    request.pending = true;
    setReportBusy(true);
    try {
      const receipt = await parserApi.report({ ...payload, requestId: request.id });
      if (typeof receipt?.id !== 'string' || !receipt.id || !Number.isFinite(Date.parse(receipt.createdAt))) {
        throw new Error('Parser report could not be confirmed. Try again.');
      }
      if (run === reportEpoch.current) setDraft(current => ({ ...current, reportedEvidence: reportEvidence }));
    } catch (error) { if (run === reportEpoch.current) notify(error instanceof Error ? error.message : 'Parser report could not be submitted.', true); }
    finally { request.pending = false; if (run === reportEpoch.current) setReportBusy(false); }
  }

  const clearButton = <button type="button" className="ui-button ui-button--secondary" disabled={!editable || !hasContent(draft)} onClick={clear}>
    {mobile && <Eraser size={17}/>}CLEAR
  </button>;
  const canCancel = acceptsDraft && !finalWrite && (incoming || shared || saved || hasContent(draft));
  const draftActions = (!mobile || canCancel) && (
    <div className="center-draft-actions">
      {!mobile && clearButton}
      {canCancel &&
        <button className="ui-button ui-button--secondary phone-cancel" type="button" disabled={sending} onClick={() => void cancelDraft()}>{mobile && <Ban size={17}/>}CANCEL ENQUIRY</button>}
    </div>
  );
  const buyerField = (
    <div className="enquiry-buyer-field">
      <Field label="Buyer">
        {dataMode === 'live' || !buyerCreditAvailable ? <input disabled={!buyerCreditAvailable}
          className={buyerCreditAvailable ? undefined : 'enquiry-release-field'} value={buyerCreditAvailable ? fields.buyerText : ECO_2_RELEASE_NOTICE}
          maxLength={500} onChange={event => update('buyerText', event.target.value)} /> : <SearchableSelect
          key={`buyer:${draft.parsedRaw}`}
          label="Buyer"
          value={fields.buyerId}
          disabled={!editable || pending}
          unmatched={fields.buyerText.toUpperCase()}
          placeholder="Search buyer"
          options={state.companies.map((company) => ({
            value: company.id,
            label: company.name.toUpperCase(),
            keywords: [company.customerId, ...company.aliases].filter(Boolean).join(" "),
          }))}
          onChange={(value) => update("buyerId", value)}
        />}
      </Field>
    </div>
  );
  const original = (
    <textarea
      id="center-raw"
      className="center-parser"
      aria-label="Raw enquiry"
      placeholder="Paste enquiry"
      value={raw}
      disabled={!editable}
      maxLength={20000}
      onChange={(event) => {
        const value = event.target.value;
        editDraft(current => ({ ...current, raw: value, manualFields: [] }));
      }}
    />
  );
  const multipleButton = canSplit && <button type="button" className="ui-button ui-button--secondary"
    disabled={!editable || pending || !raw.trim() || aiBusy || reportBusy} onClick={() => setMultiple('open')}>
    MULTIPLE{request && receipt?.splitCount ? ' (' + receipt.splitCount + ')' : ''}
  </button>;
  const commands = (
    <div className="center-command-bar">
      <ParserFixPanel rawText={raw} current={currentSnapshot} sourceRevision={sourceRevision}
        disabled={!editable || pending} onApply={applySuggestions} onBusyChange={setAiBusy}
        onReceipt={attempt => setDraft(current => current.raw === attempt.raw ? { ...current, aiRequest: attempt } : current)} />
      <button
        className="button secondary"
        disabled={!raw.trim() || pending || reportBusy || reported || aiBusy} onClick={() => void report()}
      >
        <Flag size={15} />
        {reported ? 'REPORTED' : reportBusy ? 'REPORTING…' : 'REPORT'}
      </button>
      <button
        className="button primary"
        disabled={!complete || aiBusy}
        onClick={confirm}
      >
        <Check size={15} />
        {operation === 'amend' ? 'SEND AMENDMENT' : operation === 'reoffer' ? 'SEND REOFFER' : singapore ? 'Send to ' + spc.label : 'Confirm'}
      </button>
    </div>
  );
  const remarkInput = (
    <textarea
      aria-label={mobile ? "Remarks" : undefined}
      rows={3}
      className={fields.remarks.trim() ? 'enquiry-remarks-present' : undefined}
      value={fields.remarks}
      onChange={(event) => update("remarks", event.target.value)}
    />
  );
  const remarkButtons = (
    <div className="enquiry-terms">
      {[...enquiryViscosities, ...specialEnquiryRemarks].map(term => {
        const spec = (enquiryViscosities as readonly string[]).includes(term);
        const pressed = (spec ? viscosity : terms).includes(term);
        if (term === '80cst max' && !pressed) return null;
        return <button key={term} type="button" aria-pressed={pressed} onClick={() => {
          if (spec) editDraft(current => ({ ...current, viscosity: pressed && viscosity.length === 1 ? [] : [term] }));
          else toggleRemark(term);
        }}>{term === "BIMCO TERMS" ? "BIMCO" : term}</button>;
      })}
    </div>
  );
  return (
    <>
      <section
        role="tabpanel"
        id="center-panel-Enquiry"
        aria-labelledby="center-tab-Enquiry"
        hidden={tab !== "Enquiry" || !showEditor}
      >
        {showMultiple && <Suspense fallback={<p role="status">Loading...</p>}>
          <MultipleDialog key={request || 'manual'} raw={raw} expected={receipt?.splitCount} request={request}
            edited={!!(draft.manualFields?.length || draft.aiRequest || draft.rmk || draft.viscosity.length ||
              receipt && receipt.rawText !== raw)}
            save={async () => await saveDraft(!currentDraft.current.savedId) ? currentDraft.current.shared : undefined}
            close={() => setMultiple(request)} complete={id => { setMultiple(request); onSplit(id); }} />
        </Suspense>}
        <div className="center-editor-grid">
          <div className="center-parser-column">
            {!mobile && <div className="center-parser-actions">
              <button type="button" className="ui-button ui-button--secondary" disabled={sending} onClick={onNew}>NEW ENQUIRY</button>
              {multipleButton}
              {draftActions}
            </div>}
            {mobile && <div className="center-format-heading">
              <label htmlFor="center-raw">Original enquiry</label>
              {multipleButton}
              {acceptsDraft && clearButton}
            </div>}
            {original}
            <div className="center-format-heading">
              <label htmlFor="center-standard">Standard format</label>
              <button
                className="enquiry-icon"
                aria-label="Copy standard format"
                disabled={!formatted || pending}
                type="button"
                onClick={event => void copy(event.currentTarget)}
              >
                <Copy size={14} />
              </button>
              {copyResult && <span role="status">{copyResult}</span>}
            </div>
            <textarea
              ref={preview}
              id="center-standard"
              rows={3}
              className="center-standard"
              value={formatted}
              readOnly
              disabled={pending}
            />
            {spc.picker(!editable || saveBusy || pending)}
            {!mobile && commands}
            <section className="enquiry-reminders" aria-label="Overview">
              <h3>Overview</h3>
              {reviewWarnings.length > 0 && (
                <div className="enquiry-review">
                  <ul>
                    {reviewWarnings.map((warning) => (
                      <li key={warning} id={warning === etaWarning ? 'eta-warning' : undefined}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
              {status && status !== 'draft' && status !== 'sent' && (
                <div role="status">{saved ? <Status value={status} /> : status}</div>
              )}
              {saveError && <div className="enquiry-format-error" role="alert">
                <p>{saveError}</p>
                {!saveConflict && <button className="button secondary" onClick={() => {
                  const job = currentDraft.current.pendingSave;
                  if (job) void write(job);
                  else if (acceptsDraft) void saveDraft();
                  else setSaveError('');
                }}>Retry</button>}
                {saveConflict && !reloadPrompt && <button className="button secondary" onClick={() => setReloadPrompt(true)}>Load latest</button>}
                {reloadPrompt && <><p>Discard these unsaved changes?</p><div className="enquiry-terms">
                  <button className="button secondary" onClick={() => setReloadPrompt(false)}>Keep editing</button>
                  <button className="button secondary" onClick={() => onReload(shared?.id ?? newId)}>Discard and load latest</button>
                </div></>}
              </div>}
              {buyerCreditAvailable && buyer && (buyer.status !== "approved" || creditHold || credit < 0 || buyer.overdue > 0) && <section className="center-enquiry-alerts" aria-label="Credit alerts">
                {buyer.status !== "approved" && <p>Buyer awaiting credit approval.</p>}
                {creditHold && <p className="is-critical">Credit status: {buyer.creditStatus}. Credit approval required before STEM.</p>}
                {credit < 0 && <p className="is-critical">Insufficient credit · Shortfall {money(-credit)}.</p>}
                {buyer.overdue > 0 && <p>Overdue payment: {money(buyer.overdue)}.</p>}
                <button className="text-button" type="button" onClick={() => open({ type: "credit", companyId: buyer.id, enquiryId: saved?.buyerId === buyer.id ? saved.id : undefined })}>Credit request</button>
              </section>}
              {dataMode === 'live' && !pending && validImo && (
                <EnquiryVesselHistory
                  key={JSON.stringify([actor.id, fields.imo, fields.vessel, products])}
                  imo={fields.imo.trim()} vessel={fields.vessel.trim()}
                  products={validAmounts ? products : undefined}
                />
              )}
              {peers.length > 0 && (
                <section
                  className="center-account-notice"
                  aria-label="Account activity"
                >
                  {peers.map((peer) => {
                    const relations = validImo ? [...new Set(peer.enquiries
                      .filter(enquiry => hasEnquiryImo(enquiry.imo))
                      .map(enquiry => fields.imo.trim() === enquiry.imo.trim() ? 'SAME VESSEL' : 'DIFFERENT VESSEL'))] : [];
                    return (
                      <p key={peer.trader.id}>
                        <strong>
                          {peer.trader.name.toUpperCase()} ALSO HAS AN ENQUIRY FOR{" "}
                          {peer.sameAccount
                            ? "THIS ACCOUNT"
                            : "THIS ACCOUNT GROUP"}
                          . PLEASE DOUBLE CHECK.
                        </strong>
                        {relations.length > 0 && (
                          <span>{relations.join(" / ")}</span>
                        )}
                      </p>
                    );
                  })}
                </section>
              )}
              {outcomes.length > 0 && (
                <section
                  className="center-history-compact"
                  aria-label="Win and loss record"
                >
                  <header>
                    <strong>Win / loss record</strong>
                    <span>
                      {wins} Win · {outcomes.length - wins} Lost
                    </span>
                  </header>
                  {outcomes
                    .map((outcome) => (
                      <details key={outcome.id}>
                        <summary>
                          <time>{date(outcome.bookedAt)}</time>
                          <strong>
                            {outcome.kind === "fixture" ? "Win" : "Lost"}
                          </strong>
                          <span>
                            {
                              state.ports.find(
                                (port) => port.id === outcome.portId,
                              )?.name
                            }
                          </span>
                          <span>{outcomeQuantityText(outcome)} MT</span>
                        </summary>
                        <div>
                          {outcome.reason && <p>{outcome.reason}</p>}
                          {outcome.groupNote && (
                            <p>Group note: {outcome.groupNote}</p>
                          )}
                          {getOutcomePrivateNote(state, outcome.id, actor.id) && (
                            <p>
                              Private note:{" "}
                              {getOutcomePrivateNote(state, outcome.id, actor.id)}
                            </p>
                          )}
                          {outcome.kind === "fixture" && (isPendingOutcome(outcome)
                            ? outcome.stemProducts?.map(product => <p key={product.grade}>
                                {product.grade} · {productSupplierName(outcome, product).toUpperCase() || "—"} · Buy price{" "}
                                {money(product.buyPrice)}
                              </p>)
                            : <p>Price {money(outcome.price)} · Margin {money(outcome.margin)}</p>)}
                        </div>
                      </details>
                    ))}
                </section>
              )}
            </section>
          </div>
          <div className="center-details-column">
            <fieldset
              className="enquiry-fields"
              disabled={!editable || pending}
            >
              {(!mobile || buyerCreditAvailable) && buyerField}
              {dataMode === 'test' && !buyer && fields.buyerText && <div className="enquiry-unmatched">Buyer not found</div>}
              <div className="center-detail-grid">
                <Field label="Vessel">
                  <input
                    value={fields.vessel}
                    onPaste={event => pasteImo(event, 'single')}
                    onChange={(event) => update("vessel", event.target.value)}
                  />
                </Field>
                <div className="enquiry-imo-row">
                  <Field label="IMO">
                    <input
                      value={fields.imo}
                      onPaste={event => pasteImo(event, 'single')}
                      inputMode="numeric"
                      aria-invalid={editable && Boolean(fields.imo.trim()) && !validImo}
                      onChange={(event) => update("imo", event.target.value)}
                    />
                  </Field>
                  {hasImoLookup && !pending ? <a className="button secondary" onClick={event => openImo(event, 'single')} href={`https://www.google.com/search?q=${encodeURIComponent(imoLookupQuery)}`} target="_blank" rel="noopener noreferrer" aria-label="CHECK IMO">{!mobile && "CHECK IMO"}<ArrowUpRight size={15} aria-hidden="true" /></a> : <button className="button secondary" type="button" disabled aria-label="CHECK IMO">{!mobile && "CHECK IMO"}<ArrowUpRight size={15} aria-hidden="true" /></button>}
                </div>
                {proposed && <div className="enquiry-imo-review" role="status">
                  <strong>Please double-check</strong>
                  <span>{fields.vessel || '—'} ({fields.imo || '—'}) → {proposed.vessel} ({proposed.imo})</span>
                  <button type="button" className="ui-button ui-button--secondary" onClick={() => confirmCorrection(proposed)}>Confirm</button>
                  <button type="button" className="ui-button" onClick={() => setCorrection(undefined)}>Dismiss</button>
                </div>}
                {!proposed && imoSuggestion && editable && <div className="enquiry-imo-review" role="status">
                  <span>PLEASE DOUBLE-CHECK IMO {imoSuggestion.value}.</span>
                  {imoSource && <a href={imoSource} target="_blank" rel="noopener noreferrer">SOURCE<ArrowUpRight size={14} aria-hidden="true" /></a>}
                  <button type="button" className="ui-button ui-button--secondary" disabled={pending || aiBusy}
                    onClick={() => update('imo', imoSuggestion.value)}>CONFIRM IMO</button>
                </div>}
                <Field label="Port">
                  <SearchableSelect
                    key={`port:${draft.parsedRaw}`}
                    label="Port"
                    value={fields.portId}
                    disabled={!editable || pending}
                    placeholder="Search port"
                    acceptSingleMatch
                    unmatched={port?.name || unmatchedPort}
                    options={availablePorts.map((port) => ({
                      value: port.id,
                      label: port.name,
                      keywords: `${port.code} ${port.country}`,
                    }))}
                    onChange={(value) => update("portId", value)}
                  />
                  {buyerCreditAvailable && !port && unmatchedPort && <span className="enquiry-unmatched">Port not found · <button className="text-button" type="button" onClick={() => onOpen("ports", { returnTo: "enquiry" })}>Countries & Ports</button></span>}
                </Field>
                <EnquiryEtaField day={referenceDay} eta={etaReview.eta} mobile={mobile} editable={editable && !pending}
                  change={value => update('eta', value)}>
                  <Field label="ETA">
                    <EnquiryEtaInput value={fields.eta} referenceDay={referenceDay} review={etaReview}
                      invalid={!!etaWarning} describedBy={etaWarning ? 'eta-warning' : undefined}
                      onChange={value => update("eta", value)} />
                  </Field>
                </EnquiryEtaField>
              </div>
              <div className="enquiry-fuels">
                {fuelKeys.map((grade) => (
                  <Field key={grade} label={grade.toUpperCase() + (mobile ? ' (MT)' : '')}>
                    <div className="quantity-field">
                      <input
                        aria-label={grade.toUpperCase()}
                        value={fields[grade]}
                        placeholder="—"
                        onChange={(event) => update(grade, event.target.value)}
                      />
                      {!mobile && <span aria-hidden="true">MT</span>}
                    </div>
                  </Field>
                ))}
              </div>
              {!mobile && <Field label="Remarks">{remarkInput}</Field>}
              {remarkButtons}
              {mobile && <MobileRemarks expanded={Boolean(start.fields.remarks)}>{remarkInput}</MobileRemarks>}
            </fieldset>
          </div>
          {mobile && showEditor && !operation && (acceptsDraft ? draftActions : recordActions)}
        </div>
        {mobile && commands}
      </section>
      <section
        role="tabpanel"
        id="center-panel-Intelligence"
        aria-labelledby="center-tab-Intelligence"
        hidden={tab !== "Intelligence"}
        className="center-intelligence-panel"
      >
        {showEditor && port ? (
          <KnowledgePanel key={port.id} target={{ kind: "port", id: port.id }} open={open}
            onOpenSupplier={(portId, supplierId) => onOpen("suppliers", { portId, supplierId })} fixedLayout />
        ) : <p>Select a port in Enquiries.</p>}
      </section>
      <section
        role="tabpanel"
        id="center-panel-Credit"
        aria-labelledby="center-tab-Credit"
        hidden={tab !== "Credit"}
        className="center-buyer-profile-panel"
      >
        {!buyerCreditAvailable ? <ReleaseNotice /> : buyer ? <BuyerProfile key={`${actor.id}:${buyer.id}`} buyer={buyer} open={open} enquiryId={saved?.buyerId === buyer.id ? saved.id : undefined} /> : <p>Select a buyer in Enquiries.</p>}
      </section>
    </>
  );
}
