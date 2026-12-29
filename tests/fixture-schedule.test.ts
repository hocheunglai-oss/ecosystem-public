import assert from 'node:assert/strict';
import test from 'node:test';
import { etaInputText, fixtureSchedule } from '../src/lib/fixtureSchedule.ts';
import { formatEnquiryEta, parseEnquiry, reviewEnquiryEta } from '../src/lib/parser.ts';

test('ETA input uses STEM years while the standard format remains yearless', () => {
  const date = '2026-12-29';
  for (const [eta, input, standard] of [
    ['8 JAN', '8 JAN 2027', '8 JAN'],
    ['8 - 11 JAN', '8 - 11 JAN 2027', '8 - 11 JAN'],
    ['8 - 11 JAN 2026', '8 - 11 JAN 2026', '8 - 11 JAN'],
    ['30 DEC - 5 JAN', '30 DEC 2026 - 5 JAN 2027', '30 DEC - 5 JAN'],
    ['28 FEB - 1 MAR 2028', '28 FEB - 1 MAR 2028', '28 FEB - 1 MAR'],
    ['31 FEB', '', ''],
  ]) {
    assert.equal(etaInputText(reviewEnquiryEta(eta, date), date), input);
    assert.equal(formatEnquiryEta(eta), standard);
  }
});

test('STEM uses the enquiry day in Hong Kong and keeps both ETA endpoints', () => {
  const createdAt = '2026-12-14T16:00:00Z';
  assert.deepEqual(fixtureSchedule({ createdAt, eta: '24 – 31 DEC' }), {
    date: '2026-12-15', eta: '2026-12-24', etaEnd: '2026-12-31', etaKind: 'range', etaReviewed: false,
  });
  assert.deepEqual(fixtureSchedule({ createdAt, eta: '25 DEC - 10 JAN' }), {
    date: '2026-12-15', eta: '2026-12-25', etaEnd: '2027-01-10', etaKind: 'range', etaReviewed: false,
  });
  assert.deepEqual(fixtureSchedule({ createdAt, eta: '9JAN' }), {
    date: '2026-12-15', eta: '2027-01-09', etaEnd: null, etaKind: 'date', etaReviewed: false,
  });
});

test('STEM preserves explicit years, keeps earlier arrivals unreviewed and rejects bad dates', () => {
  const from = (eta: string) => fixtureSchedule({ createdAt: '2027-01-02T00:00:00Z', eta });
  assert.equal(from('2027-01-09')?.eta, '2027-01-09');
  assert.equal(from('28 FEB - 1 MAR 2028')?.etaEnd, '2028-03-01');
  assert.equal(from('31 DEC 2027 - 1 JAN 2028')?.eta, '2027-12-31');
  assert.equal(from('31 DEC 2027 - 1 JAN 2028')?.etaEnd, '2028-01-01');
  assert.equal(from('30 DEC')?.eta, '2026-12-30');
  assert.equal(from('30 DEC')?.etaReviewed, false);
  for (const eta of ['', '31 FEB 2027', '31 - 24 DEC', '24 - 31', '9/12']) assert.equal(from(eta), null, eta);
  assert.equal(fixtureSchedule({ createdAt: 'bad timestamp', eta: '1 DEC' }), null);
});

test('year-first ETA ranges retain both endpoints from enquiry review through STEM', () => {
  const createdAt = '2026-11-15T00:00:00Z';
  for (const [source, display, eta, etaEnd] of [
    ['2026-12-24 - 2026-12-31', '24 - 31 DEC', '2026-12-24', '2026-12-31'],
    ['2026-11-26 to 2026-12-03', '26 NOV - 3 DEC', '2026-11-26', '2026-12-03'],
    ['2026-12-31 – 2027-01-04', '31 DEC - 4 JAN', '2026-12-31', '2027-01-04'],
  ]) {
    const parsed = parseEnquiry(`Vessel: SYNTHETIC MERIDIAN\nPort: Singapore\nETA: ${source}\nVLSFO: 450 MT`, [], []);
    for (const value of [source, parsed.eta]) {
      assert.equal(formatEnquiryEta(value), display);
      assert.deepEqual(fixtureSchedule({ createdAt, eta: value }), {
        date: '2026-11-15', eta, etaEnd, etaKind: 'range', etaReviewed: false,
      });
    }
  }
  for (const eta of ['2026-12-24 or 2026-12-31', '2026-12-31 - 2026-12-24', '2026-11-31 - 2026-12-03']) {
    assert.equal(fixtureSchedule({ createdAt, eta }), null, eta);
  }
});
