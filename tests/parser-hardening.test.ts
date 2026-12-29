import test from 'node:test';
import assert from 'node:assert/strict';
import { acknowledgeEnquiryCautions, parseEnquiry, formatEnquiry, formatEnquiryEta, retainEnquiryEtaYears, reviewEnquiryEta, compareEnquiryPreview, enquirySourceWarnings } from '../src/lib/parser';
import { captureParserSnapshot, reviewSavedEnquiryEta } from '../src/lib/parserCapture';
const companies = [{ id: 'alpha', name: 'Alpha Shipping Ltd', aliases: ['ALPHA SHIPPING'] }, { id: 'beta', name: 'Beta Shipping Ltd', aliases: ['BETA'] }];
const ports = [{ id: 'sg', name: 'Singapore', code: 'SGSIN' }, { id: 'rotterdam', name: 'Rotterdam', code: 'NLRTM' }];
const source = 'Vessel: SYNTHETIC VOYAGER\nIMO: 9319466\nBuyer: Alpha Shipping Ltd\nPort: Singapore\nETA: 15-17 October\nVLSFO: 450 MT';
const parse = (raw: string) => parseEnquiry(raw, companies, ports);

test('Singapore transpositions apply to port evidence only and preserve conflict checks', () => {
  for (const typo of ['SIGNAPORE', 'Sinagpore']) {
    assert.equal(parse(source.replace('Singapore', typo)).portId, 'sg');
    assert.equal(parse('SYNTHETIC / 9319466 / ETA 8TH JAN ' + typo + ' / LSMGO 200MTS').portId, 'sg');
    assert.equal(parse(source.replace('Singapore', typo + ' or Rotterdam')).portId, '');
    assert.equal(parse(source.replace('Singapore', typo) + '\nPort: Rotterdam').portId, '');
    const unnamed = parse('Vessel: ' + typo + '\nETA: 8 JAN\nVLSFO: 250 MT');
    assert.equal(unnamed.vessel, typo.toUpperCase());
    assert.equal(unnamed.portId, '');
    for (const prefix of ['', 'MV ', 'MV STAR ']) {
      const header = parse(prefix + typo + ' / 9319466 / ETA 8 JAN / LSMGO 200 MT');
      assert.equal(header.portId, '');
      assert.ok(header.warnings.includes('Select the delivery port.'));
    }
    assert.equal(parse('SYNTHETIC / 9319466 / ' + typo + ' 8 JAN / LSMGO 200 MT').portId, 'sg');
    assert.equal(parse('SYNTHETIC / 9319466 / ETA 8 JAN / RMK ' + typo).portId, '');
    assert.equal(parse(source.replace('Singapore', typo + 'X')).portId, '');
  }
});

test('buyer conflicts use the same accepted label spellings and never take the first entity silently', () => {
  for (const label of ['Buyer:', 'Client:', 'A/C:', 'Acct:', 'For acct of:', 'For a/c of:', 'For account of:', 'Account name:']) {
    const actual = parse(source + `\n${label} Beta Shipping Ltd`);
    assert.equal(actual.buyerId, '', label);
    assert.ok(actual.warnings.some(warning => warning.includes('Several companies')), label);
    assert.notEqual(actual.confidence, 'high');
  }
  assert.equal(parse(source + '\nA/C: ALPHA SHIPPING').buyerId, 'alpha', 'two aliases of the same entity are not a conflict');
});

test('company names in signatures or vessel names alone are never legal buyer matches', () => {
  const withoutBuyer = source.replace('Buyer: Alpha Shipping Ltd\n', '');
  for (const raw of [withoutBuyer + '\nBest regards\nAlpha Shipping Ltd', withoutBuyer.replace('SYNTHETIC VOYAGER', 'BETA'), withoutBuyer + '\nFrom: Alpha Shipping Ltd']) {
    assert.equal(parse(raw).buyerId, '');
    assert.notEqual(parse(raw).confidence, 'high');
  }
  assert.equal(parse(source.replace('Buyer: Alpha Shipping Ltd', 'A/C:\nAlpha Shipping Ltd')).buyerId, 'alpha');
});

