import { isAlert, type Alert, type AlertChange } from '../shared/alerts.ts';
import { MAX_SCRIPT_LENGTH } from '../shared/scripts.ts';
import type { AlertService } from './alertService.ts';
import { HttpError, openEventStream, readJson, sendError, sendJson, type Handler } from './http.ts';
import { isSubscription, type PushService } from './push.ts';

const MAX_ALERTS = 10_000;

function parseChange(body: unknown): AlertChange {
  const { set, remove } = (body ?? {}) as Partial<AlertChange>;
  if (!Array.isArray(remove) || remove.length > MAX_ALERTS || !remove.every((id) => typeof id === 'string')) {
    throw new HttpError(400, 'Invalid alerts');
  }
  return { set: parseAlerts(set), remove };
}

function parseAlerts(body: unknown): Alert[] {
  if (!Array.isArray(body) || body.length > MAX_ALERTS || !body.every(isAlert)) {
    throw new HttpError(400, 'Invalid alerts');
  }
  const ids = new Set(body.map((a) => a.id));
  if (ids.size !== body.length) {
    throw new HttpError(400, 'Duplicate alert ids');
  }
  return body.map(({ id, symbol, condition, price, repeat, active, message, created, fired, expires, line, study }) => ({
    id,
    symbol,
    condition,
    price,
    repeat,
    active,
    message,
    created,
    fired,
    expires,
    line: line && {
      t1: line.t1,
      p1: line.p1,
      t2: line.t2,
      p2: line.p2,
      reach: line.reach,
      offset: line.offset,
      log: line.log,
      hours: line.hours,
      daily: line.daily,
      drawingId: line.drawingId,
      part: line.part,
      label: line.label,
    },
    study: study && {
      id: study.id,
      params: Object.fromEntries(Object.entries(study.params)),
      ...(study.texts ? { texts: study.texts } : {}),
      label: study.label,
      series: [...study.series],
      subject: study.subject,
      target: study.target,
      value: study.value,
      interval: study.interval,
      hours: study.hours,
      onClose: study.onClose,
      script: study.script,
    },
  }));
}

export function createAlertsApi(service: AlertService, push: PushService): Handler {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path !== '/api/alerts' && !path.startsWith('/api/alerts/') && !path.startsWith('/api/push/') && !path.startsWith('/api/scripts/')) {
      return false;
    }
    const route = `${req.method} ${path}`;
    try {
      switch (route) {
        case 'GET /api/alerts':
          return sendJson(res, 200, service.snapshot());
        case 'PATCH /api/alerts': {
          const alerts = service.change(parseChange(await readJson(req)));
          return sendJson(res, 200, { alerts, missingScripts: service.missingScripts() });
        }
        case 'DELETE /api/alerts/log':
          service.clearLog();
          return sendJson(res, 200, { log: [] });
        case 'GET /api/alerts/latest':
          return sendJson(res, 200, service.latest());
        case 'GET /api/alerts/stream': {
          let unsubscribe = () => {};
          const send = openEventStream(req, res, () => unsubscribe());
          send('snapshot', service.snapshot());
          unsubscribe = service.subscribe(send);
          return true;
        }
        case 'GET /api/push/key':
          return sendJson(res, 200, { key: push.publicKey });
        case 'POST /api/push/subscription': {
          const body = await readJson(req, 16_384);
          if (!isSubscription(body)) {
            throw new HttpError(400, 'Invalid push subscription');
          }
          await push.add(body);
          return sendJson(res, 201, { ok: true });
        }
        case 'DELETE /api/push/subscription': {
          const body = await readJson(req, 16_384);
          if (!isSubscription(body)) {
            throw new HttpError(400, 'Invalid push subscription');
          }
          await push.remove(body.endpoint);
          return sendJson(res, 200, { ok: true });
        }
      }
      const script = /^\/api\/scripts\/([0-9a-f]{16})$/.exec(path);
      if (script && req.method === 'PUT') {
        const body = (await readJson(req, MAX_SCRIPT_LENGTH * 4 + 1024)) as { source?: unknown } | null;
        service.addScript(script[1], body?.source);
        return sendJson(res, 200, { ok: true });
      }
      if (script) {
        throw new HttpError(405, 'Method not allowed');
      }
      const known = ['/api/alerts', '/api/alerts/log', '/api/alerts/latest', '/api/alerts/stream', '/api/push/key', '/api/push/subscription'];
      throw new HttpError(known.includes(path) ? 405 : 404, known.includes(path) ? 'Method not allowed' : 'Not found');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
