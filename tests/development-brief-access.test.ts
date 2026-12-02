import test from 'node:test';
import assert from 'node:assert/strict';
import type { AccessUser, RolePreview } from '../shared/access';
import { canOpenDevelopmentBrief, feedbackPages, workspaceGroups, workspaceTitles } from '../src/workspaceNavigation';

const admin: AccessUser = {
  id: 'brief-admin', email: 'brief-admin@example.test', displayName: 'BRIEF ADMIN',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true,
  isManager: false, isSpcTrader: false, passwordChangeSuggested: false, revision: 1,
};

test('development brief requires the real active activated administrator outside every VIEW AS', () => {
  assert.equal(canOpenDevelopmentBrief(admin, null), true);
  for (const user of [null, { ...admin, isAdmin: false }, { ...admin, isActive: false }, { ...admin, activated: false }]) {
    assert.equal(canOpenDevelopmentBrief(user, null), false);
  }
  for (const role of ['admin', 'trader', 'spc-trader', 'manager', 'credit'] as const) {
    const preview: RolePreview = { role, officeId: 'HK', officeName: 'HONG KONG', readOnly: true };
    assert.equal(canOpenDevelopmentBrief(admin, preview), false);
  }
  assert.equal(canOpenDevelopmentBrief(admin, undefined as unknown as null), false, 'Missing preview authority fails closed');
});

test('development brief reuses the workspace title without entering ordinary trading menus', () => {
  assert.equal(workspaceTitles['development-brief'], 'DEVELOPMENT BRIEF');
  assert.ok(workspaceGroups.every(group => group.items.every(page => page.id !== 'development-brief')));
  assert.ok(feedbackPages.every(page => page.id !== 'development-brief'));
});
