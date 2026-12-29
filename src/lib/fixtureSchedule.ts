import type { CommercialEnquirySummary } from '../../shared/commercialEnquiries.ts';
import { fixtureEtaRange, isFixtureDate, type FixtureSchedule } from '../../shared/fixtureWorkflow.ts';
import { reviewEnquiryEta } from './parser.ts';
import { reportingDate } from './reportingDate.ts';

const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const calendarDay = (year: number, month: string, day: string) =>
  [year, String(months.indexOf(month) + 1).padStart(2, '0'), day.padStart(2, '0')].join('-');

export function fixtureSchedule(enquiry: Pick<CommercialEnquirySummary, 'createdAt' | 'eta'>): FixtureSchedule | null {
  const created = Date.parse(enquiry.createdAt);
  if (!Number.isFinite(created)) return null;
  const date = reportingDate.format(created);
  const reviewed = reviewEnquiryEta(enquiry.eta, date);
  return resolvedSchedule(reviewed, date);
}

export function etaInputText(reviewed: ReturnType<typeof reviewEnquiryEta>, date: string) {
  const schedule = resolvedSchedule(reviewed, date);
  if (!schedule) return reviewed.display;
  const start = schedule.eta.slice(0, 4);
  const end = schedule.etaEnd?.slice(0, 4);
  if (!end || start === end) return reviewed.display + ' ' + start;
  return reviewed.display.replace(' - ', ' ' + start + ' - ') + ' ' + end;
}

function resolvedSchedule(reviewed: ReturnType<typeof reviewEnquiryEta>, date: string) {
  if (!reviewed.display || !isFixtureDate(date)) return null;

  // The reviewed display groups days in the same month. The stored ETA retains any explicit years.
  const [from, to = from] = reviewed.display.split(' - ');
  const [lastDay, lastMonth] = to.split(' ');
  const [firstDay, firstMonth = lastMonth] = from.split(' ');
  const years = reviewed.eta.match(/\b\d{4}\b/g)?.map(Number) ?? [];
  const year = Number(date.slice(0, 4));
  const distance = (y: number) => Math.abs(Date.parse(calendarDay(y, firstMonth, firstDay)) - Date.parse(date));
  const startYear = years[0] ?? [year, year - 1, year + 1].sort((a, b) => distance(a) - distance(b))[0];
  const endYear = years[1] ?? startYear + Number(firstMonth === 'DEC' && lastMonth === 'JAN');
  const eta = calendarDay(startYear, firstMonth, firstDay);
  const range = fixtureEtaRange(eta, calendarDay(endYear, lastMonth, lastDay));
  return isFixtureDate(eta) && range ? { date, eta, ...range, etaReviewed: false } : null;
}
