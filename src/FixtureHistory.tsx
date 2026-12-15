import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ListFilter, Search } from 'lucide-react';
import { fixtureHistoryPageSize, fixtureHistoryYears, type FixtureHistoryItem, type FixtureHistoryPage, type FixtureImportHold, type FixtureTraderFilter } from '../shared/fixtureHistory';
import { useAccess } from './auth';
import { useTestWorkspace } from './TestWorkspace';
import { canTrade } from './lib/model';
import RecordsPage from './RecordsPage';
import { useDemo } from './store';
import type { OpenModal } from './types';
import FixtureEditor from './FixtureEditor';
import { PendingFixture } from './FixtureDialogs';

const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const columns = ['DATE', 'SUPPLIER TRADER', 'BUYER TRADER', 'VESSEL', 'ETA', 'HSFO', 'VLSFO', 'LSMGO'] as const;
const dateFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
const presentDate = (value?: string | null) => value ? dateFormatter.format(new Date(value)) : '—';
const emptyTraderFilter = { office: '', trader: '' };
const emptyFilters = { year: 0, month: 0, page: 0, supplier: emptyTraderFilter, buyer: emptyTraderFilter, deleted: false, missing: false };
const traderColumns = { supplier: 'SUPPLIER TRADER', buyer: 'BUYER TRADER' } as const;
type TraderColumn = keyof typeof traderColumns;
type TraderFilter = typeof emptyTraderFilter;
const shortTrader = (name: string, office: string) => [name.trim().split(/\s+/)[0], office && `(${office})`].filter(Boolean).join(' ');
const holdCells = { supplier: 'M', buyer_trader: 'E', quantity: '' } as const;
const gradeCells = { HSFO: 'J', VLSFO: 'K', LSMGO: 'L' } as const;
function FixtureHoldLink({ hold }: { hold: FixtureImportHold['reviewHold'] }) {
  const cell = hold.field === 'quantity' && hold.grade ? gradeCells[hold.grade] : holdCells[hold.field];
  const range = cell ? cell + hold.row : `J${hold.row}:L${hold.row}`;
  const field = hold.field === 'supplier' ? 'SUPPLIER' : hold.field === 'buyer_trader' ? 'BUYER TRADER'
    : [hold.grade, 'QUANTITY'].filter(Boolean).join(' ');
  const href = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(hold.workbook)}/edit#gid=${hold.tab}&range=${range}`;
  return <a href={href} target="_blank" rel="noreferrer">MISSING RECORD · {field}</a>;
}
function FixtureRow({ item, supplier, buyer, onEdit, onStem }: {
  onStem?: () => void;
  item: FixtureHistoryItem | FixtureImportHold; supplier?: FixtureTraderFilter; buyer?: FixtureTraderFilter; onEdit?: () => void;
}) {
  const number = (value?: string | null) => <td className="record-sheet__number">{value ?? '—'}</td>;
  const status = item.deleted ? 'DELETED' : item.cancelled ? 'CANCELLED' : item.status === 'pending' ? 'PENDING' : '';
  const hold = 'reviewHold' in item ? item.reviewHold : undefined;
  const missingPrice = 'missingBuyPrice' in item && item.missingBuyPrice;
  const vesselClass = hold || missingPrice ? 'fixture-vessel fixture-review-vessel' : 'fixture-vessel';
  const vessel = <>
    <span>{item.vessel}</span>
    {item.imo && <span className="fixture-imo">{item.imo}</span>}
    {status && <span className={item.cancelled && !item.deleted ? 'fixture-cancelled' : undefined}>{status}</span>}
    {missingPrice && <span className="fixture-missing-price">MISSING RECORD · BUY PRICE</span>}
  </>;
  const trader = (party?: FixtureTraderFilter, manage?: () => void) => {
    const name = party ? shortTrader(party.name, party.code) : '—';
    return <td title={party && [party.name, party.office].filter(Boolean).join(' · ')}>
      {manage ? <button type="button" className="text-button fixture-stem" onClick={manage}
        onDoubleClick={event => event.stopPropagation()} aria-label={(item.cancelled ? 'REINSTATE ' : 'EDIT STEM ') + item.vessel}>{name}</button> : name}
    </td>;
  };
  const edit = item.canEdit ? onEdit : undefined;
  return <tr data-record-id={item.id} onDoubleClick={edit}>
    <td className="record-sheet__date">{presentDate(item.date)}</td>
    {trader(supplier, onStem)}{trader(buyer)}
    <td>{hold ? <span className={vesselClass}>{vessel}<FixtureHoldLink hold={hold} /></span>
      : edit ? <button type="button" className={`text-button ${vesselClass}`} title={item.vessel}
        aria-label={`EDIT ${item.vessel}`} onClick={edit}>{vessel}</button>
      : <span className={vesselClass} title={item.vessel}>{vessel}</span>}</td>
    <td>{presentDate(item.eta)}{item.eta && item.etaEnd ? ` – ${presentDate(item.etaEnd)}` : ''}</td>
    {number(item.hsfo)}{number(item.vlsfo)}{number(item.lsmgo)}
  </tr>;
}

