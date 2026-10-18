// A fingerprint of a script's text. An alert names the exact version it was created on, so the server runs that
// version even after the script is edited, and both sides can check an upload is the text it claims to be.
export function hashScript(source: string) {
  let a = 0x811c9dc5;
  let b = 0x2545f491;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export const SCRIPT_HASH = /^[0-9a-f]{16}$/;
export const MAX_SCRIPT_LENGTH = 200_000;
