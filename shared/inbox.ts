/** Durable LIVE intake metadata, including a verified owned enquiry link when available. */
export interface IncomingEnquiry {
  id: string;
  providerMessageId: string;
  channel: 'whatsapp' | 'email' | 'manual';
  splitRequestId?: string;
  splitCount?: number;
  sender: string;
  owner: string;
  rawText: string;
  receivedAt: string;
  read: boolean;
  dismissed: boolean;
  subject?: string;
  enquiryId?: string;
  batchId?: string;
  batchSize?: number;
  batchPosition?: number;
}
export interface InboxPage { items: IncomingEnquiry[]; nextCursor: string | null; unreadCount: number; deliveryFailures?: number; deliveryFailureVersion?: number; dispatcherStalled?: true; remoteInvitationId?: string }
export type InboxAction = 'read' | 'dismiss' | 'read-batch' | 'dismiss-batch' | 'dismiss-all';
export interface InboxMutation { requestId: string; action: InboxAction; id?: string }
export interface InboxMutationResult {
  requestId: string;
  action: InboxAction;
  item: IncomingEnquiry | null;
  changedCount: number;
  unreadCount: number;
}
export const INBOX_PAGE_LIMIT = 50;
export const INBOX_TEXT_BYTES = 20_000;
