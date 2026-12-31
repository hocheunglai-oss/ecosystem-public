import { Check, Flag, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CommercialProduct, VesselHistoryRow } from '../shared/commercialEnquiries';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { date } from './ui';

type Lookup = { imo: string; vessel: string; products?: CommercialProduct[] };

export function EnquiryVesselHistory({ imo, vessel, products }: Lookup) {
  const [history, setHistory] = useState<VesselHistoryRow[] | null>();
  useEffect(() => {
    let active: AbortController | undefined;
    function refresh() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      commercialEnquiryApi.vesselHistory({ imo, vessel, products: products ?? [] }, controller.signal)
        .catch(() => null)
        .then(data => { if (!controller.signal.aborted) setHistory(data); });
    }
    const timer = window.setTimeout(refresh, 300);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      active?.abort();
    };
  }, [imo, vessel, products]);

  if (history === null) return <p role="status">Vessel history unavailable</p>;
  if (!history?.length) return null;
  return (
    <section className="enquiry-vessel-history" aria-label="Vessel history" aria-live="polite">
      {history.map((row, index) => {
        const Icon = row.label === 'Stemmed' ? Check : row.label === 'Lost' ? Flag : Copy;
        return <div key={index} data-outcome={row.label}>
          <strong><Icon size={16} aria-hidden="true" />{row.label}</strong>
          {row.date && <time dateTime={row.date}>{date(row.date + 'T00:00:00')}</time>}
          <span>{row.value}{row.nameOnly && <small>REMARK: OLD RECORD, NAME MATCHED BUT UNCERTAIN IMO</small>}</span>
        </div>;
      })}
    </section>
  );
}
