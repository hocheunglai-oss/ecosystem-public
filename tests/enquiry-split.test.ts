import test from 'node:test';
import assert from 'node:assert/strict';
import { lineBreaks, obviousBreaks, splitParts } from '../shared/enquirySplit.ts';
import { parseSplitOrder } from '../src/lib/parseSplitOrder.ts';

const parse = (raw: string) => parseSplitOrder(raw,[],[{id:'port-singapore',name:'Singapore',code:'SGSIN'}],'2027-01-01');

test('sequential mixed-spacing list numbers are not part of ship names or IMOs',()=>{
  const raw = [1,2,3].map(i=>i+', SAMPLE '+(i+4)+' / 9319466 / ETA 13 Jan SGP / LSMGO 190MTS').join('\r\n');
  const parts=splitParts(raw,obviousBreaks(raw));
  assert.equal(parts.join(''),raw);
  assert.deepEqual(parts.map(part=>parse(part).vessel),['SAMPLE 5','SAMPLE 6','SAMPLE 7']);
  for (const p of parts.map(parse)) {
    assert.equal(p.imo,'9319466');
    assert.equal(p.portId,'port-singapore');
    assert.deepEqual(p.products,[{grade:'LSMGO',quantityText:'190'}]);
  }
});

test('separate vessel lines preserve greeting, multiple grades, duplicate text and an incomplete year for review',()=>{
  const first='SAMPLE EAST // SINGAPORE BUNKER ONLY // 07TH-08TH JAN 2027 // LSFO (180CST) 420mt // LSMGO 60mt';
  const last='SAMPLE WEST // SINGAPORE // 05TH-08TH JAN 202 // LSMGO 90mt';
  const raw=['Please offer',first,first,last].join('\n\n');
  const parts=splitParts(raw,obviousBreaks(raw));
  assert.equal(parts.length,3);
  assert.equal(parts.join(''),raw);
  assert.deepEqual(parse(parts[0]).products,[{grade:'VLSFO',quantityText:'420'},{grade:'LSMGO',quantityText:'60'}]);
  assert.equal(parse(parts[2]).eta,'');
  assert.match(parse(parts[2]).warnings.join(' '),/Incomplete year/);
  assert.deepEqual(obviousBreaks(first),[]);
  assert.deepEqual(obviousBreaks('SAMPLE EAST\n1. VLSFO 100MT\n2. LSMGO 30MT'),[]);
});

test('AI boundaries are ordered existing nonempty lines, never rewritten content',()=>{
  const raw='試験 A\r\n100MT\n\nTEST B\nLSMGO 80MT';
  assert.deepEqual(splitParts(raw,lineBreaks(raw,[3])),['試験 A\r\n100MT\n\n','TEST B\nLSMGO 80MT']);
  for (const wrong of [null,[1],[5],[2.1],[3,3],[4,2],['Vessel']]) assert.throws(()=>lineBreaks(raw,wrong));
});
