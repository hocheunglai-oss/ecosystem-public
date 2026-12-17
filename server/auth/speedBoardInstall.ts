import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { spcSpeedBoardPackageFiles } from '../../config/spcSpeedBoard.ts';

export async function speedBoardInstall(storeListing: string | undefined, headers: Headers): Promise<Response> {
  const listing = storeListing && URL.parse(storeListing);
  if (listing && listing.origin === 'https://chromewebstore.google.com' &&
      !listing.username && !listing.password && /^\/detail\/(?:[^/]+\/)?[a-p]{32}\/?$/.test(listing.pathname)) {
    headers.set('Location', listing.origin + listing.pathname);
    return new Response(null, { status: 302, headers });
  }

  const files = await Promise.all(spcSpeedBoardPackageFiles.map(async ([source, name]) =>
    ['ECO-SPC-Speed-Board/' + name, await readFile(source)] as const));
  headers.set('Content-Type', 'application/zip');
  headers.set('Content-Disposition', 'attachment; filename="ECO-SPC-Speed-Board.zip"');
  return new Response(Uint8Array.from(zipSync(Object.fromEntries(files))), { headers });
}
