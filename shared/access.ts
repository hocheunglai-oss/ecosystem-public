export const spcSpeedBoardInstallPath = '/api/access/spc-speed-board';

export interface AccountSetup {
  started: boolean;
  passwordChanged: boolean;
  pending: boolean;
  complete: boolean;
  groups: string[];
}
export interface SetupRoster {
  items: { id: string; name: string; email: string; state: Omit<AccountSetup, 'groups'> }[];
}
export interface AccessUser {
  setup?: AccountSetup;
  remoteInvitation?: { id: string; name: string };
  id: string;
  email: string;
  displayName: string;
  phone?: string;
  officeId: string;
  officeName: string;
  isAdmin: boolean;
  isSpcTrader: boolean;
  isManager: boolean;
  isActive: boolean;
  activated: boolean;
  passwordChangeSuggested: boolean;
  revision: number;
  /** Current-session capabilities returned by authenticated SQL; absent means denied. */
  capabilities?: { appearancePreview: boolean; testWorkspace: boolean };
}
export interface AccessOffice { id: string; name: string }
export interface UserAccessUpdate {
  id: string;
  expectedRevision: number;
  displayName: string;
  phone?: string;
  officeId: string;
  isAdmin: boolean;
  isSpcTrader: boolean;
  isManager: boolean;
  isActive: boolean;
}

export interface UserAccessCreate {
  requestId: string;
  email: string;
  displayName: string;
  phone: string;
  officeId: string;
  isAdmin: boolean;
  isManager: boolean;
  isSpcTrader: boolean;
  isActive: boolean;
  administratorPassword: string;
}
export interface UserAccessDelete {
  requestId: string;
  id: string;
  expectedRevision: number;
  administratorPassword: string;
}
/** Remove phone formatting only; letters, extra + signs and extensions still fail validation. */
export function normalizeAccessPhone(value: string): string {
  return value.trim().replace(/[\s().\p{Dash_Punctuation}]/gu, '');
}
export interface UserPasswordReset {
  requestId: string;
  id: string;
  expectedRevision: number;
  newPassword: string;
  administratorPassword: string;
}

export type AccessRole = 'admin' | 'trader' | 'spc-trader' | 'manager' | 'credit';
const roleLabels = { admin: 'Admin', trader: 'Normal trader', 'spc-trader': 'SPC Trader', manager: 'Manager', credit: 'Credit' };
export function roleLabel(role: AccessRole, officeId?: string) {
  return role === 'manager' && officeId === 'CREDIT' ? 'Credit Manager' : roleLabels[role];
}

export interface AccessSession { user: AccessUser }

export const profileFields = ['Name', 'Office', 'Email', 'SPC WhatsApp group'] as const;
export type ProfileField = typeof profileFields[number];
export type ProfileChangeInput = {requestId: string; field: ProfileField; value: string};
export type PhoneChangeStatus = 'pending' | 'approved' | 'declined' | 'superseded';
export interface PhoneChangeRequest {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  officeName: string;
  field?: ProfileField | 'WhatsApp phone';
  currentValue?: string;
  requestedValue?: string;
  currentPhone?: string;
  requestedPhone?: string;
  status: PhoneChangeStatus;
  requestedAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}
export interface PhoneChangeInput { requestId: string; phone: string }
export interface PhoneChangeReview { id: string; decision: 'approve' | 'decline' }
