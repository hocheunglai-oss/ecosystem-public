import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationTime, officeTimeZone, timeZones } from '../src/lib/localTime.ts';

test('ECO office times follow local daylight saving and default to Hong Kong for non-geographic groups', () => {
  assert.equal(officeTimeZone('USA'), 'America/New_York');
  assert.equal(officeTimeZone('Singapore'), 'Asia/Singapore');
  assert.equal(officeTimeZone('CREDIT'), 'Asia/Hong_Kong');
  assert.ok(timeZones.includes('America/New_York'));
  for (const [month, expected] of [['01', '07:30'], ['07', '08:30']]) {
    const stamp = `2026-${month}-16T12:30:00Z`;
    assert.equal(notificationTime(officeTimeZone('USA'), new Date(stamp))(stamp), expected);
  }
});

test('enquiry labels use the selected calendar day at local midnight and New Year', () => {
  const now = new Date('2026-12-31T16:02:00Z');
  const hk = notificationTime('Asia/Hong_Kong', now);
  assert.equal(hk('2026-12-31T16:00:00Z'), '00:00');
  assert.equal(hk('2026-12-31T15:59:59Z'), 'Yesterday');
  assert.equal(hk('2026-12-30T15:59:59Z'), '30 Dec 2026');
  assert.equal(notificationTime('America/New_York', now)('2026-12-31T15:59:59Z'), '10:59');
  assert.equal(hk('invalid'), '—');
});

test('yesterday is correct across both New York clock changes', () => {
  const spring = notificationTime('America/New_York', new Date('2026-03-09T04:05:00Z'));
  assert.equal(spring('2026-03-08T05:10:00Z'), 'Yesterday');
  const fall = notificationTime('America/New_York', new Date('2026-11-02T04:50:00Z'));
  assert.equal(fall('2026-11-01T04:10:00Z'), '00:10');
  assert.equal(fall('2026-11-01T03:59:00Z'), 'Yesterday');
});
