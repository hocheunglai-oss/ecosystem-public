import { PLATFORM_BRIEF_PATH } from '../../shared/platformBrief.ts';
import { ecoPlatformBriefMaximumBytes, ecoPlatformBriefObjectPath } from '../../config/ecoPrivateStorage.mjs';

/** Only routing and integrity metadata belongs here, never private document content. */
export const platformBriefPath = PLATFORM_BRIEF_PATH;
export interface PlatformBriefAsset {
  readonly contentType: string;
  readonly size: number;
  readonly sha256: string;
}
export interface PlatformBriefManifest {
  readonly prefix: string;
  readonly assets: Readonly<Record<string, PlatformBriefAsset>>;
}
export const platformBriefMaximumBytes = ecoPlatformBriefMaximumBytes;
export const platformBriefObjectPath = ecoPlatformBriefObjectPath;
export function platformBriefContentType(name: string): string | null {
  if (name === 'index.html') return 'text/html';
  if (name === 'brief.css') return 'text/css';
  if (name === 'brief.js') return 'application/javascript';
  return /^assets\/[a-z0-9]+(?:-[a-z0-9]+)*\.png$/.test(name) ? 'image/png' : null;
}

// Immutable files are stored privately; each authenticated response verifies these pins.
export const platformBriefManifest = Object.freeze({
  prefix: 'versions/20261223-98a62f44c4646628c4e8',
  assets: Object.freeze({
  "index.html": {
    "contentType": "text/html",
    "size": 17562,
    "sha256": "35fa55c4cf55106f6897a609cfbb1ecaf0fba4dc4369c1b0dafc21f6807e677a"
  },
  "brief.css": {
    "contentType": "text/css",
    "size": 40091,
    "sha256": "d275f3f5e232688371c03b3ce73c27490720b4be923d3ab2f0f3811c346bee9c"
  },
  "brief.js": {
    "contentType": "application/javascript",
    "size": 4142,
    "sha256": "98abaf7095312efa2d6b56a5adbd16c0cee5708ee1f2ab25a996fff6de765436"
  },
  "assets/home.png": {
    "contentType": "image/png",
    "size": 1190612,
    "sha256": "616caf5ba9e6ebe6a2b2dfd1709943c8d7fffffa6a1012d1605c7755f0719ccd"
  },
  "assets/enquiries.png": {
    "contentType": "image/png",
    "size": 180400,
    "sha256": "b54db1cc8448be3e6a531e4b2ee8763cf60eea5220e32a54f41e13ccb3d841b1"
  },
  "assets/fixtures.png": {
    "contentType": "image/png",
    "size": 83078,
    "sha256": "1aee6c3aff5c137f6c36b61ee288e534a5c417c89d4ce6e9842185916b1a3efc"
  },
  "assets/fixture-editor.png": {
    "contentType": "image/png",
    "size": 83878,
    "sha256": "efe0e575f3a4fe3df6698a667dad65853f28de991fa804d6735dbe1355d17952"
  },
  "assets/lost-records.png": {
    "contentType": "image/png",
    "size": 89322,
    "sha256": "e3d22b1c13690a90e400002d9eee28dded8e51211014f982f09ef67991ab7fdf"
  },
  "assets/ports-suppliers.png": {
    "contentType": "image/png",
    "size": 309770,
    "sha256": "fb78fff5c552d8ba82cfd992baaee785915881f78ccfc538f6961f4cb3a9167b"
  },
  "assets/supplier-directory.png": {
    "contentType": "image/png",
    "size": 78883,
    "sha256": "78cb85d864d42d58ad9e75ee051c9fdd3161426229f19fbd97cdb0db1cb612ef"
  },
  "assets/supplier-profile.png": {
    "contentType": "image/png",
    "size": 105647,
    "sha256": "7ae31a5735895ab34b34e604b38645250e908732182f54c47619daf7ec56044b"
  },
  "assets/supplier-comparison.png": {
    "contentType": "image/png",
    "size": 114364,
    "sha256": "697f7854b958b4308f94e75b3d8fd03a897f60de016653cb05645ec982652656"
  },
  "assets/buyer-directory.png": {
    "contentType": "image/png",
    "size": 192969,
    "sha256": "b537023ac1cedc3c7dcb688f183cd7a281240bd3db37f29b2e17b686add159ae"
  },
  "assets/buyers-credit.png": {
    "contentType": "image/png",
    "size": 203113,
    "sha256": "eccffe5d3121056d7624f07cb7f7c8b7825adbba60a0d16c2648b95db9847f3f"
  },
  "assets/credit-requests.png": {
    "contentType": "image/png",
    "size": 109118,
    "sha256": "7e44d4e70ad46e8a372fdfc01c7d694100188ea0d01838c7e9cf33a5c32cb93b"
  },
  "assets/credit-request-detail.png": {
    "contentType": "image/png",
    "size": 141354,
    "sha256": "2b424eecaf9c3c04c9bded9349d569e956404959482e14843cf2c77e6c01420c"
  },
  "assets/access-overview.png": {
    "contentType": "image/png",
    "size": 164793,
    "sha256": "5875f640bb3f444008f968bb2ffeb89cc9d662c97a43fabf3ebd49c5766ef0f2"
  },
  "assets/enquiry-routes.png": {
    "contentType": "image/png",
    "size": 213564,
    "sha256": "6ccceaaffb2388efbe548fae5daa35d9b01b70fc43a9c96d0a5740514588a1d9"
  },
  "assets/credit-example.png": {
    "contentType": "image/png",
    "size": 541014,
    "sha256": "77eae1f23c77c2584f5c798751ebbf289ddcc72d8d48bf9291922a1a1b17e6ea"
  }
}),
}) satisfies PlatformBriefManifest;
export type PlatformBriefAssetName = keyof typeof platformBriefManifest.assets;
export const platformBriefAssetNames = Object.keys(platformBriefManifest.assets) as PlatformBriefAssetName[];
export const platformBriefAssetTypes = Object.freeze(Object.fromEntries(
  platformBriefAssetNames.map(name => [name, platformBriefManifest.assets[name].contentType]),
)) as Readonly<Record<PlatformBriefAssetName, string>>;
