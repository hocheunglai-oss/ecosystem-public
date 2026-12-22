import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textLinks, namedLink, profileLinks, referenceTabTitle, splitSources } from '../src/lib/textLinks';

test('web links preserve case-sensitive paths and queries and leave punctuation outside', () => {
  const text = 'SEE (https://Example.test/PortData?Key=AbC), THEN www.example.test/report_(final).';
  const parts = textLinks(text);
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.deepEqual(parts.filter(part => part.href), [
    { text: 'https://Example.test/PortData?Key=AbC', href: 'https://Example.test/PortData?Key=AbC' },
    { text: 'www.example.test/report_(final)', href: 'https://www.example.test/report_(final)' },
  ]);
});

test('untrusted prose never becomes executable markup or a credential-bearing link', () => {
  const text = '<script>alert(1)</script> javascript:alert(1) data:text/html,evil https://user:secret@example.test/report https://';
  const parts = textLinks(text);
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.ok(parts.every(part => !part.href));
});

test('named links preserve exact destinations and cannot introduce unsafe addresses', () => {
  const url = 'https://Example.test/A(b)?Q=AbC!';
  assert.deepEqual(textLinks(namedLink('Rules', url)!), [{ text: 'Rules', href: url, named: true }]);
  const raw = namedLink('Rules', url)!;
  assert.deepEqual(splitSources('NOTE\n' + raw), { body: 'NOTE', sources: [{ name: 'Rules', url, raw }] });
  assert.equal(splitSources(raw + ' OTHER').body, raw + ' OTHER');
  for (const bad of ['javascript:alert(1)', 'https://user:pass@host/', 'https://a.test/>b', 'data:text/html,x'])
    assert.equal(namedLink('Rules', bad), undefined);
  assert.equal(namedLink('A]B', url), undefined);
  assert.equal(referenceTabTitle('UPLOADED DOCUMENTS', 'uploaded-documents'), 'Documents and Links');
  assert.equal(referenceTabTitle('Custom documents', 'uploaded-documents'), 'Custom documents');
});

test('references group exact links from cells, prose and feeds without changing case', () => {
  const href = 'https://Example.test/Ship-Rules';
  const links = profileLinks([{ title: 'Operations', blocks: [
    { id: 'a', type: 'text', title: 'Note', text: href },
    { id: 'b', type: 'table', title: 'Fuels', columns: [], rows: [{ id: 'r', cells: [namedLink('Guide', href)!, href] }] }
  ] }], [{ section: 'Key info', text: href.toLowerCase() }], [{ section: 'MPA', name: 'Fuel', href }]);
  assert.deepEqual(links, [
    { name: 'Guide', href, sections: ['Operations · Note', 'Operations · Fuels', 'MPA'] },
    { name: 'ship rules', href: href.toLowerCase(), sections: ['Key info'] }
  ]);
});
