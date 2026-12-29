import { assertSessionAvailable } from './sessionGuard';
import { assertLiveDataWritable } from './testWorkspaceGuard';

// Both reads and mutations are restricted to live sessions.
export function liveEnquiryRequest(url: string, input: unknown, signal: AbortSignal | undefined, timeout: number) {
  assertSessionAvailable(); assertLiveDataWritable();
  const deadline = AbortSignal.timeout(timeout);
  return fetch(url, {
    method: input ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Eco-Data-Mode': 'live', ...(input ? { 'Content-Type': 'application/json', 'X-Eco-Request': '1' } : {}) },
    body: input ? JSON.stringify(input) : undefined,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
}
