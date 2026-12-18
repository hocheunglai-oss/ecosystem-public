import test from 'node:test';
import assert from 'node:assert/strict';
import { emailHtmlText } from '../server/inbox-email/html.ts';
import { emailEnquiries } from '../server/inbox-email/enquiries.ts';
import { parseEnquiry } from '../src/lib/parser.ts';

function fields(raw: string) {
  const {vessel, portId, eta, hsfo, vlsfo, lsmgo} = parseEnquiry(raw, [], [{id:'sg',name:'Singapore',code:'SGSIN'}], '2026-10-01');
  return [vessel, portId, eta, hsfo, vlsfo, lsmgo];
}
const a = 'Vessel: ALPHA\nPort: SG\nETA: 16 Oct\nVLSFO 120 MT';
const b = 'Vessel: BRAVO\nPort: Singapore\nETA: 17 Oct\nLSMGO 40 MT';
const expected = [['ALPHA','sg','16 oct','','120',''],['BRAVO','sg','17 oct','','','40']];

test('headerless mixed-port Outlook rows isolate vessels, group grades and ignore empty or quoted rows', () => {
  const rows = [
    ['ALPHA','SPORE','16.Oct','120','VLSFO 0.5%'],
    ['CHARLIE','BUSAN','18.Oct','800','VLSFO 0.5%'],
    ['','','','',''],
    ['ALPHA','SPORE','16.Oct','250','HSFO 3.5%'],
    ['BRAVO','SGSIN','17.Oct','40','MGO 0.1%'],
    ['','SG','18.Oct','100','HSFO'],
  ];
  const table = '<table>' + rows.map(cells => '<tr><td><p>' + cells.join('</p></td><td><p>') + '</p></td></tr>').join('') + '</table>';
  const html = '<script>not content</script><div style="display:none">ignored</div><p>Quote:</p>' + table +
    '<p>From: historical sender</p>' + table.replaceAll('ALPHA','HISTORY');
  const text = emailHtmlText(html);
  assert.doesNotMatch(text, /not content|ignored/);
  const result = emailEnquiries(text, [], 'RE: prices');
  assert.deepEqual(result.map(fields), [['ALPHA','sg','16 oct','250','120',''],expected[1]]);
  assert.doesNotMatch(result.join(''), /CHARLIE|HISTORY|800/);
  assert.deepEqual(emailEnquiries(rows.slice(0,5).flat().join('\n\n')).map(fields), result.map(fields));
});

test('column headers, range quantities and distinct delivery dates survive conversion', () => {
  const source = ['Port\tETA\tVessel\tVLSFO\tLSMGO','Singapore\t16 Oct\tALPHA\t120-150 MT\t20',
    'SGP\t17 Oct\tALPHA\tNil\t30','Pusan\t18 Oct\tBRAVO\t200\t30'].join('\n');
  assert.deepEqual(emailEnquiries(source).map(fields), [
    ['ALPHA','sg','16 oct','','120-150','20'], ['ALPHA','sg','17 oct','','','30'],
  ]);
  assert.deepEqual(emailEnquiries('Vessel\tPort\tETA\tGrade\tQty\nALPHA\tSG\t16 Oct\tVLSFO\t120').map(fields), [expected[0]]);
});

test('units in amount headers and separate columns stay attached to quantities, with row-specific terms', () => {
  for (const [title, unit] of [['Qty (BBL)',''],['Volume (m3)',''],['Quantity','KL'],['Qty (MT)','']]) {
    const source = 'Vessel\tPort\tETA\tGrade\t' + title + '\tUoM\tRemarks\n' +
      'ALPHA\tSG\t16 Oct\tVLSFO\t350\t' + unit + '\tMax sulphur 0.1%; only after 18:00\n' +
      'BRAVO\tSG\t17 Oct\tLSMGO\t210\t' + unit + '\tBy barge';
    const [a,b] = emailEnquiries(source);
    assert.match(a,/Remarks: Max sulphur 0\.1%; only after 18:00/);
    assert.doesNotMatch(a,/By barge/);
    assert.match(b,/Remarks: By barge/);
    assert.doesNotMatch(b,/sulphur/);
    const {vlsfo,warnings} = parseEnquiry(a,[],[{id:'sg',name:'Singapore',code:'SGSIN'}]);
    assert.equal(vlsfo,title==='Qty (MT)'?'350':'');
    assert.equal(warnings.some(w=>w.includes('non-MT')),title!=='Qty (MT)');
  }
});

