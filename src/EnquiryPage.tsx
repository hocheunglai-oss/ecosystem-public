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
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useCommercialEnquiries } from './useCommercialEnquiries';
import { FixtureHandoff, PendingFixtureCancellation } from './FixtureDialogs';
import type { FixtureAssignment } from '../shared/fixtureWorkflow';
import { EnquiryDecisionDialog } from './EnquiryDecisionDialog';
import type { CommercialEnquiry, CommercialEnquiryDecision, CommercialEnquiryMutation, CommercialEnquirySummary } from '../shared/commercialEnquiries';
import { supplierPortForLocation } from '../shared/supplierPorts';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Flag, Check, ArrowUpRight } from "lucide-react";
import { useDemo } from "./store";
import { useInbox, type IncomingEnquiry } from "./inbox";
import { productSupplierName } from "./lib/fixtureSuppliers";
import { uppercaseText } from "./lib/uppercase";
import { reportingDate } from './lib/reportingDate';
import {
  activeAccountTraders,
  canTrade,
  availableCredit,
  enquiryImoHistory,
  outcomeQuantityText,
  isPendingOutcome,
  getOutcomePrivateNote,
  parseProductQuantity,
  uid,
  type Enquiry,
} from "./lib/model";
import {
  acknowledgeEnquiryCautions,
  compareEnquiryPreview,
  enquiryViscosities,
  enquiryVesselName,
  formatEnquiry,
  isDeliveryDateWarning,
  parseEnquiry,
  productsFromFields,
  retainEnquiryEtaYears,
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

type Tab = "Enquiry" | "Intelligence" | "Credit";
const tabLabels: Record<Tab, string> = {
  Enquiry: "Enquiries",
  Intelligence: "Ports & Suppliers",
  Credit: "Buyers and Credit",
};
type EnquiryEdit = 'amend' | 'reoffer';
type Selection = { kind: "new" | "incoming" | "record"; id: string; edit?: EnquiryEdit };
type PendingEnquiryWrite = { input: CommercialEnquiryMutation; version: number };
type Draft = {
  raw: string;
  parsedRaw: string;
  fields: ParsedEnquiry;
  savedId: string;
  preview: string | null;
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
  preview: null,
  rmk: false,
  viscosity: [],
});
const incomingBuyer = (item: IncomingEnquiry) =>
  item.rawText.match(/^Buyer:\s*(.+)$/im)?.[1];

function sentEnquiryText(fields: Omit<Parameters<typeof formatEnquiry>[0], 'buyerName'>) {
  const text = formatEnquiry({ ...fields, buyerName: '' });
  return text.includes('[CONFIRM ') ? fields.vessel : text.replace(/\*([^*]+)\*/g, '$1');
}

function QueueSummary({ vessel, context, status, stamp, unread }: { vessel: string; context?: string; status?: string; stamp?: string; unread?: boolean }) {
  const updated = stamp && date(stamp);
  return <span className="center-queue-summary" title={[vessel, context, status, updated].filter(Boolean).join(' · ')}>
    <strong>{vessel}</strong>
    {context && <> <span className="center-queue-context">{context}</span></>}
    {status && <> <span className="center-queue-status">{status}</span></>}
    {updated && <> <time dateTime={stamp}>{updated}{unread && <i aria-label="Unread" />}</time></>}
  </span>;
}

export default function EnquiryPage({ open, onOpen, context }: { open: OpenModal; onOpen: OpenWorkspace; context?: WorkspaceNavigationContext }) {
  const { realUser, preview } = useAccess();
  const { dataMode, generation } = useTestWorkspace();
  const accessScope = JSON.stringify([realUser?.id, realUser?.isAdmin, realUser?.isSpcTrader,
    realUser?.isManager, realUser?.isActive, realUser?.activated, realUser?.officeId]);
  return <EnquiryWorkspace key={`${accessScope}:${dataMode}:${generation}:${JSON.stringify(preview)}`} open={open} onOpen={onOpen} context={context} />;
}