function TraderFilters({ column, options, value, onChange, onClose }: {
  column: TraderColumn; options: FixtureTraderFilter[]; value: TraderFilter;
  onChange: (value: TraderFilter) => void; onClose: () => void;
}) {
  const office = useRef<HTMLSelectElement>(null);
  useEffect(() => office.current?.focus({ preventScroll: true }), [column]);
  const offices = new Map(options.filter(option => option.code).map(option => [option.code, option.office]));
  const available = options.filter(option => !value.office || option.code === value.office);
  return <div className="record-sheet__toolbar" id="fixture-trader-filters" role="group" aria-label={traderColumns[column]} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
  }}>
    <label>OFFICE<select ref={office} aria-label={`${traderColumns[column]} OFFICE`} value={value.office} onChange={event => {
      const office = event.target.value;
      onChange({ office, trader: options.some(option => option.id === value.trader && (!office || option.code === office)) ? value.trader : '' });
    }}><option value="">ALL OFFICES</option>{[...offices].sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
    <label>TRADER<select aria-label={`${traderColumns[column]} NAME`} value={value.trader}
      onChange={event => onChange({ ...value, trader: event.target.value })}>
      <option value="">ALL TRADERS</option>{available.map(trader => <option key={trader.id} value={trader.id}>{trader.name}{trader.code ? ` (${trader.code})` : ''}</option>)}
    </select></label>
    <button type="button" className="ui-button ui-button--secondary" onClick={onClose}>DONE</button>
  </div>;
}

