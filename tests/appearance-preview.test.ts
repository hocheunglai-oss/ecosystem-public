import test from 'node:test';
import assert from 'node:assert/strict';
import { canPreviewAppearance } from '../shared/appearancePreview';
import type { AccessUser } from '../shared/access';
const owner: AccessUser = {id:'owner-fixture',email:'owner@example.test',displayName:'Owner Fixture',officeId:'hk',officeName:'Hong Kong',isAdmin:true,isManager:false,isSpcTrader:false,isActive:true,activated:true,passwordChangeSuggested:false,revision:1,capabilities:{appearancePreview:true,testWorkspace:true}};
test('appearance previews require the real active administrator and explicit server capability',()=>{
  assert.equal(canPreviewAppearance(owner),true);
  assert.equal(canPreviewAppearance({...owner,email:'changed@example.test'}),true,'Email is not the authority.');
  for(const user of [null,undefined,{...owner,capabilities:undefined},{...owner,capabilities:{appearancePreview:false,testWorkspace:true}}, {...owner,capabilities:{appearancePreview:'true',testWorkspace:true} as never}, {...owner,isAdmin:false}, {...owner,isActive:false},{...owner,activated:false}]) assert.equal(canPreviewAppearance(user),false);
});
