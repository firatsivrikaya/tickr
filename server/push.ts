import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { JsonFile } from './jsonFile.ts';

export interface PushSubscriptionData {
  endpoint: string;
  keys?: { p256dh: string; auth: string };
}

export interface Jwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
}

export interface Vapid {
  publicKey: string;
  privateJwk: Jwk;
}

// A push service that doesn't answer can't hold up the other devices' alerts.
const SEND_MS = 10_000;
const MAX_SUBSCRIPTIONS = 100;
const JWT_LIFETIME_S = 12 * 3600;

const b64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

function rawPublicKey(jwk: Jwk) {
  return b64url(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x ?? '', 'base64url'), Buffer.from(jwk.y ?? '', 'base64url')]));
}

export function generateVapid(): Vapid {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateJwk = privateKey.export({ format: 'jwk' }) as Jwk;
  return { publicKey: rawPublicKey(privateJwk), privateJwk };
}

export function vapidJwt(endpoint: string, vapid: Vapid, subject: string, now = Date.now()) {
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + JWT_LIFETIME_S, sub: subject }));
  const key = createPrivateKey({ key: vapid.privateJwk, format: 'jwk' });
  // JWS ES256 needs the raw 64-byte r||s signature, not Node's default DER encoding.
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64url(signature)}`;
}

export function isSubscription(value: unknown): value is PushSubscriptionData {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const endpoint = (value as { endpoint?: unknown }).endpoint;
  if (typeof endpoint !== 'string' || endpoint.length > 2048) {
    return false;
  }
  try {
    return new URL(endpoint).protocol === 'https:';
  } catch {
    return false;
  }
}

export class PushService {
  private readonly vapid: Vapid;
  private readonly subject: string;
  private readonly file: JsonFile<PushSubscriptionData[]>;
  private readonly send: typeof fetch;
  private subscriptions: PushSubscriptionData[];
  private readonly keysSaved: Promise<void>;

  constructor(dataDir: string, subject = 'mailto:tickr@example.com', send: typeof fetch = fetch) {
    const keyFile = new JsonFile<Vapid | null>(join(dataDir, 'vapid.json'), { secret: true });
    const stored = keyFile.read(null);
    this.vapid = stored ?? generateVapid();
    this.keysSaved = stored ? Promise.resolve() : keyFile.write(this.vapid);
    this.subject = subject;
    this.send = send;
    this.file = new JsonFile(join(dataDir, 'push-subscriptions.json'), { secret: true });
    this.subscriptions = this.file.read([]);
  }

  async flush() {
    await Promise.all([this.keysSaved, this.file.write(this.subscriptions)]);
  }

  get publicKey() {
    return this.vapid.publicKey;
  }

  get count() {
    return this.subscriptions.length;
  }

  add(sub: PushSubscriptionData) {
    const next = [...this.subscriptions.filter((s) => s.endpoint !== sub.endpoint), { endpoint: sub.endpoint, keys: sub.keys }];
    this.subscriptions = next.slice(-MAX_SUBSCRIPTIONS);
    return this.file.write(this.subscriptions);
  }

  remove(endpoint: string) {
    this.subscriptions = this.subscriptions.filter((s) => s.endpoint !== endpoint);
    return this.file.write(this.subscriptions);
  }

  headers(endpoint: string, now = Date.now()) {
    return {
      Authorization: `vapid t=${vapidJwt(endpoint, this.vapid, this.subject, now)}, k=${this.vapid.publicKey}`,
      TTL: '86400',
      Urgency: 'high',
    };
  }

  async notify() {
    let delivered = 0;
    await Promise.all(
      this.subscriptions.map(async (sub) => {
        try {
          const res = await this.send(sub.endpoint, { method: 'POST', headers: this.headers(sub.endpoint), signal: AbortSignal.timeout(SEND_MS) });
          if (res.status === 404 || res.status === 410) {
            await this.remove(sub.endpoint);
          } else if (res.ok) {
            delivered++;
          } else {
            console.warn(`[push] ${new URL(sub.endpoint).host} answered ${res.status}`);
          }
        } catch (e) {
          console.warn(`[push] delivery failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }),
    );
    return delivered;
  }
}
