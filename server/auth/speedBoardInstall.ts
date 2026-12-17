import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { spcSpeedBoardPackageFiles } from '../../config/spcSpeedBoard.ts';
import { boardVersion } from '../../tools/eco-spc-speed-board/version.js';
import type { AuthConfig } from './config.ts';

export async function speedBoardInstall(config: AuthConfig, headers: Headers, status: boolean): Promise<Response> {
  const listing = config.speedBoardStoreUrl && URL.parse(config.speedBoardStoreUrl);
  const storeId = listing && listing.origin === 'https://chromewebstore.google.com' &&
    !listing.username && !listing.password && /^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/.exec(listing.pathname)?.[1];
  if (status) {
    // The packaged build may still be awaiting review. Only advertise a confirmed Store release.
    const version = storeId ? config.speedBoardStoreVersion
      : JSON.parse(await readFile('tools/eco-spc-speed-board/manifest.json', 'utf8')).version;
    return Response.json({ storeId: storeId || null, latest: boardVersion(version) ? version : null }, { headers });
  }
  if (listing && storeId) {
    headers.set('Location', listing.origin + listing.pathname);
    return new Response(null, { status: 302, headers });
  }

  const files = await Promise.all(spcSpeedBoardPackageFiles.map(async ([source, name]) =>
    ['ECO-SPC-Speed-Board/' + name, await readFile(source)] as const));
  headers.set('Content-Type', 'application/zip');
  headers.set('Content-Disposition', 'attachment; filename="ECO-SPC-Speed-Board.zip"');
  return new Response(Uint8Array.from(zipSync(Object.fromEntries(files))), { headers });
}
