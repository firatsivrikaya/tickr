import type { Health } from '../shared/health.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';

export function createHealthApi(read: () => Health): Handler {
  return async (req, res) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/api/health') {
      return false;
    }
    if (req.method !== 'GET') {
      return sendError(res, new HttpError(405, 'Method not allowed'));
    }
    return sendJson(res, 200, read());
  };
}