test('repeated conflicting port fields require selection while repeated aliases retain the same port', () => {
  for (const second of ['Port: Rotterdam', 'Bunkering port: Rotterdam', '港口: Rotterdam', 'Supply port: Rotterdam', 'Place: Rotterdam']) {
    const actual = parse(source + '\n' + second);
    assert.equal(actual.portId, '', second);
    assert.ok(actual.warnings.some(warning => warning.includes('Several delivery ports')));
  }
  for (const alias of ['SG', 'Singapore', 'SGSIN']) assert.equal(parse(source + '\nPort: ' + alias).portId, 'sg', alias);
  assert.equal(parse(source.replace('Singapore', 'Singapore or Rotterdam')).portId, '');
});

test('the shared parser pin recognizes an explicit anchorage but cannot assume a port or confirm an ambiguous short-year ETA', () => {
  const raw = 'SAMPLE DAWN\nSINGAPORE inner anchorage\n300 mt VLSFO\n30 mt LSMGO\n25th Nov';
  assert.equal(parse(raw).portId, 'sg');
  assert.equal(parse(raw.replace('SINGAPORE inner anchorage', 'inner anchorage')).portId, '');
  const ambiguous = parse(source.replace('15-17 October', '9/12/26'));
  assert.equal(ambiguous.eta, '');
  assert.ok(ambiguous.warnings.some(warning => /numeric delivery date is ambiguous/i.test(warning)));
  assert.equal(parse(source.replace('15-17 October', '19/12/26')).eta, '19 dec 2026');
  assert.equal(parse(source.replace('15-17 October', '29/02/26')).eta, '');
  assert.equal(parse(source.replace('15-17 October', '29/02/28')).eta, '29 feb 2028');
});

test('a numeric ETA with an explicit year uses the closest date to the supplied Hong Kong day', () => {
  const raw = 'SYNTHETIC VOYAGER\nSINGAPORE 9/12/26\n\n120MT VLSFO RMG380 2017 MAX SULPHUR 0.5%';
  const december = parseEnquiry(raw, companies, ports, '2026-12-04');
  assert.equal(december.eta, '9 dec 2026');
  assert.equal(formatEnquiryEta(december.eta), '9 DEC');
  assert.equal(december.vlsfo, '120');
  assert.ok(!december.warnings.some(warning => /ambiguous|120 spotted/i.test(warning)));
  assert.equal(parseEnquiry(raw, companies, ports, '2026-09-04').eta, '12 sep 2026');
  assert.equal(parseEnquiry(raw, companies, ports).eta, '');
  const tie = reviewEnquiryEta('9/12/26', '2026-10-26');
  assert.equal(tie.eta, '');
  assert.ok(tie.warnings.some(warning => /ambiguous/i.test(warning)));
  assert.equal(reviewEnquiryEta('9/12', '2026-12-04').eta, '');
  assert.equal(reviewEnquiryEta('9/12/26', '2026-12-04').display, '9 DEC');
});

test('impossible leap dates and missing or ambiguous date parts cannot confirm an ETA', () => {
  for (const eta of ['25 OCT 2026 - 28', '10-3 DEC', 'DEC 10-3', '29 February 2026', '29 February 2100', '2026-02-29', '29/02/2026', '31-1 April 2026', '31/1 April 2026', 'April 30-31 2026', '31-02-2026', '29 February', '10/11/2026', '10-11-2026', '15th - 17th', '15-17']) {
    const actual = parse(source.replace('15-17 October', eta));
    assert.equal(actual.eta, '', eta);
    assert.notEqual(actual.confidence, 'high', eta);
    assert.ok(actual.warnings.some(warning => /delivery date|delivery month/i.test(warning)), eta);
  }
});

test('a compact numeric window never persists its end day as a two-digit year', () => {
  for (const input of ['12/15-17', '12.15-17', '12/15-12/17']) {
    assert.deepEqual(reviewEnquiryEta(input), { eta: '15 - 17 dec', display: '15 - 17 DEC', warnings: [] }, input);
    assert.equal(parse(source.replace('15-17 October', input)).eta, '15 - 17 dec', input);
  }
  for (const input of ['15/12-17', '12/10-15', '12-15/26']) {
    const review = reviewEnquiryEta(input);
    assert.equal(review.eta, '', input);
    assert.ok(review.warnings.length, input);
  }
  for (const input of ['12/15/26', '15/12/26', '15.12.26', '15/12-2026']) {
    assert.equal(reviewEnquiryEta(input).eta, '15 dec 2026', input);
  }
});

