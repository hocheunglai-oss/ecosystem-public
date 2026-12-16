import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPdfText } from '../server/inbox-email/pdf.ts';
import { emailEnquiries } from '../server/inbox-email/enquiries.ts';
import { parseEnquiry } from '../src/lib/parser.ts';

// ASCII-only, in-memory fixtures with a real cross-reference table.
function pdf(...pages: string[]): Buffer {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (globalThis.__ecoPdfAction = true;) >> >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((stream, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]),
  ];
  let file = '%PDF-1.7\n';
  const offsets = objects.map((object, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`;
  return Buffer.from(file + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

function at(text: string, x = 40, y = 700) {
  return `BT /F1 12 Tf ${x} ${y} Td (${text}) Tj ET\n`;
}

async function rejects(bytes: Uint8Array) {
  await assert.rejects(extractPdfText(bytes), { name: 'Error', message: 'PDF text extraction failed' });
}

test('readable forms in one document are scoped separately and nil grades are not requested', async () => {
  const form = (name:string, port:string) => at('Vessel: ' + name) + at('Port / Berth : ' + port,40,680) +
    at('Delivery Date / ETA / ETS : 12.11.- 15.11.2026',40,660) + at('HSFO : Nil',40,640) + at('VLSFO : 135 MT',40,620);
  const text = await extractPdfText(pdf(form('ALPHA','Busan'),form('BRAVO','Singapore')));
  const items = emailEnquiries('See attached', [text]);
  assert.equal(items.length,1);
  const {vessel,portId,eta,vlsfo,hsfo} = parseEnquiry(items[0],[],[{id:'sg',name:'Singapore',code:'SGSIN'}]);
  assert.deepEqual([vessel,portId,eta,vlsfo,hsfo],['BRAVO','sg','12 - 15 nov 2026','135','']);
});

test('reads positioned columns in visual row order and separates pages without running actions or fetching', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected request'); });
  const bytes = pdf(
    at('Item') + at('Sample One', 40, 675) + at('Count', 220, 701) + at('42', 220, 675),
    at('Second page'),
  );
  const original = Buffer.from(bytes);
  assert.equal(await extractPdfText(bytes), 'Item\tCount\nSample One\t42\n\nSecond page');
  assert.deepEqual(bytes, original);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(Object.hasOwn(globalThis, '__ecoPdfAction'), false);
});

test('a blank, image-only or broken page fails the entire document without exposing input', async () => {
  for (const stream of ['', at('   '), 'q 50 0 0 50 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID A EI Q', '/Missing Do']) {
    await rejects(pdf(at('Fictional private text'), stream, at('Last page')));
  }
  await rejects(Buffer.from('%PDF-1.7\nfictional private data\n%%EOF'));
  await rejects(pdf(at('Truncated')).subarray(0, -6));
  await rejects(Buffer.concat([Buffer.from('not PDF'), pdf(at('Text'))]));
});

test('accepts exactly 4 MiB and ten pages but never truncates larger documents', async () => {
  const pages = Array.from({ length: 10 }, (_, i) => at(String(i)));
  const file = pdf(...pages);
  const padded = Buffer.concat([file, Buffer.alloc(4 * 1024 * 1024 - file.length, 32)]);
  assert.equal(await extractPdfText(padded), '0\n\n1\n\n2\n\n3\n\n4\n\n5\n\n6\n\n7\n\n8\n\n9');
  await rejects(Buffer.concat([padded, Buffer.from(' ')]));
  await rejects(pdf(...pages, at('Extra page')));
});

test('the character budget includes newlines and page separators', async () => {
  // 300 lines of 99 characters plus 299 line breaks fit inside the media box.
  const page = Array.from({ length: 300 }, (_, i) =>
    `BT /F1 2 Tf 40 ${700 - i * 2} Td (${'A'.repeat(99)}) Tj ET\n`).join('');
  assert.equal((await extractPdfText(pdf(page, page))).length, 60_000);
  await rejects(pdf(page, page.replace('AAA', 'AAAA')));
  await rejects(pdf(page, page, at('More')));
  await rejects(pdf(page, page, page.repeat(4)));
});