function EnquiryWorkspace({ open, onOpen, context }: { open: OpenModal; onOpen: OpenWorkspace; context?: WorkspaceNavigationContext }) {
  const { state, actor, run, notify } = useDemo();
  const { realUser, preview } = useAccess();
  const { dataMode } = useTestWorkspace();
  const live = dataMode === 'live';
  const liveEnabled = live && !preview && Boolean(realUser?.isActive && realUser.activated);
  const commercial = useCommercialEnquiries(actor.id, liveEnabled);
  const [retrying, setRetrying] = useState(false);
  const [decision, setDecision] = useState<{ enquiry: CommercialEnquirySummary; action: CommercialEnquiryDecision['action'] }>();
  const [handoff, setHandoff] = useState<CommercialEnquirySummary>();
  const [pendingCancellation, setPendingCancellation] = useState<{ enquiry: CommercialEnquirySummary; fixture: FixtureAssignment }>();
  const [assignments, setAssignments] = useState<Record<string, FixtureAssignment>>({});
  const [remote, setRemote] = useState<{ key: string; item: CommercialEnquiry | null } | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailReload, setDetailReload] = useState(0);
  const [linked, setLinked] = useState<Record<string, string>>({});
  const buyerCreditAvailable = useBuyerCreditAvailable();
  const { items, selected, select, clearSelection } = useInbox();
  const incomingVessels = useMemo(() => new Map(items.map(item => [item.id, enquiryVesselName(item.rawText)])), [items]);
  const [selection, setSelection] = useState<Selection>(
    selected
      ? { kind: "incoming", id: selected.id }
      : { kind: "new", id: "initial" },
  );
  const [tab, setTab] = useState<Tab>("Enquiry");
  const [unreadOnly, setUnreadOnly] = useState(Boolean(context?.unreadOnly));
  const [buyerId, setBuyerId] = useState("");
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
  const buyer = state.companies.find((item) => item.id === buyerId);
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
  }, [actor.id, key, selection.edit, needsDetail, detailReload]);
  useEffect(() => {
    if (selected && (selection.kind !== 'incoming' || selection.id !== selected.id)) {
      void navigate({ kind: 'incoming', id: selected.id });
    }
  }, [selected?.id]);
  useEffect(() => {
    setUnreadOnly(Boolean(context?.unreadOnly));
    if (context?.enquiryId && (liveEnabled || state.enquiries.some(item => item.id === context.enquiryId && item.owner === actor.id))) {
      void navigate({ kind: 'record', id: context.enquiryId });
    }
  }, [context, actor.id]);
  const remember = useCallback(
    (draft: Draft) => {
      drafts.current.set(key, draft);
      setBuyerId(draft.fields.buyerId);
      refreshDrafts((value) => value + 1);
    },
    [key],
  );
  function initial(): Draft {
    const cached = drafts.current.get(key);
    const shared = live && remote?.key === key ? remote.item : null;
    if (cached && (!shared || cached.shared?.revision === shared.revision || cached.pendingSave || cached.editVersion !== cached.savedVersion) && !selection.edit) return cached;
    if (shared) {
      const workingText = shared.workingText ?? shared.source.rawText;
      const referenceDay = reportingDate.format(new Date(shared.createdAt));
      const fields = parseEnquiry(workingText, [], state.ports, referenceDay);
      const captured = shared.source.parsed;
      const originalCapture = workingText === shared.source.rawText ? captured : null;
      const original = originalCapture ?? captureParserSnapshot(workingText, fields, [], state.ports);
      const { eta, warnings, preview } = reviewSavedEnquiryEta(shared, fields.eta);
      Object.assign(fields, { vessel: shared.reviewed.vessel, imo: shared.reviewed.imo, buyerId: '',
        buyerText: shared.reviewed.buyerText ?? '', portId: shared.reviewed.portId ?? '', eta,
        hsfo: '', vlsfo: '', lsmgo: '', remarks: shared.reviewed.remarks, warnings });
      for (const product of shared.reviewed.products) fields[product.grade.toLowerCase() as 'hsfo' | 'vlsfo' | 'lsmgo'] = product.quantityText;
      const savedPort = state.ports.find(item => item.id === fields.portId);
      const savedFields = parserFields({ ...fields, eta: shared.reviewed.eta }, fields.buyerText, savedPort?.name ?? original.fields.portText);
      // An edited source can still have fields from its original automatic parse.
      // Protect values that differ from both the receipt and working-text parses.
      const fieldValue = (value: string) => value.trim().toUpperCase();
      const manualFields = parserFieldKeys.filter(field => {
        const savedValue = fieldValue(savedFields[field]);
        return savedValue !== fieldValue(original.fields[field]) &&
          (!captured || savedValue !== fieldValue(captured.fields[field]));
      });
      return { ...empty(), raw: workingText, parsedRaw: workingText, fields,
        savedId: shared.id, shared, referenceDay, rmk: shared.reviewed.rmk,
        preview,
        viscosity: shared.reviewed.viscosity, original, manualFields,
        originalRevision: crypto.randomUUID(), parseOrigin: originalCapture ? 'initial' : 'reparsed' };
    }
    if (!saved && !incoming) return empty();
    const raw = saved?.rawText || incoming?.rawText || "";
    const receivedAt = Date.parse(incoming?.receivedAt ?? '');
    const referenceDay = Number.isFinite(receivedAt) ? reportingDate.format(receivedAt) : undefined;
    const fields = parseEnquiry(raw, state.companies, state.ports, referenceDay);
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
        fields.hsfo = "";
        fields.vlsfo = "";
        fields.lsmgo = "";
        for (const product of saved.products)
          fields[product.grade.toLowerCase() as "hsfo" | "vlsfo" | "lsmgo"] =
            product.quantityText;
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
      ...empty(),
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
      preview: saved?.products?.length
        ? stripCommercialDetails(saved.formattedText)
        : null,
      rmk: saved?.rmk ?? fields.rmk,
      viscosity: saved?.vlsfoMaxRemarks ?? fields.vlsfoMaxRemarks,
    };
  }
  const creditLimit = buyer ? effectiveCreditLimit(buyer) : 0;
  const creditAvailable = buyer ? availableCredit(buyer) : 0;
  async function navigate(next: Selection) {
    if (selectionPending.current) return;
    selectionPending.current = true;
    try {
      if (flushDraft.current && !await flushDraft.current()) return;
      if (next.kind === 'incoming') select(next.id);
      else clearSelection();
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
    void navigate({ kind: 'new', id: uid('draft') });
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
  function sharedRow(item: CommercialEnquirySummary) {
    const own = item.ownerId === actor.id;
    const assigned = assignments[item.id];
    const fixture = assigned && assigned.revision > (item.fixture?.revision ?? 0) ? assigned : item.fixture;
    const canManage = own && liveEnabled;
    const singapore = item.status === 'confirmed' && item.port?.countryCode === 'SG';
    const open = !item.outcome;
    const sending = item.queue?.delivery === 'sending';
    const canAssign = canManage && singapore && open && !sending && (!fixture || fixture.status === 'pending');
    const canCancelStem = canManage && singapore && open && fixture && !fixture.confirmed && (fixture.status === 'pending' || fixture.status === 'cancelled');
    const canDecide = canManage && !fixture && !sending && (item.status === 'draft' || singapore);
    const needsDeliveryReview = item.queue?.delivery === 'manual_review';
    const canAmend = canDecide && singapore && !needsDeliveryReview;
    const canRetry = canDecide && open && item.queue?.delivery === 'failed_before_send'
      && hasEnquiryImo(item.imo) && Boolean(item.vessel.trim() && reviewEnquiryEta(item.eta).eta && item.products.length)
      && item.products.every(product => Boolean(parseProductQuantity(product.quantityText)));
    const isDraft = item.status === 'draft';
    const label = fixture ? fixture.status + ' · ' + fixture.supplierTrader
      : item.outcome || (singapore && item.queue?.delivery === 'sent' ? '(SENT TO SPC)' : item.queue ? deliveryLabel(item.queue) : item.status);
    const currentDraft = drafts.current.get(key);
    const name = (isDraft && currentDraft?.savedId === item.id ? currentDraft.fields.vessel : '') || item.vessel || 'Enquiry';
    const text = isDraft ? name : sentEnquiryText({ vessel: name, imo: item.imo, portName: item.port?.portName ?? '', eta: item.eta, products: item.products });
    const summary = <QueueSummary vessel={text} context={own ? (isDraft ? item.port?.portName : undefined) : item.ownerName}
      status={!isDraft || item.outcome ? label : ''} stamp={own ? item.updatedAt : undefined} />;
    return <article key={item.id} className={'center-incoming-row' + (selection.id === item.id || drafts.current.get(key)?.savedId === item.id ? ' is-selected' : '')}
      data-commercial-id={item.id} data-delivery={item.queue?.delivery}>
      {own ? <button className="center-incoming-open" aria-label={'Open ' + name} onClick={() => chooseRecord(item.id)}>{summary}</button>
        : <div className="center-incoming-open">{summary}</div>}
      {(canAssign || canCancelStem || canDecide) && <div className="center-lifecycle" aria-label={name + ' actions'}>
        {canRetry && <button type="button" disabled={retrying} onClick={() => void retryDelivery(item)}>RETRY</button>}
        {canDecide && open && needsDeliveryReview && <button type="button" onClick={() => void openDecision(item, 'confirm-not-sent')}>REVIEW DELIVERY</button>}
        {canAmend && open && <button type="button" onClick={() => chooseRecord(item.id, 'amend')}>AMEND</button>}
        {canAssign && <button type="button" onClick={() => setHandoff({ ...item, fixture })}>{fixture ? 'EDIT' : 'STEM'}</button>}
        {canDecide && singapore && open && <>
          <button type="button" onClick={() => void openDecision(item, 'lost')}>LOST</button>
          <button type="button" onClick={() => void openDecision(item, 'postpone')}>POSTPONE</button>
        </>}
        {canAmend && item.outcome === 'postponed' && <button type="button" onClick={() => chooseRecord(item.id, 'reoffer')}>REOFFER</button>}
        {canDecide && <button type="button" onClick={() => void openDecision(item, 'cancel')}>CANCEL</button>}
        {canCancelStem && <button type="button" onClick={() => setPendingCancellation({ enquiry: item, fixture })}>
          {fixture.status === 'cancelled' ? 'REINSTATE' : 'CANCEL STEM'}
        </button>}
      </div>}
    </article>;
  }
  async function retryDelivery(item: CommercialEnquirySummary) {
    if (retrying) return;
    setRetrying(true);
    try {
      const result = await commercialEnquiryApi.mutate(actor.id, { action: 'retry-delivery', dataMode: 'live',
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
    const active = drafts.current.get(key);
    if (active?.savedId === item.id && flushDraft.current && !await flushDraft.current()) return;
    const latest = drafts.current.get(key)?.shared;
    setDecision({ enquiry: latest?.id === item.id && latest.revision >= item.revision ? latest : item, action });
  }
  function finishDecision(item: CommercialEnquiry) {
    setDecision(undefined);
    sharedSaved(item);
    const selected = recordId === item.id || drafts.current.get(key)?.savedId === item.id;
    for (const [savedKey, value] of drafts.current)
      if (value.savedId === item.id) drafts.current.delete(savedKey);
    if (selected) {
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
    for (const [cacheKey, draft] of drafts.current)
      if (draft.savedId === enquiry.id) drafts.current.delete(cacheKey);
    drafts.current.delete(`record:${enquiry.id}`);
    chooseRecord(enquiry.id);
    setEpoch((value) => value + 1);
  }
  function queueRecord(enquiry: Enquiry) {
    const isDraft = enquiry.status === 'draft';
    const text = isDraft ? enquiry.vessel : sentEnquiryText({
      vessel: enquiry.vessel, imo: enquiry.imo, eta: enquiry.eta, products: enquiry.products,
      portName: state.ports.find(port => port.id === enquiry.portId)?.name ?? '',
      grade: enquiry.grade, quantity: enquiry.quantity,
    });
    return (
      <article
        key={enquiry.id}
        className={`center-incoming-row${saved?.id === enquiry.id || drafts.current.get(key)?.savedId === enquiry.id ? " is-selected" : ""}`}
        data-enquiry-id={enquiry.id}
      >
        <button
          className="center-incoming-open"
          aria-label={`Open ${enquiry.vessel}`}
          onClick={() => chooseRecord(enquiry.id)}
        >
          <QueueSummary vessel={text} stamp={enquiry.createdAt}
            context={isDraft ? state.companies.find(company => company.id === enquiry.buyerId)?.name : undefined}
            status={enquiry.status === 'postponed' ? 'Postponed' : enquiry.status === 'sent' ? 'Confirmed' : ''} />
        </button>
        {["sent", "postponed"].includes(enquiry.status) && (
          <Lifecycle enquiry={enquiry} amend={amend} open={open} />
        )}
      </article>
    );
  }
  function newRow(row: { kind: 'new' | 'incoming'; id: string }, vessel: string, context?: string, stamp?: string, unread?: boolean) {
    const draftKey = row.kind === 'new' ? `new:${row.id}` : undefined;
    return <article key={row.id} className={'center-incoming-row' + (selection.id === row.id ? ' is-selected' : '')}
      data-draft-id={draftKey} data-incoming-id={draftKey ? undefined : row.id}>
      <button className="center-incoming-open" aria-label={'Open ' + vessel} onClick={() => void navigate(row)}>
        <QueueSummary vessel={vessel} context={buyerCreditAvailable ? context : undefined} stamp={stamp} unread={unread} />
      </button>
    </article>;
  }
  return (
    <div className={`enquiry-center${tab === "Intelligence" ? " enquiry-center-intelligence" : ""}`}>
      {decision && <EnquiryDecisionDialog enquiry={decision.enquiry} action={decision.action}
        onClose={() => setDecision(undefined)} onSaved={finishDecision} />}
      {handoff && <FixtureHandoff enquiry={handoff} onClose={() => setHandoff(undefined)} onSaved={fixture => {
        setAssignments(current => ({ ...current, [handoff.id]: fixture }));
        setHandoff(undefined);
        void commercial.reload();
      }} />}
      {pendingCancellation && <PendingFixtureCancellation fixture={pendingCancellation.fixture} vessel={pendingCancellation.enquiry.vessel}
        onClose={() => setPendingCancellation(undefined)} onSaved={fixture => {
          setAssignments(current => ({ ...current, [pendingCancellation.enquiry.id]: fixture }));
          setPendingCancellation(undefined);
          void commercial.reload();
        }} />}
      <div className="center-main">
        <div className="center-tabs" role="tablist" aria-label="Enquiries">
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
        </div>
        {detailLoading ? <p role="status">Loading enquiry…</p> : detailError ? <div role="alert"><p>{detailError}</p><button className="button secondary" onClick={() => reloadRecord()}>Retry</button></div> : <Composer
          key={[key, epoch, selection.edit ?? 'view'].join(':')}
          initial={initial()}
          incoming={incoming}
          tab={tab}
          open={open}
          onOpen={onOpen}
          onChange={remember}
          onNew={newEnquiry}
          editMode={selection.edit}
          flushDraft={flushDraft}
          onDecision={openDecision}
          onSaved={sharedSaved}
          onReload={reloadRecord}
        />}
      </div>
      <aside className="center-sidebar" hidden={tab === "Intelligence"}>
        {buyerCreditAvailable && buyer && <section className="center-credit-indicator" aria-label="Client credit">
          <strong className="center-client-name">{buyer.name.toUpperCase()}</strong>
          <CreditUsage enquiry limit={creditLimit} used={buyer.exposure} available={creditAvailable} />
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
              <h3>New enquiries</h3>
              {!unreadOnly && [...drafts.current.entries()]
                .filter(([id, draft]) => id.startsWith('new:') && draft.raw.trim() && !draft.savedId)
                .map(([id, draft]) => newRow({ kind: 'new', id: id.slice(4) }, draft.fields.vessel || 'New enquiry', draft.fields.buyerText))}
              {unlinked.map(item => newRow({ kind: 'incoming', id: item.id }, incomingVessels.get(item.id) || 'Enquiry',
                incomingBuyer(item), item.receivedAt, !item.read))}
              {live && !unreadOnly && commercial.rows.filter(item => item.status === 'draft').map(sharedRow)}
              {active
                .filter((enquiry) => enquiry.status === "draft")
                .map(queueRecord)}
            </section>
            {!unreadOnly && <section className="center-queue-confirmed" aria-label="Sent enquiries">
              <div className="center-queue-divider" role="separator" aria-label="Incoming and confirmed enquiries" />
              <h3>Sent enquiries</h3>
              {live && commercial.rows.filter(item => item.status !== 'draft').map(sharedRow)}
              {active.filter(enquiry => enquiry.status !== 'draft').map(queueRecord)}
            </section>}
          </div>
          {live && !unreadOnly && commercial.cursor && <button className="button secondary" disabled={commercial.busy} onClick={() => void commercial.more()}>Load more</button>}
        </section>
      </aside>
    </div>
  );
}

function Lifecycle({
  enquiry,
  amend,
  open,
}: {
  enquiry: Enquiry;
  amend: (enquiry: Enquiry) => void;
  open: OpenModal;
}) {
  const { run } = useDemo();
  return (
    <div className="center-lifecycle" aria-label={`${enquiry.vessel} actions`}>
      <button onClick={() => amend(enquiry)}>Amend</button>
      {enquiry.status === "sent" && (
        <>
          <button
            onClick={() =>
              open({ type: "outcome", id: enquiry.id, kind: "fixture" })
            }
          >
            Stem
          </button>
          <button
            onClick={() =>
              open({ type: "outcome", id: enquiry.id, kind: "lost" })
            }
          >
            Lost
          </button>
        </>
      )}
      <button
        onClick={() =>
          run({ type: "cancel-enquiry", id: enquiry.id }, "Enquiry cancelled.")
        }
      >
        Cancel
      </button>
    </div>
  );
}

function Composer({
  initial,
  incoming,
  tab,
  open,
  onOpen,
  onChange,
  onNew,
  editMode,
  flushDraft,
  onDecision,
  onSaved,
  onReload,
}: {
  initial: Draft;
  incoming: IncomingEnquiry | null;
  tab: Tab;
  open: OpenModal;
  onOpen: OpenWorkspace;
  onChange: (draft: Draft) => void;
  onNew: () => void;
  editMode?: EnquiryEdit;
  flushDraft: { current: (() => Promise<boolean>) | null };
  onDecision: (enquiry: CommercialEnquirySummary, action: CommercialEnquiryDecision['action']) => Promise<void>;
  onSaved: (item: CommercialEnquiry) => void;
  onReload: (id?: string) => void;
}) {
  const { state, actor, run, notify } = useDemo();
  const { preview } = useAccess();
  const { dataMode, generation } = useTestWorkspace();
  const revision = useRef({ value: "", id: crypto.randomUUID() });
  const buyerCreditAvailable = useBuyerCreditAvailable();
  const { markLinked } = useInbox();
  const [draft, renderDraft] = useState(initial);
  const currentDraft = useRef(initial);
  const setDraft = useCallback((next: Draft | ((current: Draft) => Draft)) => {
    const updated = typeof next === 'function' ? next(currentDraft.current) : next;
    currentDraft.current = updated;
    renderDraft(updated);
  }, []);
  const [operation, setOperation] = useState(editMode);
  const [editingEta, setEditingEta] = useState<string | null>(null);
  const etaBeforeEditing = useRef('');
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
      parsedRaw: current.raw, referenceDay: day, preview: null, aiRequest: undefined, imoSuggestion: undefined, manualFields: [], reportedEvidence: undefined,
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
  const port = state.ports.find((item) => item.id === fields.portId);
  const unmatchedPort = draft.original?.fields.portText || raw.match(/^\s*Port:\s*(.+)$/im)?.[1]?.trim() || "";

  const saved = dataMode === 'test' ? state.enquiries.find(
    (item) => item.id === savedId && item.owner === actor.id,
  ) : undefined;
  const shared = draft.shared;
  const finalWrite = draft.pendingSave && draft.pendingSave.input.action !== 'save';
  const acceptsDraft = !preview && canTrade(actor) && !operation &&
    (dataMode === 'live' ? !shared || shared.status === 'draft' && !shared.outcome : !saved || saved.status === 'draft');
  const acceptsAmendment = !preview && canTrade(actor) && shared && (
    operation === 'amend' && !shared.outcome || operation === 'reoffer' && shared.outcome === 'postponed');
  const editable = !sending && !finalWrite && Boolean(acceptsDraft || acceptsAmendment);
  const canonicalPort = port ? supplierPortForLocation(port) : undefined;
  const singapore = dataMode === 'live' && canonicalPort?.countryCode === 'SG';
  const currentSnapshot = parserFields(fields, buyer?.name || fields.buyerText, port?.name || (buyerCreditAvailable ? unmatchedPort : ''));
  const etaReview = reviewEnquiryEta(fields.eta, referenceDay);
  const reviewWarnings = [...new Set([
    ...acknowledgeEnquiryCautions(fields.warnings, rmk, viscosity).filter(warning =>
      (!etaReview.eta || !isDeliveryDateWarning(warning)) &&
      (dataMode !== 'live' || warning !== 'Buyer is not matched. Select an entity or request a new customer.')),
    ...etaReview.warnings,
    ...(!validImo && !imoSuggestion && !pending && hasContent(draft)
      ? [fields.imo.trim() ? 'Enter a seven-digit IMO.' : 'IMO is missing.'] : []),
    ...(viscosity.length > 1 ? ['Select one VLSFO viscosity.'] : []),
    ...(viscosity.length === 1 && !parseProductQuantity(fields.vlsfo) ? ['Confirm the VLSFO quantity in MT.'] : []),
    ...(!buyerCreditAvailable && !singapore && !pending && hasContent(draft) ? ['Specify Singapore in the enquiry text.'] : []),
  ])];
  const etaWarning = reviewWarnings.find(isDeliveryDateWarning);
  const fingerprint = JSON.stringify([raw, currentSnapshot, draft.preview, rmk, viscosity, dataMode, generation]);
  if (revision.current.value !== fingerprint) revision.current = { value: fingerprint, id: crypto.randomUUID() };
  const sourceRevision = revision.current.id;
  const products = productsFromFields(fields);
  const peers = dataMode === 'test' ? activeAccountTraders(state, fields.buyerId, actor.id, savedId) : [];
  const history = dataMode === 'test' ? enquiryImoHistory(state, fields.imo, savedId) : { wins: [], losses: [] };
  function hasContent(input: Draft) {
    const { fields, raw, preview } = input;
    return input.rmk || input.viscosity.length > 0 || [
      raw, preview, fields.vessel, fields.imo, fields.buyerText, fields.buyerId, fields.portId, fields.eta,
      fields.remarks, fields.hsfo, fields.vlsfo, fields.lsmgo,
    ].some(value => value?.trim());
  }
  function standard(input: Draft) {
    if (!hasContent(input)) return '';
    const { fields } = input;
    const place = directories.current.ports.find(item => item.id === fields.portId);
    return formatEnquiry({
      ...fields, products: productsFromFields(fields), buyerName: fields.buyerText, portName: place?.name || input.original?.fields.portText || '',
      rmk: input.rmk, vlsfoMaxRemarks: input.viscosity,
    });
  }
  const generated = standard(draft);
  const formatted = draft.preview ?? generated;
  const reportEvidence = JSON.stringify([fingerprint, draft.originalRevision, draft.aiRequest?.id]);
  const reported = draft.reportedEvidence === reportEvidence;
  const previewMismatch =
    editable &&
    draft.preview !== null &&
    draft.preview !== generated &&
    !compareEnquiryPreview(
      stripCommercialDetails(formatted),
      {
        vessel: fields.vessel,
        imo: fields.imo,
        buyerId: fields.buyerId,
        portId: fields.portId,
        products,
        eta: fields.eta,
        rmk,
        vlsfoMaxRemarks: viscosity,
      },
      state.companies,
      state.ports,
    ).matches;
  const complete = Boolean(
    editable &&
      !pending &&
      !saveBusy &&
      !saveError &&
      !previewMismatch &&
      viscosity.length <= 1 &&
      (!viscosity.length || parseProductQuantity(fields.vlsfo)) &&
      (singapore || buyerCreditAvailable && !operation) &&
      (dataMode === 'live' || buyer) &&
      (dataMode === 'live' ? canonicalPort : port) &&
      fields.vessel.trim() &&
      validImo &&
      etaReview.eta &&
      products.length &&
      products.every((product) => (parseProductQuantity(product.quantityText)?.max ?? Infinity) <= 1_000_000) &&
      stripCommercialDetails(formatted).trim(),
  );
  function update<K extends keyof ParsedEnquiry>(
    key: K,
    value: ParsedEnquiry[K],
  ) {
    const protectedKey = key === 'buyerId' ? 'buyerText' : key === 'portId' ? 'portText' : key;
    editDraft(current => {
      const parsed = reparse(current);
      return {
        ...parsed,
        fields: { ...parsed.fields, [key]: value },
        imoSuggestion: key === 'vessel' || key === 'imo' ? undefined : parsed.imoSuggestion,
        manualFields: parserFieldKeys.includes(protectedKey as ParserField)
          ? [...new Set([...(parsed.manualFields ?? []), protectedKey as ParserField])]
          : parsed.manualFields,
        preview: null,
      };
    });
  }
  function toggleRemark(term: string) {
    const parts = fields.remarks.split(/\s*\/\s*|\n/).filter(Boolean);
    update(
      "remarks",
      (parts.some((part) => part.toUpperCase() === term)
        ? parts.filter((part) => part.toUpperCase() !== term)
        : [...parts, term]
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
          setOperation(undefined);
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
      reviewed: { vessel: fields.vessel.trim(), imo: fields.imo.trim(), eta: fields.eta.trim(),
        portId: (place && supplierPortForLocation(place)?.id) || null, buyerText: fields.buyerText.trim() || null,
        buyerId: null, products: productsFromFields(fields), remarks: fields.remarks, rmk: input.rmk,
        viscosity: input.viscosity, formattedText: input.preview ?? standard(input), warnings: fields.warnings },
    } });
  }

  function saveTest(input: Draft, submit = false) {
    const { fields, raw, savedId } = input;
    const id = savedId || uid("enquiry");
    const products = productsFromFields(fields);
    const quantity = products.length === 1 ? parseProductQuantity(products[0].quantityText) : null;
    const safeFormat = stripCommercialDetails(input.preview ?? standard(input));
    const enquiry: Enquiry = {
      ...(saved || {}),
      id, owner: actor.id, buyerId: fields.buyerId, portId: fields.portId,
      vessel: fields.vessel.trim(), imo: fields.imo.trim(), eta: fields.eta.trim(),
      grade: products.map(product => product.grade).join(" / "),
      quantity: quantity?.min === quantity?.max ? quantity?.min || 0 : 0,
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
    editDraft(current => ({ ...current, raw: '', parsedRaw: '', fields: blank(), preview: null, rmk: false, viscosity: [],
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
  async function copy() {
    try {
      await navigator.clipboard.writeText(uppercaseText(stripCommercialDetails(formatted)));
      notify("Copied.");
    } catch {
      notify("Copy unavailable.", true);
    }
  }
  function canApplySuggestion(item: ParserSuggestion) {
    if (draft.manualFields?.includes(item.field)) return false;
    if (item.field === 'imo') return !validImo && hasEnquiryImo(item.value);
    const proposed = item.field === 'portText' ? parseEnquiry('PORT: ' + item.value, [], state.ports).portId : undefined;
    if (proposed && proposed === fields.portId) return false;
    if (buyerCreditAvailable) return true;
    if (item.field === 'buyerText') return false;
    if (item.field !== 'portText') return true;
    const location = state.ports.find(item => item.id === proposed);
    return Boolean(location && supplierPortForLocation(location)?.countryCode === 'SG' &&
      parseEnquiry(raw, [], state.ports).portId === proposed);
  }

  function applySuggestions(items: ParserSuggestion[], warnings: string[], requestId: string) {
    if (!editable || pending) return;
    const allowed = items.filter(item => item.field !== 'imo' && canApplySuggestion(item));
    const proposedImo = items.find(item => item.field === 'imo' && canApplySuggestion(item));
    const proposed = { ...currentSnapshot };
    for (const item of allowed) proposed[item.field] = item.value;
    const text = [`Vessel: ${proposed.vessel}`, `IMO: ${proposed.imo}`, `Buyer: ${proposed.buyerText}`, `Port: ${proposed.portText}`, `ETA: ${proposed.eta}`,
      ...(['hsfo', 'vlsfo', 'lsmgo'] as const).filter(key => proposed[key]).map(key => `${key.toUpperCase()}: ${proposed[key]} MT`)].join('\n');
    const checked = parseEnquiry(text, state.companies, state.ports);
    const next = { ...fields };
    let applied = 0;
    for (const item of allowed) {
      if (item.field === 'portText') { if (!checked.portId) continue; next.portId = checked.portId; }
      else if (item.field === 'buyerText') { next.buyerText = proposed.buyerText; next.buyerId = checked.buyerId; }
      else { const value = checked[item.field]; if (!value && proposed[item.field]) continue; next[item.field] = value; }
      applied++;
    }
    const imoSuggestion = proposedImo && next.vessel && (!proposedImo.vessel ||
      proposedImo.vessel.trim().toUpperCase() === next.vessel.trim().toUpperCase()) ? proposedImo : undefined;
    if (!applied && !imoSuggestion) { notify('No applicable changes.'); return; }
    // AI changes to structured fields do not resolve cautions present in the original message.
    const sourceCautions = (draft.original?.warnings ?? fields.warnings).filter(warning => /^WARNING:/i.test(warning.trim()));
    next.warnings = [...new Set([...sourceCautions, ...checked.warnings, ...warnings])];
    editDraft(current => ({ ...current, fields: next, preview: null, imoSuggestion, aiRequest: { id: requestId, raw } }));
    if (applied) notify('AI FIX applied.');
  }
  async function report() {
    if (reported || reportRequest.current?.pending || aiBusy || preview || pending ||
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

  return (
    <>
      <section
        role="tabpanel"
        id="center-panel-Enquiry"
        aria-labelledby="center-tab-Enquiry"
        hidden={tab !== "Enquiry"}
      >
        <div className="center-editor-grid">
          <div className="center-parser-column">
            <div className="center-parser-actions">
              <button type="button" className="ui-button ui-button--secondary" disabled={Boolean(preview) || sending} onClick={onNew}>NEW ENQUIRY</button>
              <div className="center-draft-actions">
                <button type="button" className="ui-button ui-button--secondary" disabled={!editable || !hasContent(draft)} onClick={clear}>CLEAR</button>
                {acceptsDraft && !finalWrite && (hasContent(draft) || shared || saved) &&
                  <button className="ui-button ui-button--secondary" type="button" disabled={sending} onClick={() => void cancelDraft()}>CANCEL ENQUIRY</button>}
              </div>
            </div>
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
                editDraft(current => ({ ...current, raw: value, preview: null, manualFields: [] }));
              }}
            />
            <div className="center-format-heading">
              <label htmlFor="center-standard">Standard format</label>
              <div>
                <button
                  className="enquiry-icon"
                  aria-label="Copy standard format"
                  disabled={!formatted || pending}
                  onClick={copy}
                >
                  <Copy size={14} />
                </button>
              </div>
            </div>
            <textarea
              id="center-standard"
              rows={3}
              className="center-standard"
              value={formatted}
              readOnly={!editable}
              disabled={pending}
              onChange={(event) => {
                editDraft(current => ({ ...current, preview: event.target.value, manualFields: [...parserFieldKeys] }));
              }}
            />
            {previewMismatch && (
              <p className="enquiry-format-error" role="alert">
                Standard format differs from the details. Correct it or use AI
                FIX.
              </p>
            )}
            <div className="center-command-bar">
              <ParserFixPanel rawText={raw} current={currentSnapshot} sourceRevision={sourceRevision}
                canApply={canApplySuggestion}
                disabled={!editable || pending} onApply={applySuggestions} onBusyChange={setAiBusy}
                onReceipt={attempt => setDraft(current => current.raw === attempt.raw ? { ...current, aiRequest: attempt } : current)} />
              <button
                className="button secondary"
                disabled={!raw.trim() || pending || reportBusy || reported || aiBusy || Boolean(preview)} onClick={() => void report()}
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
                {operation === 'amend' ? 'SEND AMENDMENT' : operation === 'reoffer' ? 'SEND REOFFER' : singapore ? 'Send to SPC' : 'Confirm'}
              </button>
            </div>
            {(shared || saveBusy) && <div className="enquiry-terms">
              {saveBusy && <span role="status">Saving…</span>}
              {shared && <span>{shared.outcome || (shared.queue ? deliveryLabel(shared.queue) : shared.status)}</span>}
            </div>}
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
            {buyerCreditAvailable && buyer && (buyer.status !== "approved" || buyer.creditStatus && buyer.creditStatus !== "Active" || availableCredit(buyer) < 0 || buyer.overdue > 0) && <section className="center-enquiry-alerts" aria-label="Credit alerts">
              {buyer.status !== "approved" && <p>Buyer awaiting credit approval.</p>}
              {buyer.creditStatus && buyer.creditStatus !== "Active" && <p className="is-critical">Credit status: {buyer.creditStatus}. Credit approval required before STEM.</p>}
              {availableCredit(buyer) < 0 && <p className="is-critical">Insufficient credit · Shortfall {money(-availableCredit(buyer))}.</p>}
              {buyer.overdue > 0 && <p>Overdue payment: {money(buyer.overdue)}.</p>}
              <button className="text-button" type="button" onClick={() => open({ type: "credit", companyId: buyer.id, enquiryId: saved?.buyerId === buyer.id ? saved.id : undefined })}>Credit request</button>
            </section>}
            {peers.length > 0 && (
              <section
                className="center-account-notice"
                aria-label="Account activity"
              >
                {peers.map((peer) => {
                  const ownName = fields.vessel
                    .replace(/^M[VT][ .\/]+/i, "")
                    .replace(/[^A-Z0-9]/gi, "")
                    .toUpperCase();
                  const relations = [
                    ...new Set(
                      peer.enquiries
                        .map((enquiry) => {
                          if (
                            /^\d{7}$/.test(fields.imo.trim()) &&
                            /^\d{7}$/.test(enquiry.imo.trim())
                          )
                            return fields.imo.trim() === enquiry.imo.trim()
                              ? "SAME VESSEL"
                              : "DIFFERENT VESSEL";
                          const otherName = enquiry.vessel
                            .replace(/^M[VT][ .\/]+/i, "")
                            .replace(/[^A-Z0-9]/gi, "")
                            .toUpperCase();
                          return ownName && otherName
                            ? ownName === otherName
                              ? "SAME VESSEL"
                              : "DIFFERENT VESSEL"
                            : "";
                        })
                        .filter(Boolean),
                    ),
                  ];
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
            {(history.wins.length > 0 || history.losses.length > 0) && (
              <section
                className="center-history-compact"
                aria-label="Win and loss record"
              >
                <header>
                  <strong>Win / loss record</strong>
                  <span>
                    {history.wins.length} Win · {history.losses.length} Lost
                  </span>
                </header>
                {[...history.wins, ...history.losses]
                  .sort(
                    (a, b) => Date.parse(b.bookedAt) - Date.parse(a.bookedAt),
                  )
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
                        {outcome.kind === "fixture" &&
                          isPendingOutcome(outcome) && (
                            <>
                              {outcome.stemProducts?.map((product) => (
                                <p key={product.grade}>
                                  {product.grade} · {productSupplierName(outcome, product).toUpperCase() || "—"} · Buy price{" "}
                                  {money(product.buyPrice)}
                                </p>
                              ))}
                            </>
                          )}
                        {outcome.kind === "fixture" &&
                          !isPendingOutcome(outcome) && (
                            <p>
                              Price {money(outcome.price)} · Margin{" "}
                              {money(outcome.margin)}
                            </p>
                          )}
                      </div>
                    </details>
                  ))}
              </section>
            )}
            {saved && saved.status !== "sent" && (
              <div className="center-saved-status">
                <Status value={saved.status} />
              </div>
            )}
            {reviewWarnings.length > 0 && (
              <section className="enquiry-review" aria-labelledby="enquiry-review-heading">
                <h4 id="enquiry-review-heading">Review ({reviewWarnings.length})</h4>
                <ul>
                  {reviewWarnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
          <div className="center-details-column">
            <fieldset
              className="enquiry-fields"
              disabled={!editable || pending}
            >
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
              {dataMode === 'test' && !buyer && fields.buyerText && <div className="enquiry-unmatched">Buyer not found</div>}
              <div className="center-detail-grid">
                <Field label="Vessel">
                  <input
                    value={fields.vessel}
                    onChange={(event) => update("vessel", event.target.value)}
                  />
                </Field>
                <div className="enquiry-imo-row">
                  <Field label="IMO">
                    <input
                      value={fields.imo}
                      inputMode="numeric"
                      aria-invalid={editable && Boolean(fields.imo.trim()) && !validImo}
                      onChange={(event) => update("imo", event.target.value)}
                    />
                  </Field>
                  {hasImoLookup && !pending ? <a className="button secondary" href={`https://www.google.com/search?q=${encodeURIComponent(imoLookupQuery)}`} target="_blank" rel="noopener noreferrer">CHECK IMO<ArrowUpRight size={15} aria-hidden="true" /></a> : <button className="button secondary" type="button" disabled>CHECK IMO<ArrowUpRight size={15} aria-hidden="true" /></button>}
                </div>
                {imoSuggestion && editable && <div className="enquiry-imo-review" role="status">
                  <span>PLEASE DOUBLE-CHECK IMO {imoSuggestion.value}.</span>
                  {imoSource && <a href={imoSource} target="_blank" rel="noopener noreferrer">SOURCE<ArrowUpRight size={14} aria-hidden="true" /></a>}
                  <button type="button" className="ui-button ui-button--secondary" disabled={pending || aiBusy}
                    onClick={() => update('imo', imoSuggestion.value)}>CONFIRM IMO</button>
                </div>}
                <Field label="Port">
                  {!buyerCreditAvailable ? <input className="enquiry-release-field" value={port?.name || unmatchedPort} disabled /> : <>
                  <SearchableSelect
                    key={`port:${draft.parsedRaw}`}
                    label="Port"
                    value={fields.portId}
                    disabled={!editable || pending}
                    placeholder="Search port"
                    unmatched={!port ? unmatchedPort : undefined}
                    options={state.ports.map((port) => ({
                      value: port.id,
                      label: port.name,
                      keywords: `${port.code} ${port.country}`,
                    }))}
                    onChange={(value) => update("portId", value)}
                  />
                  {!port && unmatchedPort && <span className="enquiry-unmatched">Port not found · <button className="text-button" type="button" onClick={() => onOpen("ports", { returnTo: "enquiry" })}>Countries & Ports</button></span>}</>}
                </Field>
                <Field label="ETA">
                  <input
                    value={editingEta ?? (etaReview.display || fields.eta)}
                    aria-invalid={Boolean(etaWarning)}
                    aria-describedby={etaWarning ? 'enquiry-review-heading' : undefined}
                    onFocus={() => { etaBeforeEditing.current = etaReview.eta; }}
                    onChange={(event) => {
                      const value = event.target.value;
                      const eta = retainEnquiryEtaYears(value, etaBeforeEditing.current);
                      const validated = reviewEnquiryEta(eta, referenceDay).eta;
                      if (validated || !value.trim()) etaBeforeEditing.current = validated;
                      setEditingEta(value);
                      update("eta", validated ? validated.toUpperCase() : eta);
                    }}
                    onBlur={() => setEditingEta(null)}
                  />
                </Field>
              </div>
              <div className="enquiry-fuels">
                {(["hsfo", "vlsfo", "lsmgo"] as const).map((grade) => (
                  <Field key={grade} label={grade.toUpperCase()}>
                    <div className="quantity-field">
                      <input
                        aria-label={grade.toUpperCase()}
                        value={fields[grade]}
                        placeholder="—"
                        onChange={(event) => update(grade, event.target.value)}
                      />
                      <span aria-hidden="true">MT</span>
                    </div>
                  </Field>
                ))}
              </div>
              <Field label="Remarks">
                <textarea
                  rows={3}
                  value={fields.remarks}
                  onChange={(event) => update("remarks", event.target.value)}
                />
              </Field>
              <div className="enquiry-terms">
                <button
                  type="button"
                  aria-pressed={rmk}
                  onClick={() =>
                    editDraft((current) => ({
                      ...current,
                      rmk: !current.rmk,
                      preview: null,
                    }))
                  }
                >
                  RMK
                </button>
                {enquiryViscosities.filter(term => term !== '80cst max' || viscosity.includes(term)).map((term) => (
                  <button
                    key={term}
                    type="button"
                    aria-pressed={viscosity.includes(term)}
                    onClick={() =>
                      editDraft((current) => ({
                        ...current,
                        preview: null,
                        viscosity: current.viscosity.length === 1 && current.viscosity[0] === term ? [] : [term],
                      }))
                    }
                  >
                    {term}
                  </button>
                ))}
                {["COQ REQUIRED", "30D QUALITY TIME BAR", "BIMCO TERMS"].map(
                  (term) => (
                    <button
                      key={term}
                      type="button"
                      aria-pressed={fields.remarks
                        .toUpperCase()
                        .split(/\s*\/\s*|\n/)
                        .includes(term)}
                      onClick={() => toggleRemark(term)}
                    >
                      {term === "BIMCO TERMS" ? "BIMCO" : term}
                    </button>
                  ),
                )}
              </div>
            </fieldset>
          </div>
        </div>
      </section>
      <section
        role="tabpanel"
        id="center-panel-Intelligence"
        aria-labelledby="center-tab-Intelligence"
        hidden={tab !== "Intelligence"}
        className="center-intelligence-panel"
      >
        {port ? (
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