function HistoryTable({ canReview, userId, visible }: { canReview: boolean; userId: string; visible: boolean }) {
  const [stem, setStem] = useState<FixtureHistoryItem>();
  const grid = useRef<HTMLDivElement>(null);
  const pendingGroup = useRef<HTMLTableSectionElement>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [filter, setFilter] = useState(emptyFilters);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<FixtureHistoryItem>();
  const [traderFilter, setTraderFilter] = useState<TraderColumn>();
  const filterButton = useRef<HTMLButtonElement | null>(null);
  const query = new URLSearchParams({
    view: 'register', year: String(filter.year), month: String(filter.month), page: String(filter.page), search: deferredSearch,
    ...(filter.supplier.office && { supplierOffice: filter.supplier.office }),
    ...(filter.supplier.trader && { supplierTrader: filter.supplier.trader }),
    ...(filter.buyer.office && { buyerOffice: filter.buyer.office }),
    ...(filter.buyer.trader && { buyerTrader: filter.buyer.trader }),
    ...(filter.deleted && { deleted: '1' }),
    ...(filter.missing && { missing: '1' }),
  }).toString();
  const requestKey = query + '#' + attempt;
  const [result, setResult] = useState<{ key: string; data: FixtureHistoryPage | null } | null>(null);
  const settled = result?.key === requestKey ? result : null;
  const data = settled?.data;
  const busy = !settled || search.trim() !== deferredSearch;
  const traderOptions = result?.data?.filters;
  const suppliers = new Map(traderOptions?.supplier.map(trader => [trader.id, trader]));
  const buyers = new Map(traderOptions?.buyer.map(trader => [trader.id, trader]));

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/api/access/fixture-history?' + query, {
          credentials: 'same-origin', cache: 'no-store', headers: { 'X-Eco-Data-Mode': 'live' },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        if (!response.ok) throw new Error('Fixtures unavailable');
        const page = await response.json() as FixtureHistoryPage;
        if (!Array.isArray(page?.items) || page.items.length > fixtureHistoryPageSize || !Number.isSafeInteger(page.total) ||
            page.total < page.items.length) throw new Error('Invalid fixture page');
        if (!controller.signal.aborted) setResult({ key: requestKey, data: page });
      } catch {
        if (!controller.signal.aborted) setResult({ key: requestKey, data: null });
      }
    })();
    return () => controller.abort();
  }, [query, requestKey, visible]);

  const items = busy ? [] : data?.items ?? [];
  // The register orders active pending bookings first, before applying pagination.
  const historyStart = items.findIndex(item => item.status !== 'pending' || item.deleted || item.cancelled);
  const split = historyStart < 0 ? items.length : historyStart;
  useEffect(() => {
    const viewport = grid.current;
    const group = pendingGroup.current;
    const header = group?.previousElementSibling;
    if (!viewport || !group || !header) return;
    // When the pending queue is tall, let its first rows scroll away so history stays reachable.
    const size = () => {
      const head = header.getBoundingClientRect().height;
      const height = group.getBoundingClientRect().height;
      const pinned = Math.min(height, (viewport.clientHeight - head) / 2);
      group.style.top = (head + pinned - height) + 'px';
      viewport.style.scrollPaddingTop = (head + pinned) + 'px';
    };
    const observer = new ResizeObserver(size);
    observer.observe(viewport);
    observer.observe(header);
    observer.observe(group);
    return () => { observer.disconnect(); viewport.style.removeProperty('scroll-padding-top'); };
  }, [split]);

  function row(item: FixtureHistoryItem | FixtureImportHold) {
    if ('reviewHold' in item) return <FixtureRow key={item.id} item={item} />;
    const ownStem = item.status === 'pending' && !item.deleted && item.buyerTraderId === userId;
    return <FixtureRow key={item.id} item={item} supplier={suppliers.get(item.supplierTraderId)}
      buyer={buyers.get(item.buyerTraderId)} onEdit={() => setSelected(item)} onStem={ownStem ? () => setStem(item) : undefined} />;
  }

  const first = filter.page * fixtureHistoryPageSize + 1;
  const last = first + (data?.items.length ?? 0) - 1;
  function changed(action: string) {
    if ((action === 'delete' || action === 'restore') && filter.page && data?.items.length === 1) {
      setFilter(current => ({ ...current, page: current.page - 1 }));
    }
    setAttempt(value => value + 1);
  }
  function closeFilter() {
    setTraderFilter(undefined);
    filterButton.current?.focus({ preventScroll: true });
  }
  return <>
    <section className="record-sheet fixture-history" aria-label="Fixtures">
      <div className="record-sheet__toolbar">
        <label className="record-sheet__search"><Search size={15} aria-hidden="true" />
          <input type="search" aria-label="Search fixtures" placeholder="SEARCH" value={search} maxLength={120}
            onChange={event => { setSearch(event.target.value); setFilter(current => ({ ...current, page: 0 })); }} />
        </label>
        <select aria-label="Fixture year" value={filter.year} onChange={event => {
          const year = Number(event.target.value);
          setFilter(current => ({ ...current, year, page: 0 }));
        }}><option value={0}>ALL YEARS</option>{fixtureHistoryYears.map(year => <option key={year}>{year}</option>)}</select>
        <select aria-label="Fixture month" value={filter.month} onChange={event => {
          const month = Number(event.target.value);
          setFilter(current => ({ ...current, month, page: 0 }));
        }}><option value={0}>ALL MONTHS</option>{months.map((label, i) => <option key={label} value={i + 1}>{label}</option>)}</select>
        <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={() => setAttempt(value => value + 1)}>REFRESH</button>
        {canReview && <button type="button" className="ui-button ui-button--secondary" aria-pressed={filter.missing} onClick={() => {
          setTraderFilter(undefined);
          setSearch('');
          setFilter(current => ({ ...emptyFilters, missing: !current.missing }));
        }}>MISSING RECORD</button>}
        {(filter.deleted || traderOptions?.canSeeDeleted) && <button type="button" className="ui-button ui-button--secondary" aria-pressed={filter.deleted} onClick={() => {
          setTraderFilter(undefined);
          setFilter(current => ({ ...current, supplier: emptyTraderFilter, buyer: emptyTraderFilter,
            deleted: !current.deleted, missing: false, page: 0 }));
        }}>DELETED</button>}
      </div>
      {traderFilter && <TraderFilters column={traderFilter} options={traderOptions?.[traderFilter] ?? []} value={filter[traderFilter]}
        onChange={value => setFilter(current => ({ ...current, [traderFilter]: value, page: 0 }))} onClose={closeFilter} />}
      <div ref={grid} className="record-sheet__grid" role="region" aria-label="Fixture table" tabIndex={0} aria-busy={busy}>
        <table>
          <thead><tr>{columns.map((label, i) => {
            const column = label === 'SUPPLIER TRADER' ? 'supplier' : label === 'BUYER TRADER' ? 'buyer' : undefined;
            return <th key={label} scope="col" className={i === 0 ? 'record-sheet__date' : undefined}>{column ?
              <button type="button" aria-label={`FILTER ${label}`} aria-expanded={traderFilter === column} aria-controls={traderFilter === column ? 'fixture-trader-filters' : undefined}
                data-filtered={Boolean(filter[column].office || filter[column].trader)} onClick={event => {
                  filterButton.current = event.currentTarget;
                  if (traderFilter === column) closeFilter(); else setTraderFilter(column);
                }}>{label} <ListFilter size={14} aria-hidden="true" /></button> : label}</th>;
          })}</tr></thead>
          {split > 0 && <tbody ref={pendingGroup} className="fixture-pending">{items.slice(0, split).map(row)}</tbody>}
          <tbody>{items.slice(split).map(row)}</tbody>
        </table>
        {!busy && settled && !data && <p className="record-sheet__empty" role="alert">FIXTURES UNAVAILABLE. TRY REFRESH.</p>}
        {!busy && data && data.items.length === 0 && <p className="record-sheet__empty">NO MATCHING FIXTURES.</p>}
      </div>
      <footer className="record-sheet__pagination">
        <span role="status">{busy ? 'LOADING…' : data ? data.items.length ? `${first.toLocaleString()}–${last.toLocaleString()} OF ${data.total.toLocaleString()}` : '0 FIXTURES' : ''}</span>
        <div>
          <button type="button" className="ui-button ui-button--secondary" aria-label="Previous fixtures page"
            disabled={busy || filter.page === 0} onClick={() => setFilter(current => ({ ...current, page: current.page - 1 }))}><ChevronLeft size={15} /></button>
          <button type="button" className="ui-button ui-button--secondary" aria-label="Next fixtures page"
            disabled={busy || !data?.items.length || last >= data.total} onClick={() => setFilter(current => ({ ...current, page: current.page + 1 }))}><ChevronRight size={15} /></button>
        </div>
      </footer>
    </section>
    {stem && <PendingFixture key={stem.id} id={stem.id} vessel={stem.vessel} onClose={() => setStem(undefined)}
      onSaved={() => { setStem(undefined); setAttempt(value => value + 1); }} />}
    {selected && <FixtureEditor key={selected.id} item={selected} onClose={() => setSelected(undefined)} onChanged={changed} />}
  </>;
}

export default function FixtureHistory({ open, visible }: { open: OpenModal; visible: boolean }) {
  const { user, preview } = useAccess();
  const { namespace, dataMode } = useTestWorkspace();
  const { state, actor } = useDemo();
  if (dataMode === 'test' || preview) return <RecordsPage open={open} kind="fixture" />;
  if (!user) return null;
  const hasLegacy = state.outcomes.some(outcome => outcome.kind === 'fixture' && (!canTrade(actor) || outcome.owner === actor.id));
  return <div className="fixture-history-layout">
    <HistoryTable key={namespace} canReview={user.isAdmin} userId={user.id} visible={visible} />
    {hasLegacy && <details className="fixture-history__legacy">
      <summary>BROWSER FIXTURES</summary>
      <RecordsPage open={open} kind="fixture" />
    </details>}
  </div>;
}
