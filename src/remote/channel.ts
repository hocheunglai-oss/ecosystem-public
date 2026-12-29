import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';

// Only public keys leave each tab. A reconnect always needs a new invitation.
const curve = { name: 'ECDH', namedCurve: 'P-256' };
function encode(bytes: Uint8Array) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}
function decode(value: string) { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }

export async function createEndpoint() {
  const keys = await crypto.subtle.generateKey(curve, false, ['deriveKey']);
  const key = encode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
  return {
    key,
    async connect(peer: string, id: string, controller: boolean) {
      const publicKey = await crypto.subtle.importKey('raw', decode(peer), curve, false, []);
      const secret = await crypto.subtle.deriveKey({ name: 'ECDH', public: publicKey }, keys.privateKey,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const context = (control: boolean, sequence: number) => strToU8(JSON.stringify([id, control, sequence]));
      return {
        async seal(value: string, sequence: number) {
          const data = strToU8(value);
          if (data.length > 4_000_000) throw new Error('Screen too large');
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(controller, sequence) },
            secret, deflateSync(data, { level: 3 }));
          return encode(iv) + encode(new Uint8Array(ciphertext));
        },
        async open(value: string, sequence: number) {
          const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(value.slice(0, 16)),
            additionalData: context(!controller, sequence) }, secret, decode(value.slice(16)));
          return JSON.parse(strFromU8(inflateSync(new Uint8Array(data), { out: new Uint8Array(controller ? 4_000_000 : 64000) })));
        },
      };
    },
  };
}
