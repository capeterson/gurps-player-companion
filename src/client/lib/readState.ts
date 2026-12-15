import { ApiError } from './api.ts';

/** The server said this viewer may no longer see the resource, so retained data must go. */
export function isAccessLostError(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** A read that is waiting for a connection: no request has failed, so no error exists. */
export function isReadPaused(query: { fetchStatus: 'fetching' | 'paused' | 'idle' }): boolean {
  return query.fetchStatus === 'paused';
}