test('explicit years survive parsing while the visible format omits years', () => {
  for (const eta of ['29 February 2028', '2028-02-29', '15-10-2026', '10-15-2026', 'October 15-17 2026', '15-17 October 2026', '31 December 2026 - 2 January 2027', '2026-12-25 - 2027-01-10']) {
    const actual = parse(source.replace('15-17 October', eta));
    assert.equal(actual.vlsfo, '450', eta);
    for (const year of eta.match(/20\d{2}/g) ?? []) assert.ok(actual.eta.includes(year), eta);
    const formatted = formatEnquiry({ ...actual, portName: 'Singapore', buyerName: companies[0].name });
    assert.deepEqual(compareEnquiryPreview(formatted, actual, companies, ports), { matches: true, differences: [] }, eta);
    assert.doesNotMatch(formatted, /\b20\d{2}\b/u, eta);
    const changed = formatted.replace(/(\/ SG [^/]+) \//, '$1 2030 /');
    assert.ok(compareEnquiryPreview(changed, actual, companies, ports).differences.includes('ETA'), eta);
  }
});

test('delivery dates below a label take precedence over dates in a forwarded mail header', () => {
  const raw = 'Sent: Monday, 30 November 2026 07:30\nVessel: SAMPLE EMAIL\nPort: Singapore\nETA\n18 – 22 NOV 2026 AGW\nETB/C\nTBC\nVLSFO: 350-470 MT';
  const actual = parse(raw);
  assert.equal(actual.eta, '18 - 22 nov 2026');
  assert.equal(actual.vlsfo, '350-470');
  assert.equal(formatEnquiryEta(actual.eta), '18 - 22 NOV');
  assert.equal(parse(raw.replace('18 – 22 NOV 2026 AGW', '18 – 22')).eta, '');
  assert.equal(parse(raw.replace('18 – 22 NOV 2026 AGW', '18 – 31 NOV 2026')).eta, '');
  assert.equal(parse(raw.replace('18 – 22 NOV 2026 AGW', 'ETA: 18 NOV 2026')).eta, '18 nov 2026');
  assert.equal(parse(raw.replace('18 – 22 NOV 2026 AGW', 'Singapore 18 NOV 2026\nRotterdam 22 NOV 2026')).eta, '');
});

test('a blank berth between arrival and sailing does not extend the requested ETA', () => {
  const raw = source.replace('ETA: 15-17 October', 'ETA:\n\n22-OCT-26\nETB:\n\nETS:\n23-OCT-26') + '\nREMARKS:\nSUPPLY RESTRICTIONS:';
  const arrival = parse(raw);
  assert.equal(arrival.eta, '22 oct');
  assert.equal(arrival.remarks, '');
  assert.equal(parse(raw.replace('22-OCT-26', '32-OCT-26')).eta, '');
  assert.equal(formatEnquiryEta(parse(raw.replace('ETS:', 'ETD:')).eta), '22 - 23 OCT');
  assert.equal(formatEnquiryEta(parse(raw.replace('ETB:', 'ETB: 22 OCT')).eta), '22 - 23 OCT');
  assert.equal(formatEnquiryEta(parse(raw.replace('ETB:', 'ETB:\nTBA')).eta), '22 - 23 OCT');
  const forwarded = source.replace('ETA: 15-17 October', 'ETA\n\n13 \u2013 17 NOV 2026 AGW\nETB/C\nBUNKERING CALL');
  const window = parse('Sent: 30 NOV 2026\n' + forwarded);
  assert.equal(window.eta, '13 - 17 nov 2026');
  assert.ok(!window.warnings.some(warning => warning.includes('delivery month')));
});

test('compact HSFO specifications preserve the order and the separate gas oil quantity', () => {
  const raw = source.replace('15-17 October', '27TH DEC 2026~6TH JAN 2027 IAGW')
    .replace('VLSFO: 450 MT', 'Supply quantity\uff1aHSFO380cst 650mt\uff1b\nLSMGO(<0.1%) 45mt.');
  const order = parse(raw);
  assert.equal(order.eta, '27 dec 2026 - 6 jan 2027');
  assert.deepEqual([order.hsfo, order.vlsfo, order.lsmgo], ['650', '', '45']);
  assert.match(formatEnquiry({ ...order, portName: 'Singapore', buyerName: '' }), /SG 27 DEC - 6 JAN \/ \*HSFO 650 MT\* \/ LSMGO 45 MT$/);
  assert.equal(parse(source.replace('VLSFO: 450 MT', '650 MT HSFO 380 cst')).hsfo, '650');
  for (const value of ['', '-650MT', '\n-650 MT', '650 KL', '650 CBM', '650 KG', '650 MT/HR']) {
    const held = parse(raw.replace('650mt', value));
    assert.equal(held.hsfo, '', value);
    assert.ok(held.warnings.some(warning => /positive|non-MT|HSFO quantity/.test(warning)), value);
  }
  const conflict = parse(raw + '\nHSFO380cst 800mt');
  assert.equal(conflict.hsfo, '');
  assert.ok(conflict.warnings.some(warning => /Conflicting HSFO/.test(warning)));
});

test('a delivery range split across lines retains or flags its end date', () => {
  for (const range of ['ETA: 15 OCT 2026\n- 17 OCT 2026', 'ETA: 15 OCT 2026 -\n17 OCT 2026', 'ETA\n15 OCT 2026\n- 17 OCT 2026']) {
    const actual = parse(source.replace('ETA: 15-17 October', range));
    assert.equal(formatEnquiryEta(actual.eta), '15 - 17 OCT', range);
    assert.match(actual.eta, /2026/, range);
  }
  const missingMonth = parse(source.replace('ETA: 15-17 October', 'ETA: 15 OCT 2026\n- 17 AGW'));
  assert.equal(missingMonth.eta, '');
  assert.ok(missingMonth.warnings.some(warning => /range is incomplete/.test(warning)));
});

test('yearless editing keeps known years for the same delivery months', () => {
  for (const [before, typed, expected] of [
    ['15 oct 2026', '16 OCT', '16 OCT 2026'],
    ['15 dec 2026', '9DEC', '9DEC 2026'],
    ['15 oct 2026', '15 OCT ', '15 OCT 2026'],
    ['15 - 17 oct 2026', '16 - 17 OCT', '16 - 17 OCT 2026'],
    ['28 feb 2028', '29 FEB', '29 FEB 2028'],
    ['25 dec 2026 - 10 jan 2027', '26 DEC - 10 JAN', '26 DEC 2026 - 10 JAN 2027'],
    ['15 oct 2026', '15 OCT 2027', '15 OCT 2027'],
    ['15 oct 2026', '15 NOV', '15 NOV'],
    ['15 oct 2026', '', ''],
  ]) assert.equal(retainEnquiryEtaYears(typed, before), expected, typed);
  assert.equal(formatEnquiryEta(retainEnquiryEtaYears('29 FEB', '28 feb 2028')), '29 FEB');
});

test('compact typed dates use the same formatting and validation as spaced dates', () => {
  for (const [input, display] of [['9DEC', '9 DEC'], ['13-15DEC', '13 - 15 DEC'], ['25DEC-10JAN', '25 DEC - 10 JAN']]) {
    assert.equal(formatEnquiryEta(input), display);
    assert.equal(formatEnquiryEta(parse(source.replace('15-17 October', input)).eta), display);
  }
  for (const input of ['9/12/26', '31FEB', '15-13DEC', '9DEC,10DEC', '9DEC-14']) {
    assert.equal(reviewEnquiryEta(input).eta, '', input);
    assert.ok(reviewEnquiryEta(input).warnings.length, input);
  }
});

test('explicit supplier email headings supply the vessel and bunkering point', () => {
  const raw = 'NAME OF VESSEL\t: SYNTHETIC SKY HANA\nBUNKERING POINT  : SINGAPORE\nETA : AROUND 11–13TH DEC\nBUNKER GRADE & SUPPLY QUANTITY : MGO 40.00MT / VLSFO 90.00MT';
  const result = parse(raw);
  assert.equal(result.vessel, 'SYNTHETIC SKY HANA');
  assert.equal(result.portId, 'sg');
  assert.equal(formatEnquiryEta(result.eta), '11 - 13 DEC');
  assert.equal(result.vlsfo, '90');
  assert.equal(result.lsmgo, '40');
  const conflicted = parse(raw + '\nBUNKERING POINT: ROTTERDAM');
  assert.equal(conflicted.portId, '');
  assert.ok(conflicted.warnings.some(warning => warning.startsWith('Several delivery ports')));
});

test('Date Spread wins over forwarded headers and a list of dates never becomes one ETA', () => {
  const raw = 'Sent: 23 November 2026 12:57\nSubject: Bunker enquiry / 1st December 2026 / VLSFO\n' +
    source.replace('ETA: 15-17 October', 'Date Spread : 1st December 2026') + '\nPrevious voyage 5 January 2026';
  const actual = parse(raw);
  assert.equal(actual.eta, '1 dec 2026');
  assert.equal(formatEnquiryEta(actual.eta), '1 DEC');
  assert.match(formatEnquiry({ ...actual, portName: 'Singapore', buyerName: '' }), /\/ SG 1 DEC \/ VLSFO/u);
  for (const text of ['23 nov, 1 dec, 5 jan 2026', '23 NOV, 2026, DEC 1', '2026-12-01, 2026-12-02']) {
    const date = reviewEnquiryEta(text);
    assert.equal(date.eta, '', text);
    assert.equal(date.display, '', text);
    assert.match(date.warnings.join(' '), /one delivery date|complete delivery date range/i);
  }
  assert.equal(reviewEnquiryEta('1 DEC, 2026').display, '1 DEC');
  const scheduled = parse(source.replace('ETA: 15-17 October', 'ETA: 15 October\nETD: 17 October'));
  assert.equal(formatEnquiryEta(scheduled.eta), '15 - 17 OCT');
});

test('an old automatic ETA can be restored while trader edits, the original capture and closed drafts are preserved', () => {
  const raw = source.replace('15-17 October', '1 DEC 2026');
  const capture = captureParserSnapshot(raw, parse(raw), companies, ports);
  capture.fields.eta = '23 nov, 1 dec, 5 jan 2026';
  capture.standardText = capture.standardText.replace('1 DEC', '23 NOV, 1 DEC, 5 JAN 2026');
  const warning = 'The delivery month is missing.';
  const draft = {
    status: 'draft' as const, workingText: raw,
    port: { id: 'sg', portName: 'Singapore', countryCode: 'SG', countryName: 'Singapore' },
    source: { rawText: raw, parsed: capture, parserVersion: 'prior-parser', inboxId: null },
    reviewed: { vessel: capture.fields.vessel, imo: capture.fields.imo, eta: capture.fields.eta, portId: 'sg', buyerText: null,
      buyerId: null, products: [], remarks: 'TRADER NOTES', rmk: false, viscosity: [], formattedText: capture.standardText + ' / TRADER NOTES',
      warnings: [warning, 'Confirm the HSFO quantity in MT.'] },
  };
  const restored = reviewSavedEnquiryEta(draft, '1 dec 2026');
  assert.equal(restored.eta, '1 dec 2026');
  assert.deepEqual(restored.warnings, ['Confirm the HSFO quantity in MT.']);
  assert.match(restored.preview!, /SG 1 DEC \/ VLSFO .* \/ TRADER NOTES/);
  assert.equal(capture.fields.eta, '23 nov, 1 dec, 5 jan 2026');
  assert.equal(reviewSavedEnquiryEta({ ...draft, workingText: raw + '\nEdited' }, '1 dec 2026').eta, capture.fields.eta);
  const closed = reviewSavedEnquiryEta({ ...draft, outcome: 'cancelled' }, '1 dec 2026');
  assert.equal(closed.eta, capture.fields.eta);
  assert.equal(closed.preview, draft.reviewed.formattedText);
  assert.equal(reviewSavedEnquiryEta({ ...draft, reviewed: { ...draft.reviewed, eta: '8 dec 2026' } }, '1 dec 2026').eta, '8 dec 2026');
});

test('month-first, adjacent month and year-end windows use one visible date format', () => {
  for (const [written, displayed] of [
    ['Oct-7-14th', '7 - 14 OCT'],
    ['13 DEC 2026–15 DEC', '13 - 15 DEC'],
    ['29 JUL - 2 AUG', '29 JUL - 2 AUG'],
    ['25 DEC - 10 JAN', '25 DEC - 10 JAN'],
    ['25 DEC 2026 - 10 JAN 2027', '25 DEC - 10 JAN'],
    ['2026-12-25 - 2027-01-10', '25 DEC - 10 JAN'],
  ]) {
    const actual = parse(source.replace('15-17 October', written));
    assert.equal(formatEnquiryEta(actual.eta), displayed, written);
    assert.ok(formatEnquiry({ ...actual, portName: 'Singapore', buyerName: '' }).includes('SG ' + displayed), written);
  }
  const dated = parse(source.replace('15-17 October', '8 NOV - 10 OCT'));
  assert.equal(dated.eta, '');
});

test('explicit slash day range stays supported and narrative specification years do not change ETA', () => {
  const actual = parse(source.replace('15-17 October', '1/5 aug') + '\nRemarks: ISO 8217:2024');
  assert.equal(actual.eta, '1 - 5 aug');
  assert.equal(actual.vlsfo, '450');
  assert.equal(parse(source + '\nNotes: report issued in December 2025').eta, '15 - 17 oct');
});

test('a January end year anchors December, preserving the full dates for confirmation', () => {
  for (const eta of ['30 DEC–05 JAN, 2027', '30 December - 5 January 2027']) {
    const parsed = parse(source.replace('ETA: 15-17 October', 'DATE : ' + eta));
    assert.equal(parsed.eta, '30 dec 2026 - 5 jan 2027');
    assert.equal(reviewEnquiryEta(eta).display, '30 DEC - 5 JAN');
    assert.deepEqual(reviewEnquiryEta(eta).warnings, []);
  }
  assert.equal(reviewEnquiryEta('32 DEC - 05 JAN 2027').eta, '');
  assert.equal(reviewEnquiryEta('30 NOV - 05 JAN 2027').eta, '');
});

test('year ordering and partially specified cross-year windows require review', () => {
  for (const eta of ['31 December 2026 - 2 January 2026', '31 December 2026 - 2 January', '2027-01-10 - 2026-12-25']) {
    const actual = parse(source.replace('15-17 October', eta));
    assert.equal(actual.eta, '', eta);
    assert.ok(actual.warnings.some(warning => /window/.test(warning)));
  }
  const dated = parse(source.replace('15-17 October', '2026-10-15'));
  const manual = formatEnquiry({ ...dated, eta: '2026-10-15', portName: 'Singapore', buyerName: companies[0].name });
  assert.deepEqual(compareEnquiryPreview(manual, dated, companies, ports), { matches: true, differences: [] });
});


test('RMK and viscosity source cautions remain visible without inventing product specifications', () => {
  for (const [text, term] of [['RMK', 'RMK'], ['r.m.k.', 'RMK'], ['RMK380', 'RMK'], ['120 CST', '120'], ['180cst', '180']] as const) {
    const actual = parse(source + `\nRemarks: ${text}`);
    assert.ok(actual.warnings.some(warning => warning.startsWith('WARNING:') && warning.includes(term)), text);
    assert.equal(actual.vlsfo, '450', text);
    assert.deepEqual(actual.vlsfoMaxRemarks, [], text);
    assert.equal(actual.rmk, false, text);
  }
  const combined = parse(source + '\nRemarks: No RMK required; VLSFO 120cst / 180cst');
  assert.ok(combined.warnings.some(warning => /^WARNING: 120 \/ 180 \/ RMK spotted/.test(warning)));
  assert.equal(combined.rmk, false);
  assert.deepEqual(combined.vlsfoMaxRemarks, []);
  assert.deepEqual(enquirySourceWarnings('VLSFO 1200 MT / HSFO 1800 MT'), []);
  assert.deepEqual(enquirySourceWarnings(source), []);
});

test('conflicting viscosities stay unselected and selecting a spec clears only its caution', () => {
  const actual = parse(source.replace('VLSFO: 450 MT', 'RMK380: 300 MT\nVLSFO: 450 MT 120 CST MAX / 180 CST MAX'));
  assert.equal(actual.rmk, true);
  assert.equal(actual.hsfo, '300');
  assert.equal(actual.vlsfo, '450');
  assert.deepEqual(actual.vlsfoMaxRemarks, []);
  assert.ok(actual.warnings.some(warning => /^WARNING: 120 \/ 180 \/ RMK spotted/.test(warning)));
  const original = enquirySourceWarnings('120 / 180 / RMK / CBM', true);
  assert.match(acknowledgeEnquiryCautions(original, false, ['180cst max'])[0], /^WARNING: 120 \/ RMK spotted/);
  const reviewed = acknowledgeEnquiryCautions(original, true, ['120cst max']);
  assert.match(reviewed[0], /^WARNING: 180 spotted/);
  assert.equal(reviewed[1], original[1]);
  assert.deepEqual(acknowledgeEnquiryCautions(enquirySourceWarnings('180'), false, ['180cst max']), []);
});

test('CBM cautions survive unit-only lines and compact quantities without silent MT conversion', () => {
  for (const product of ['VLSFO: 450 CBM', 'VLSFO: 450CBM', 'VLSFO: 450 c.b.m.', 'VLSFO: 450\nCBM', 'VLSFO: 450\nUnit: CBM', 'VLSFO\n450CBM']) {
    const actual = parse(source.replace('VLSFO: 450 MT', product));
    assert.equal(actual.vlsfo, '', product);
    assert.deepEqual(actual.products, [], product);
    assert.equal(actual.quantity, 0, product);
    const warnings = actual.warnings.filter(warning => /CBM|non-MT quantity unit/.test(warning));
    assert.equal(warnings.length, 1, product);
    assert.match(warnings[0], /^WARNING: CBM spotted\..*non-MT quantity unit/, product);
  }
  const standalone = parse(source + '\nCBM');
  assert.equal(standalone.vlsfo, '', 'unit-only source line also requires MT review');
  assert.ok(standalone.warnings.some(warning => /^WARNING: CBM spotted/.test(warning)));
  const narrative = parse(source + '\nRemarks: tank capacity given in CBM');
  assert.equal(narrative.vlsfo, '450', 'a narrative CBM mention warns but does not invent a quantity unit');
  assert.ok(narrative.warnings.some(warning => /^WARNING: CBM spotted/.test(warning)));
});

test('fuel delivery rates do not suppress genuine ordered MT or replace a grade quantity', () => {
  const actual = parse(source + '\nLSMGO: 70 MT\nMax delivery rate: VLSFO 150 CBM/HR and LSMGO 60 CBM per hour');
  assert.deepEqual([actual.vlsfo, actual.lsmgo], ['450', '70']);
  assert.ok(!actual.warnings.some(warning => warning.includes('non-MT quantity')));
  const volume = parse(source.replace('450 MT', '450 CBM') + '\nMax delivery rate: VLSFO 150 CBM/HR');
  assert.equal(volume.vlsfo, '');
  assert.ok(volume.warnings.some(warning => warning.includes('non-MT quantity')));
});

test('current Worksheet rules handle nonstandard vessel labels, demand port and SPEC/Qtty pairs', () => {
  const raw = 'Please quote for: MV CALIFORNIA\nIMO: 9074729\nDemand port: Singapore\nETA: 28 NOV 2026\nSPEC: VLSFO 380 CST\nQtty: 600 MT';
  const actual = parse(raw);
  assert.equal(actual.vessel, 'CALIFORNIA');
  assert.equal(actual.imo, '9074729');
  assert.equal(actual.portId, 'sg');
  assert.equal(actual.eta, '28 nov 2026');
  assert.equal(actual.vlsfo, '600');
  assert.equal(parse(raw.replace('Demand port: Singapore','At: SG')).portId, 'sg');
  assert.equal(parse(raw + '\nAt: Rotterdam').portId, '');
  for (const label of ['Qty:', 'Qtty:', 'Quantity:']) {
    const source = raw.replace('Qtty:', label);
    assert.equal(parse(source).vlsfo, '600', label);
    for (const value of ['-600 MT', '600 CBM', '600 kg']) {
      const result = parse(source.replace('600 MT', value));
      assert.equal(result.vlsfo, '', label + ' ' + value);
      assert.ok(result.warnings.some(warning => /positive|non-MT quantity unit/.test(warning)), label + ' ' + value);
    }
  }
  const invalid = parse(raw.replace('9074729', '9074728') + '\nRef: 9074729');
  assert.equal(invalid.imo, '');
  assert.equal(invalid.vessel, 'CALIFORNIA');
  assert.ok(invalid.warnings.some(warning => warning.includes('check digit')));
});

test('an ordinal on the second day of a compact range is a valid date window', () => {
  const actual = parse('MT SYNTHETIC VESSEL / SINGAPORE / 3-10TH DEC / VLSFO 230 MTS / LSMGO 40 MTS');
  assert.equal(actual.eta, '3 - 10 dec');
  assert.equal(actual.vlsfo, '230');
  assert.equal(actual.lsmgo, '40');
  assert.equal(formatEnquiry({ ...actual, portName: 'Singapore', buyerName: '' }),
    'SYNTHETIC VESSEL / SG 3 - 10 DEC / VLSFO 230 MT / LSMGO 40 MT');
  assert.equal(parse('MT SYNTHETIC VESSEL / SINGAPORE / DEC 3-10 / VLSFO 230 MTS').eta, '3 - 10 dec');
});

test('repeated MT units preserve both LSFO range endpoints while ISO editions and impossible dates stay out of quantities', () => {
  const template = [
    'NAME (IMO NO.): SAMPLE HORIZON IMO: 9319466',
    'VOYAGE NO: 2607',
    'BUNKER PORT: SINGAPORE',
    'ETA SINGAPORE: 16TH NOV–31ST NOV',
    'BUNKER QUANTITY AND SPECS:',
    'LSFO:950MT–1000MT',
    'LSMGO:20MT',
    'RMG380 (ISO 8217: 2010 (E) STANDARD) AND',
    'MGO – DMA (ISO 8217: 2010 (E) STANDARD).',
  ].join('\n');
  for (const range of ['950MT–1000MT', '950 MTS to 1,000 MTS', '950 MT / 1000 MT']) {
    const result = parse(template.replace('950MT–1000MT', range));
    assert.equal(result.vessel, 'SAMPLE HORIZON');
    assert.equal(result.imo, '9319466');
    assert.equal(result.portId, 'sg');
    assert.equal(result.vlsfo, '950-1000', range);
    assert.equal(result.lsmgo, '20');
    assert.equal(result.hsfo, '');
    assert.equal(result.eta, '');
    assert.ok(result.warnings.some(warning => warning.includes('31 NOV')));
    assert.ok(!result.warnings.some(warning => warning.includes('must be positive')));
  }
  assert.equal(parse(template.replace('31ST NOV', '30TH NOV')).eta, '16 - 30 nov');
  assert.equal(parse(template.replace('LSMGO:20MT\n', '')).lsmgo, '');
  assert.equal(parse(template.replace('950MT–1000MT', '-950MT–1000MT')).vlsfo, '');
  assert.equal(parse(template.replace('950MT–1000MT', '1000MT–950MT')).vlsfo, '');
  assert.equal(parse(template.replace('950MT–1000MT', '950MT–1000CBM')).vlsfo, '');
});

test('punctuated month ranges and explicit MT ranges retain both endpoints', () => {
  const dates = parse('Singapore 11th Jan.- 25th Jan. 2027');
  assert.equal(dates.eta,'11 - 25 jan 2027');
  assert.equal(parse('SGP / LSMG 200MTS').lsmgo,'200');
  assert.equal(parse('LSMG 200 litres').lsmgo,'');
  const fuel = parse('1) Qty: Min 210.000 MT Max 270.000 MT Description: ISO 8217:2010, Class RMG 380 cst Max 0,50% Sulphur\n2) Qty: Min 40.000 MT Max 75.000 MT Description: ISO 8217:2010, Class MGO DMA Max 0,10% Sulphur');
  assert.equal(fuel.vlsfo,'210-270');
  assert.equal(fuel.lsmgo,'40-75');
});
