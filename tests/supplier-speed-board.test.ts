import test from 'node:test';
import assert from 'node:assert/strict';
// The board runs this module directly in Chrome.
import { amendment } from '../tools/eco-spc-speed-board/enquiry.js';
import {
  batch,
  duplicates,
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
test('active enquiry duplicate and identity warnings follow SPC priority without merging bookings', () => {
  const variations = [
    ['DUPLICATE', normal.text],
    ['DUP EX QTY', normal.text.replace('90 MT', '100 MT')],
    ['CHECK IMO', normal.text.replace('9876543', '9876544')],
    ['CHECK VSL NAME', normal.text.replace('EXAMPLE', 'NEW NAME')],
    [undefined, normal.text.replace('9 DEC', '1 NOV')],
    [undefined, normal.text.replace('COQ REQUIRED', 'BIMCO')],
  ];
  for (const [label, text] of variations) {
    const other = { ...normal, id: 'b', text };
    assert.equal(duplicates([normal, other]).get('a'), label);
    assert.equal(duplicates([normal, { ...other, status: 'lost' }]).size, 0);
  }
  assert.equal(
    duplicates([
      normal,
      { ...normal, id: 'b', text: normal.text.replace('90 MT', '120 MT') },
      { ...normal, id: 'c' },
    ]).get('a'),
    'DUPLICATE',
  );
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
