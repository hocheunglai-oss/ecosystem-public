import { PLATFORM_BRIEF_PATH } from '../../shared/platformBrief.ts';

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
export const platformBriefMaximumBytes = 4 * 1024 * 1024;
export const platformBriefObjectPath = /^versions\/[a-z0-9][a-z0-9-]{0,79}\/(?:index\.html|brief\.css|brief\.js|assets\/[a-z0-9]+(?:-[a-z0-9]+)*\.png)$/;
export function platformBriefContentType(name: string): string | null {
  if (name === 'index.html') return 'text/html';
  if (name === 'brief.css') return 'text/css';
  if (name === 'brief.js') return 'application/javascript';
  return /^assets\/[a-z0-9]+(?:-[a-z0-9]+)*\.png$/.test(name) ? 'image/png' : null;
}

// Immutable files are stored privately; each authenticated response verifies these pins.
export const platformBriefManifest = Object.freeze({
  prefix: 'versions/20261130-9152500553aff52190bc',
  assets: Object.freeze({
  "index.html": {
    "contentType": "text/html",
    "size": 23626,
    "sha256": "bfb69ccae8ad425942fae73e22d936ad7f9fe64f61156b42136a6ecf6bfc4872"
  },
  "brief.css": {
    "contentType": "text/css",
    "size": 4566,
    "sha256": "881cdf9eb891fd790678a874e7e000af6a91a8a0c8e5398fcbd8085d1ae52925"
  },
  "brief.js": {
    "contentType": "application/javascript",
    "size": 1499,
    "sha256": "97fcbff356fbc474bd87b7fa93b29bb9182f7a45d5fbf23f959076cd88fc55f0"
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
    "size": 173010,
    "sha256": "dca86b68ec7e67ca770d3ff1cb75ce992a76b7096af066a7ba723335a35fc9f7"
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
    "size": 186789,
    "sha256": "4545bdfe10fb3fb26cb7765b19802738d717f6d29024fc69dec016831e92e299"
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
  }
}),
}) satisfies PlatformBriefManifest;
export type PlatformBriefAssetName = keyof typeof platformBriefManifest.assets;
export const platformBriefAssetNames = Object.keys(platformBriefManifest.assets) as PlatformBriefAssetName[];
export const platformBriefAssetTypes = Object.freeze(Object.fromEntries(
  platformBriefAssetNames.map(name => [name, platformBriefManifest.assets[name].contentType]),
)) as Readonly<Record<PlatformBriefAssetName, string>>;
