import assert from 'node:assert/strict';

// Only the read-only status check belongs to an ordinary SPC Settings visit.
export async function installSpeedBoardStatus(context, currentUser) {
  await context.route(url => url.pathname === '/api/access/spc-speed-board' && url.search === '?status=1', route => {
    assert.equal(route.request().method(), 'GET');
    assert.equal(route.request().headers()['x-eco-data-mode'], 'live');
    assert.ok(currentUser()?.isSpcTrader);
    return route.fulfill({ json: { latest: '1.4.2', storeId: null } });
  });
}
