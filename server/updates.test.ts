import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newer, pack, unpack } from './updates.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

describe('updates', () => {
  it('orders versions by each number', () => {
    expect(newer('2026.10.27.1530', '2026.10.27.930')).toBe(true);
    expect(newer('2026.9.30.0', '2026.10.1.0')).toBe(false);
    expect(newer('2026.10.27.1530', '2026.10.27.1530')).toBe(false);
  });

  it('unpacks what was packed and signed', () => {
    const files = { 'release.json': Buffer.from('{}'), 'dist/assets/a.js': Buffer.from([0, 1, 255]) };
    const { bundle, signature } = pack(files, privateKey);
    expect(unpack(bundle, signature, pem)).toEqual(files);
  });

  it('refuses a bundle the key did not sign', () => {
    const { signature } = pack({ 'a.js': Buffer.from('1') }, privateKey);
    const forged = pack({ 'a.js': Buffer.from('2') }, generateKeyPairSync('ed25519').privateKey);
    expect(() => unpack(forged.bundle, signature, pem)).toThrow('not signed');
    expect(() => unpack(forged.bundle, forged.signature, pem)).toThrow('not signed');
  });

  it.each(['../evil.js', '/etc/x', 'a/../../b', 'a\\b'])('refuses a file outside the folder: %s', (path) => {
    const { bundle, signature } = pack({ [path]: Buffer.from('') }, privateKey);
    expect(() => unpack(bundle, signature, pem)).toThrow('outside its folder');
  });
});
