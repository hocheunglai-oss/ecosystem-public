import type { VesselReference, ParserFixInput, ParserFixResult, ParserReportInput, ParserReportPage, ParserReportDetail, ParserReviewAnalysis, ParserReviewInput, ParserReviewIdentity, ParserScope } from '../../shared/parserService';
import { enquiryRequest } from './liveEnquiryRequest';
import { assertSessionAvailable } from './sessionGuard';
async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (body !== undefined) assertSessionAvailable();
  const response = await enquiryRequest(`/api/parser/${path}`, body, signal, 55_000);
  const data = await response.json().catch(() => ({ message: 'Parser service unavailable.' }));
  if (!response.ok) throw Object.assign(new Error(data.message ?? 'Parser request failed.'), { status: response.status, operationState: data.operationState });
  return data as T;
}
export const parserApi = {
  vessels: (names: string[], signal: AbortSignal) => request<VesselReference[]>('vessels', { dataMode: 'live', names }, signal),
  fix: (input: ParserFixInput, signal?: AbortSignal) => request<ParserFixResult>('fix', input, signal),
  report: (input: ParserReportInput, signal?: AbortSignal) => request<{ id: string; createdAt: string }>('reports', input, signal),
  reportDetail: (id: string, scope: ParserScope, signal?: AbortSignal) => { const query = new URLSearchParams({ id, dataMode: scope.dataMode, ...(scope.generation ? { generation: scope.generation } : {}) }); return request<ParserReportDetail>(`reports?${query}`, undefined, signal); },
  review: (input: ParserReviewInput, signal?: AbortSignal) => request<ParserReportDetail>('review', input, signal),
  reviewAi: (input: ParserReviewIdentity, signal?: AbortSignal) => request<ParserReviewAnalysis>('review-ai', input, signal),
  reports: (scope: ParserScope, cursor?: string, signal?: AbortSignal, stage: 'pending_user' | 'pending_ai' | 'reviewed' | 'all' = 'pending_user') => { const query = new URLSearchParams({ dataMode: scope.dataMode, stage, summary: 'true', limit: '25', ...(scope.generation ? { generation: scope.generation } : {}), ...(cursor ? { cursor } : {}) }); return request<ParserReportPage>(`reports?${query}`, undefined, signal); },
};
