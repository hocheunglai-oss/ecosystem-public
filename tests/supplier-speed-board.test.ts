import test from 'node:test';
import assert from 'node:assert/strict';
// The board runs this module directly in Chrome.
import { amendment } from '../tools/eco-spc-speed-board/enquiry.js';
import {
  batch,
  duplicates,
  feedGroups,
  batchTitle,
  replyDraft,
  pending,
  supportsBoard,
  verifiedQuote,
} from '../tools/eco-spc-speed-board/model.js';

const normal = {
  id: 'a',
  text: 'EXAMPLE (9876543) / SG 9 DEC / VLSFO 90 MT / *COQ REQUIRED*',
  status: 'open',
  event: 'created',
  eventRevision: 0,
};
test('batch only open rows from a single email, ordered by receipt, keeping repeated vessel names', () => {
  const group = [3,1,2].map(n => ({...normal,id:'row'+n,batchId:'source',batchPosition:n,
    text:normal.text.replace('9 DEC',n+' DEC')}));
  const singles = [{...normal,batchId:'other'}, {...group[0],id:'closed',status:'lost'}];
  const grouped = feedGroups([...group,...singles]);
  assert.deepEqual(grouped.map(rows=>rows.map(r=>r.id)),[['row1','row2','row3'],['a'],['closed']]);
  assert.equal(batchTitle(grouped[0]), 'EXAMPLE · SG · 3 ENQUIRIES');
  assert.equal(feedGroups(group.slice(0,2)).length,2);
});
test('bulk reply is scoped to one routable batch in original order, even for repeated vessel details', () => {
  const rows = [3, 2, 1].map(n => ({ ...normal, id: 'r' + n, canReply: true,
    batchId: '10000000-0000-4000-8000-000000000001', batchPosition: n,
    text: n === 1 ? 'FIRST' : '*REPEATED*' }));
  assert.equal(replyDraft([{ ...normal, canReply: true }]), 'EXAMPLE (9876543) / SG 9 DEC / VLSFO 90 MT / COQ REQUIRED\n\n');
  assert.equal(replyDraft(rows), 'FIRST\nREPEATED\nREPEATED\n\n');
  for (const change of [{ canReply: false }, { status: 'postponed' }, { batchPosition: 3 },
    { batchId: '10000000-0000-4000-8000-000000000002' }]) {
    assert.equal(replyDraft([rows[0], { ...rows[1], ...change }]), '');
  }
});
test('selected replies require the same verified owner and group, including within a batch', () => {
  const a = { ...normal, canReply: true, replyScope: '1'.repeat(32), text: 'FIRST' };
  const b = { ...a, id: 'b', text: 'SECOND' };
  assert.equal(replyDraft([a,b]), 'FIRST\nSECOND\n\n');
  for (const change of [{replyScope:'2'.repeat(32)}, {replyScope:undefined}, {id:a.id}, {canReply:false}])
    assert.equal(replyDraft([a,{...b,...change}]), '');
  const rows = Array.from({length:6},(_,i)=>({...a,id:'r'+i,batchId:'10000000-0000-4000-8000-000000000002',
    batchPosition:i+1,text:String(i+1)}));
  assert.equal(replyDraft([rows[5],rows[0],rows[3]]),'1\n4\n6\n\n');
  assert.equal(replyDraft([rows[0], {...rows[4],replyScope:'2'.repeat(32)}]),'');
});
test('open enquiries match by IMO and per-grade quantity, with exact taking priority', () => {
  for (const [label, text] of [
    ['DUP-EXACT', normal.text],
    ['DUP-EXACT', 'RENAMED (9876543) / SG 1 NOV / VLSFO *180CST MAX* 90.0 MT / *BIMCO*'],
    ['DUP-PARTIAL', normal.text.replace('90 MT', '100 MT')],
    ['DUP-PARTIAL', normal.text.replace('VLSFO', 'LSMGO')],
    ['DUP-PARTIAL', normal.text + ' / HSFO 10 MT'],
    [undefined, normal.text.replace('9876543', '9876544')],
    [undefined, normal.text.replace(' (9876543)', '')],
    [undefined, normal.text.replace('90 MT', 'XX MT')],
  ] as const) {
    const other = { ...normal, id: 'b', text };
    assert.equal(duplicates([normal, other]).get('a'), label);
    assert.equal(duplicates([normal, other]).get('b'), label);
    assert.equal(duplicates([normal, { ...other, status: 'lost' }]).size, 0);
  }
  const a = { ...normal, text: normal.text + ' / RMK 900-1,200 MT' };
  const b = { ...a, id: 'b', text: a.text.replace('1,200', '1,100') };
  const c = { ...a, id: 'c', text: 'OTHER (9876543) / SG 8 NOV / HSFO 900 – 1200 MT / VLSFO 90 MT' };
  for (const rows of [[a, b, c], [c, a, b]]) {
    const labels = duplicates(rows);
    assert.equal(labels.get('a'), 'DUP-EXACT');
    assert.equal(labels.get('b'), 'DUP-PARTIAL');
    assert.equal(labels.get('c'), 'DUP-EXACT');
  }
});
test('amendments go alone until the current trader acknowledges the specific commercial revision', () => {
  const edit = {
    ...normal,
    event: 'amend',
    eventRevision: 3,
    previousText: normal.text.replace('9 DEC', '8 DEC').replace('90 MT', '50 MT'),
  };
  assert.equal(pending(edit, { a: 2 }), true);
  assert.equal(amendment(edit).heading, 'AMENDED (ETA, VLSFO QUANTITY)');
  assert.equal(
    batch([edit], {}, 'Opening'),
    '*AMENDED (ETA, VLSFO QUANTITY)*\nEXAMPLE (9876543) / SG *9 DEC* / VLSFO *90 MT* / COQ REQUIRED',
  );
  assert.equal(batch([edit, normal], {}, 'Opening'), '');
  assert.equal(batch([edit], { a: 3 }, 'Opening'), 'Opening\n\n' + normal.text);
  assert.equal(batch([normal, { ...normal, id: 'b' }], {}, ''), normal.text);
  assert.equal(batch([{ ...normal, status: 'cancelled' }], {}, ''), '');
  const rename = { ...edit, previousText: normal.text.replace('EXAMPLE', 'OLD NAME') };
  assert.match(amendment(rename).marked[0], /^\*EXAMPLE\* \(9876543\)/);
});
test('amendment headings describe specific grades and keep cancelled quantities out of the message', () => {
  const vessel = 'TEST SHIP (9876543) / SG 9 DEC / ';
  const previousText = vessel + 'VLSFO 250 MT / LSMGO 40 MT';
  assert.equal(amendment({ previousText, text: vessel + 'VLSFO 250 MT' }).message,
    '*AMENDED (LSMGO CANCELLED)*\n' + vessel + 'VLSFO 250 MT');
  assert.equal(amendment({ previousText, text: vessel + 'LSMGO 20-30 MT' }).message,
    '*AMENDED (LSMGO QUANTITY, VLSFO CANCELLED)*\n' + vessel + 'LSMGO *20-30 MT*');
  assert.equal(amendment({ previousText, text: vessel + '*HSFO 90 MT* / VLSFO *180CST MAX* 250 MT / LSMGO 40 MT / *COQ REQUIRED*' }).message,
    '*AMENDED (ADDITIONAL GRADE, VLSFO SPECIFICATION, ADDITIONAL REMARKS)*\n' + vessel +
    '*HSFO 90 MT* / *VLSFO 180CST MAX* 250 MT / LSMGO 40 MT / *COQ REQUIRED*');
  assert.equal(amendment({ previousText, text: previousText.replace('TEST SHIP (9876543)', 'TEST NEW (9876544)') }).message,
    '*AMENDED (VESSEL NAME, IMO)*\n*TEST NEW* (*9876544*) / SG 9 DEC / VLSFO 250 MT / LSMGO 40 MT');
});

test('Brent requires an attributed, fresh, delayed ICE quote and a valid series', () => {
  const now = Date.now();
  const q = {
    source: 'ICE',
    verified: true,
    contract: 'Jan27',
    updatedAt: new Date(now).toISOString(),
    delayedMinutes: 15,
    price: 80,
    change: 0,
    changePercent: 0,
    points: [80, 81],
  };
  assert.deepEqual(verifiedQuote({ crude: q }, now), q);
  for (const change of [
    { source: 'other' },
    { price: 999 },
    { verified: false },
    { delayedMinutes: 0 },
    { points: [] },
    { updatedAt: new Date(now - 3600001).toISOString() },
  ])
    assert.equal(verifiedQuote({ crude: { ...q, ...change } }, now), null);
});

test('a newer required Chrome build stops the board even on the same feed version', () => {
  assert.ok(supportsBoard('1.12.0', '1.2.0'));
  assert.ok(supportsBoard('1.1', '1.1.0'));
  assert.equal(supportsBoard('1.0.12', '1.1.0'), false);
  assert.equal(supportsBoard('1.1.0', 'invalid'), false);
});
