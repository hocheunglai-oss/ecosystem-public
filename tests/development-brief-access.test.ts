import test from 'node:test';
import assert from 'node:assert/strict';
import type { AccessUser } from '../shared/access';
import { canOpenDevelopmentBrief, feedbackPages, workspaceGroups, workspaceTitles } from '../src/workspaceNavigation';

const admin: AccessUser = {
  id: 'brief-admin', email: 'brief-admin@example.test', displayName: 'BRIEF ADMIN',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true,
  isManager: false, isSpcTrader: false, passwordChangeSuggested: false, revision: 1,
};

test('development brief requires the real active activated administrator', () => {
  assert.equal(canOpenDevelopmentBrief(admin), true);
  for (const user of [null, { ...admin, isAdmin: false }, { ...admin, isActive: false }, { ...admin, activated: false }]) {
    assert.equal(canOpenDevelopmentBrief(user), false);
  }
});

test('development brief reuses the workspace title without entering ordinary trading menus', () => {
  assert.equal(workspaceTitles['development-brief'], 'DEVELOPMENT BRIEF');
  assert.ok(workspaceGroups.every(group => group.items.every(page => page.id !== 'development-brief')));
  assert.ok(feedbackPages.every(page => page.id !== 'development-brief'));
});
