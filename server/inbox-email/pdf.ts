/// <reference path="../official-tables/pdf-worker.d.ts" />
import type { PDFPageProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api.js';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 10;
const MAX_CHARS = 60_000;

interface Run { text: string; x: number; y: number; width: number; height: number }

function formatRows(runs: Run[]): string {
  // A table may be painted column by column, with small baseline differences in a row.
  runs.sort((a, b) => a.y - b.y);
  const lines: string[] = [];
  for (let start = 0; start < runs.length;) {
    const first = runs[start];
    let end = start + 1;
    while (end < runs.length && runs[end].y - first.y <= Math.min(first.height, runs[end].height) * 0.3) end++;
    const row = runs.slice(start, end).sort((a, b) => a.x - b.x);
    let line = row[0].text;
    for (let i = 1; i < row.length; i++) {
      const prev = row[i - 1], next = row[i];
      const gap = next.x - prev.x - prev.width;
      const em = Math.min(prev.height, next.height);
      line += (gap >= em ? '\t' : gap >= em * 0.13 ? ' ' : '') + next.text;
    }
    lines.push(line);
    start = end;
  }
  return lines.join('\n');
}

async function pageText(page: PDFPageProxy, remaining: number): Promise<string> {
  const viewport = page.getViewport({ scale: 1 / page.userUnit });
  const runs: Run[] = [];
  let items = 0, chars = 0;
  // Bound even empty positioning items, without collecting the whole PDF.js stream.
  const reader = page.streamTextContent().getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const item of (value as TextContent).items) {
        if (++items > 2 * MAX_CHARS) throw new Error();
        if (!('str' in item)) continue;
        const { str, transform, width, height } = item;
        chars += str.length;
        if (chars > 2 * MAX_CHARS || /[\p{Cc}\p{Cs}\p{Co}\uFFFD]/u.test(str)) throw new Error();
        const text = str.trim();
        if (!text) continue;
        remaining -= text.length;
        const [x, y] = viewport.convertToViewportPoint(transform[4], transform[5]);
        if (remaining < 0 || ![x, y, width, height].every(Number.isFinite) || height <= 0) throw new Error();
        runs.push({ text, x, y, width, height });
      }
    }
  } catch {
    // PDF.js requires an Error for cancellation; a closed worker sink may never acknowledge it.
    void reader.cancel(new Error()).catch(() => {});
    throw new Error();
  } finally {
    reader.releaseLock();
  }
  const text = formatRows(runs);
  if (!/[\p{L}\p{N}]/u.test(text)) throw new Error();
  return text;
}

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BYTES) throw new Error();
    const data = new Uint8Array(bytes); // PDF.js may transfer the buffer.
    const file = Buffer.from(data.buffer);
    // PDF.js can recover partial documents even with stopAtErrors enabled.
    const eof = file.lastIndexOf('%%EOF');
    if (file.toString('latin1', 0, 5) !== '%PDF-' || eof < 0 || /\S/.test(file.toString('latin1', eof + 5))) throw new Error();

    // Literal import registers the in-process Node worker and makes it traceable on Vercel.
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({
      data, stopAtErrors: true, verbosity: VerbosityLevel.ERRORS,
      useWorkerFetch: false, useSystemFonts: false, disableFontFace: true,
      enableXfa: false, useWasm: false,
    });
    try {
      const pdf = await task.promise;
      if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > MAX_PAGES) throw new Error();
      let result = '';
      for (let n = 1; n <= pdf.numPages; n++) {
        if (n > 1) result += '\n\n';
        result += await pageText(await pdf.getPage(n), MAX_CHARS - result.length);
        if (result.length > MAX_CHARS) throw new Error();
      }
      return result;
    } finally {
      await task.destroy();
    }
  } catch {
    throw new Error('PDF text extraction failed');
  }
}
