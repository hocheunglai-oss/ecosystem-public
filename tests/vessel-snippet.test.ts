import assert from 'node:assert/strict';
import test from 'node:test';
import { vesselSnippet } from '../src/lib/vesselSnippet';

test('copied IMO answers and result titles suggest both fields, ignoring other identifiers', () => {
  for (const text of [
    'The IMO number for MSC NICOLE X is 9214898.\nMMSI: 636022661',
    'MSC Nicole X, Container Ship - IMO 9214898',
    'IMO 9214898 - MSC NICOLE X, Container Ship',
    'MSC NICOLE X (IMO: 9214898)',
    'Vessel MSC NICOLE X (IMO 9214898, MMSI 636022661)',
    'Vessel MSC NICOLE X (***IMO 9214898***, MMSI 636022661)',
    'MSC NICOLE X - IMO 9214898',
    'MSC NICOLE X IMO 9214898',
    'MSC NICOLE X (IMO 9214898)',
    'MSC NICOLE X (9214898)',
  ]) assert.deepEqual(vesselSnippet(text), { vessel: 'MSC NICOLE X', imo: '9214898' });
});
test('ambiguous, unlabelled and invalid snippets stay manual', () => {
  for (const text of [
    'MSC NICOLE X 9214898', 'MSC NICOLE X (9214897)', 'MSC NICOLE X (IMO: 9214897)', 'IMO 9214898',
    'MSC NICOLE X - IMO 9214898\nOTHER - IMO 9348986',
    'MSC NICOLE X - IMO 9214898\nOTHER - IMO 9214898',
    'MSC NICOLE X - IMO 9214898' + ' '.repeat(2000),
  ]) assert.equal(vesselSnippet(text), undefined);
});