test('plain requests split on new vessels, not on a second fuel, and keep their own port', () => {
  for (const source of [
    a + '\n\n' + b,
    '1. MV ALPHA\nSG\nETA: 16 OCT\nVLSFO 120 MT\n2. MV BRAVO\nSingapore\nETA: 17 OCT\nLSMGO 40 MT',
    'ALPHA / sg 16 oct / vlsfo 120mts\nBRAVO / sg 17 oct / lsmgo 40mts',
    'ALPHA / sg 16 oct / vlsfo 120mts; BRAVO / sg 17 oct / lsmgo 40mts',
    'ALPHA 16 Oct SG VLSFO 120 MT\nBRAVO 17 Oct SG LSMGO 40 MT',
    'Port: Singapore\nVessel: ALPHA\nETA: 16 Oct\nVLSFO 120 MT\nVessel: BRAVO\nETA: 17 Oct\nLSMGO 40 MT',
    'Please quote the following for Singapore\n1. ALPHA 16 Oct VLSFO 120 MT\n2. BRAVO 17 Oct LSMGO 40 MT',
    'Alpha\nSingapore\nETA: 16 Oct\nVLSFO 120 MT\n\nBravo\nSingapore\nETA: 17 Oct\nLSMGO 40 MT',
    a + '\nVessel: CHARLIE\nPort: Shanghai\nHSFO 900 MT\n' + b,
  ]) assert.deepEqual(emailEnquiries(source).map(fields), expected);
  assert.deepEqual(emailEnquiries(a + '\nLSMGO 25 MT').map(fields), [['ALPHA','sg','16 oct','','120','25']]);
  assert.deepEqual(emailEnquiries(a + '; LSMGO 25 MT').map(fields), [['ALPHA','sg','16 oct','','120','25']]);
  assert.deepEqual(emailEnquiries(a + '\nVessel: BRAVO\nETA: 17 Oct\nLSMGO 40 MT').map(fields), [expected[0]]);
  assert.deepEqual(emailEnquiries('Port: Singapore\n' + a + '\n' + b.replace('Singapore','Busan')).map(fields), [expected[0]]);
  assert.deepEqual(emailEnquiries(a, [a,b]).map(fields), expected);
  assert.deepEqual(emailEnquiries(emailHtmlText('<div style="white-space: pre-wrap">' + a + '\n' + b + '</div>')).map(fields), expected);
});

test('a staff forward may have a cover but replies do not resurrect historical requests', () => {
  const history = '\nFrom: older sender\n' + b;
  assert.deepEqual(emailEnquiries('FYI\nFrom: sender\nSubject: Quote\n' + a + history, [], 'FW: Quote'), [a]);
  assert.deepEqual(emailEnquiries('Thanks' + history, [], 'RE: Quote'), []);
  assert.deepEqual(emailEnquiries('FYI\nFrom: sender\nSubject: RE: quote\nThanks' + history, [], 'FW: RE: Quote'), []);
  assert.deepEqual(emailEnquiries(a.replace('SG','Busan') + history), []);
  assert.deepEqual(emailEnquiries(emailHtmlText('<p>Thanks</p><blockquote>' + b + '</blockquote>'), [], 'RE: Quote'), []);
});

test('port filter is local to each request and can be expanded without changing extraction', () => {
  for (const text of ['Vessel: SINGAPORE\nVLSFO 40 MT', 'Vessel: ONE\nBuyer: Singapore\nVLSFO 45 MT',
    a.replace('SG','SG / Busan'), a.replace('SG','Unknown'), 'Vessel: ONE\nVLSFO 50 MT\nRegards\nSingapore',
    'Subject: Singapore\n' + a.replace('SG','Busan')]) assert.deepEqual(emailEnquiries(text), []);
  const foreign = a.replace('SG','Pusan');
  assert.deepEqual(emailEnquiries(foreign, [], 'Singapore'), []);
  assert.deepEqual(emailEnquiries(foreign, [], '', ['Singapore','Busan']), [foreign]);
});

test('oversized batches fail before any enquiry can be submitted', () => {
  const many = Array.from({length:61}, (_,i) => a.replace('ALPHA','ALPHA ' + i));
  assert.throws(() => emailEnquiries(many.join('\n')), /response_oversized/);
  assert.equal(emailEnquiries(many.slice(1).join('\n')).length,60);
  assert.throws(() => emailEnquiries(a + '\n' + 'x'.repeat(20001)), /response_oversized/);
});

test('only a visible forward starting with Outlook mail headers survives signature filtering', () => {
  const wrap = (html: string) => '<div id="x_Signature">' + html + '</div>';
  const headers = '<p>From: Client</p><p>Sent: Monday</p><p>To: Desk</p><p>Subject: Quote</p>';
  const order = '<pre>' + a + '</pre>';
  const forward = wrap(headers + order);
  for (const html of [wrap(order), wrap('<p>From: Desk</p>' + order), wrap('<p>Regards</p>' + headers + order),
    '<div hidden>' + forward + '</div>', forward.replace('id=', 'style="display:none" id='),
    '<section id="Signature">' + headers + order + '</section>']) assert.equal(emailHtmlText(html), '');
  assert.deepEqual(emailEnquiries(emailHtmlText(forward)), [a]);
  assert.deepEqual(emailEnquiries(emailHtmlText('<p>Thanks</p>' + forward), [], 'RE: prices'), []);
  assert.deepEqual(emailEnquiries(emailHtmlText(order.replace('SG','Busan') + forward)), []);
  assert.deepEqual(emailEnquiries(emailHtmlText(forward + '<p>From: History</p><pre>' + b + '</pre>')), [a]);
});
