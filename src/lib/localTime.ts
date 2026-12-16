const offices = new Map(Object.entries({
  'HONG KONG': 'Asia/Hong_Kong', FRANCE: 'Europe/Paris', GREECE: 'Europe/Athens',
  ITALY: 'Europe/Rome', JAPAN: 'Asia/Tokyo', KOREA: 'Asia/Seoul', MONACO: 'Europe/Monaco',
  SINGAPORE: 'Asia/Singapore', UAE: 'Asia/Dubai', USA: 'America/New_York', VIETNAM: 'Asia/Ho_Chi_Minh',
}));

// CREDIT and legacy office groups have no geographic office. Keep ECO's reporting zone.
export const officeTimeZone = (office?: string) => offices.get(office?.trim().toUpperCase() ?? '') ?? 'Asia/Hong_Kong';
export const timeZones = [...new Set([...offices.values(), 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].sort();
export const zoneLabel = (zone: string) => zone.replaceAll('_', ' ').replaceAll('/', ' / ');

export function notificationTime(timeZone: string, now = new Date()) {
  const calendar = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  // Use the previous calendar date even on 23- and 25-hour days.
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone }).formatToParts(now);
  const part = (key: string) => Number(parts.find(p => p.type === key)?.value);
  const today = calendar.format(now);
  const yesterday = new Date(Date.UTC(part('year'), part('month') - 1, part('day') - 1))
    .toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  return (stamp: string) => {
    const date = Date.parse(stamp);
    if (!Number.isFinite(date)) return '—';
    const day = calendar.format(date);
    return day === today ? clock.format(date) : day === yesterday ? 'Yesterday' : day;
  };
}
