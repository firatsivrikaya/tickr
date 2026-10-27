import { sign, verify, type KeyObject } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

export type Files = Record<string, Buffer>;

export function newer(a: string, b: string) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) {
      return (x[i] ?? 0) > (y[i] ?? 0);
    }
  }
  return false;
}

export function pack(files: Files, key: KeyObject) {
  const entries = Object.entries(files).map(([path, data]) => [path, data.toString('base64')]);
  const bundle = gzipSync(JSON.stringify(Object.fromEntries(entries)));
  return { bundle, signature: sign(null, bundle, key).toString('base64') };
}

const safe = (path: string) => /^[\w.-]+(\/[\w.-]+)*$/.test(path) && !path.split('/').includes('..');

export function unpack(bundle: Buffer, signature: string, publicKey: string): Files {
  if (!verify(null, bundle, publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('The update is not signed by tickr');
  }
  const entries = Object.entries(JSON.parse(gunzipSync(bundle).toString('utf8')) as Record<string, string>);
  if (!entries.every(([path]) => safe(path))) {
    throw new Error('The update has a file outside its folder');
  }
  return Object.fromEntries(entries.map(([path, data]) => [path, Buffer.from(data, 'base64')]));
}
