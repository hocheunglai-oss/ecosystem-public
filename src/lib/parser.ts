import { extractEnquiryPort, isEnquiryBuyerLabel, isEnquiryPortLabel, parseEnquiryWorksheetGuess } from '../vendor/fcuno/lib/enquiryWorksheetParser.ts'
import { normalizeIndexedEnquiryPort, normalizePortKey } from '../vendor/fcuno/lib/enquiryPortIndex.ts'
import { normalizeSpcPort, parseSpcEnquiryText, spcFuelInputValue } from '../vendor/fcuno/lib/spcEnquiryText.ts'
import { detectAttentionTerms, detectSpcCautionTerms, formatSpcCautionWarning, normalizeHsfoViscosity, normalizeRepeatedMassRanges } from '../vendor/fcuno/lib/enquiryShortener.ts'
import { parseProductQuantity } from '../../shared/productQuantity.ts'
import type { EnquiryProduct } from './model.ts'

export type ParserCompany = { id: string; name: string; aliases: string[] }
export type ParserPort = { id: string; name: string; code: string }
export type ProductFields = { hsfo?: string; vlsfo?: string; lsmgo?: string }
export type ParsedEnquiry = {
  vessel: string
  imo: string
  buyerText: string
  buyerId: string
  portId: string
  eta: string
  hsfo: string
  vlsfo: string
  lsmgo: string
  remarks: string
  rmk: boolean
  vlsfoMaxRemarks: string[]
  products: EnquiryProduct[]
  grade: string
  quantity: number
  price: number
  margin: number
  warnings: string[]
  confidence: 'high' | 'medium' | 'low'
}

export const fuelKeys = ['hsfo', 'vlsfo', 'lsmgo'] as const
const cleanKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const gradePattern = /\b(VLSFO|VSLFO|LSMFO|LSFO|HSFO|HFO|IFO|RMK|LSMGO|MGO|DMA|DMB|MDO|LSGO)\b/gi
const canonicalGrade = (value: string) => /^(?:VLSFO|VSLFO|LSMFO|LSFO)$/i.test(value)
  ? 'VLSFO' : /^(?:HSFO|HFO|IFO|RMK)$/i.test(value) ? 'HSFO' : 'LSMGO'
const gradesIn = (text: string) => Array.from(text.matchAll(gradePattern), match => canonicalGrade(match[1]))
function conflictingEntries(keys: string[], lookup: (key: string) => { id: string }[]) {
  return new Set(keys.map(key => {
    const matches = lookup(key)
    return matches.length === 1 ? `id:${matches[0].id}` : `text:${key}`
  })).size > 1
}
const unsupportedUnitPattern = /(?<![A-Za-z])(?:c\s*\.?\s*b\s*\.?\s*m|m3|m³|k\s*\.?\s*l|kg|kilograms?|lit(?:er|re)s?|bbls?|barrels?|gallons?)(?![A-Za-z0-9])/i
const flowRatePattern = new RegExp('\\b\\d[\\d,.]*(?:\\s*[-~]\\s*\\d[\\d,.]*)?\\s*(?:' +
  unsupportedUnitPattern.source + '|mts?)\\s*(?:/|\\bper\\b)\\s*(?:h|hrs?|hours?|mins?|minutes?)\\b', 'gi')
const withoutFlowRates = (value: string) => value.replace(flowRatePattern, ' ')

/** Preserve the pinned SPC/FCUNO source cautions without selecting or converting a specification. */
export function enquirySourceWarnings(raw: string, nonMtQuantity = false): string[] {
  const source = withoutFlowRates(String(raw || ''))
    .replace(/\b(rmk)(?=\d{2,3}\b)/gi, '$1 ')
    .replace(/(\d)(?=[A-Za-z])/g, '$1 ')
  const caution = detectSpcCautionTerms(source.replace(/\b\d[\d,.]*(?:\s*[-~]\s*\d[\d,.]*)?\s+mts?\b/gi, ' '))
  const units = detectAttentionTerms(source).filter(term => term !== 'RMK')
  const unitWarning = nonMtQuantity
    ? 'A non-MT quantity unit was found. Convert and confirm the quantity in MT.'
    : 'Check remarks and quantity unit before sending.'
  return [
    ...(caution.length ? [formatSpcCautionWarning(caution)] : []),
    ...(units.length ? [`WARNING: ${units.join(' / ')} spotted. ${unitWarning}`] : nonMtQuantity ? [`WARNING: ${unitWarning}`] : []),
  ]
}

function standaloneNonMtQuantity(line: string): boolean {
  const unit = line.trim().replace(/^(?:quantit(?:y|ies)|qty|qtty|units?)\s*[:=]?\s*/i, '')
    .replace(/^[+-]?\d[\d,.]*(?:\s*(?:-|\/|to|~)\s*\d[\d,.]*)?\s*/i, '')
  return new RegExp(`^(?:${unsupportedUnitPattern.source})\\.?$`, 'i').test(unit)
}

export function singleQuantity(products: EnquiryProduct[]) {
  const range = products.length === 1 && parseProductQuantity(products[0].quantityText)
  return range && range.min === range.max ? range.min : 0
}

export function productsFromFields(fields: ProductFields): EnquiryProduct[] {
  return fuelKeys.flatMap(key => fields[key]?.trim()
    ? [{ grade: key.toUpperCase() as EnquiryProduct['grade'], quantityText: fields[key]!.trim() }]
    : [])
}

/** Buyer identity and commercial terms stay in the internal record. */
export function stripCommercialDetails(value: string): string {
  const financial = /\b(?:estimated\s+)?(?:price|pricing|margin|profit)\b\s*(?::|=|(?:USD\s*|\$\s*)?[-+]?\d)|\bUSD\s*[-+]?\d|\$\s*[-+]?\d/i
  const text = String(value || '').replace(/\b(?:estimated\s+)?(?:price|pricing|margin|profit)\b\s*\([^\n)]{0,40}\)\s*[:=]?\s*(?:USD\s*|\$\s*)?[-+]?\d[\d,.]*(?:\s*USD)?(?:\s*\/\s*MT)?/gi, '')
  return text.split(/\r?\n/).map(line => line.split(/\s*\/\s*/)
    .map(part => {
      if (/^\s*(?:buyer|client|for\s+account(?:\s+of)?|account(?:\s+name)?)\s*[:=]/i.test(part)) return ''
      const start = part.search(financial)
      return (start < 0 ? part : part.slice(0, start)).replace(/[\s,;:–—-]+$/, '').trim()
    })
    .filter(part => part && !/^MT$/i.test(part)).join(' / '))
    .filter(Boolean).join('\n')
}

export const fuelSpecifications = { hsfo: 'RMK500', lsmgo: 'MGO S0.5% MAX' } as const
export function enquiryRemarkParts(remarks: string) {
  return remarks.split(/[/\n]/).map(part => part.trim()).filter(Boolean)
}
export function missingSpecificationGrade(terms: readonly string[], products: readonly EnquiryProduct[]) {
  return fuelKeys.find(key => key !== 'vlsfo' && terms.includes(fuelSpecifications[key]) &&
    !products.some(product => product.grade === key.toUpperCase()))?.toUpperCase()
}
export const specialEnquiryRemarks = [...Object.values(fuelSpecifications), 'COQ REQUIRED', '30D QUALITY TIME BAR', 'BIMCO TERMS'] as const
export const enquiryViscosities = ['80cst min', '80cst max', '120cst max', '180cst max'] as const
const viscosityPattern = /\b(80|120|180)\s*cst\s*(min|max)\b/gi

function explicitViscosities(text: string) {
  const found = Array.from(text.matchAll(viscosityPattern), match => `${match[1]}cst ${match[2].toLowerCase()}`)
  return enquiryViscosities.filter(term => found.includes(term))
}

export function acknowledgeEnquiryCautions(warnings: string[], rmk: boolean, viscosity: readonly string[], validEta = false) {
  const selected = viscosity.length === 1 ? viscosity[0].split('cst')[0] : undefined
  return warnings.flatMap(warning => {
    if (validEta && isDeliveryDateWarning(warning)) return []
    const terms = /^WARNING: ((?:80|120|180|RMK)(?: \/ (?:80|120|180|RMK))*) spotted\./.exec(warning)?.[1].split(' / ')
    if (!terms || warning !== formatSpcCautionWarning(terms)) return [warning]
    const remaining = terms.filter(term => term !== selected && !(term === 'RMK' && rmk))
    return remaining.length ? [formatSpcCautionWarning(remaining)] : []
  })
}

const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const monthToken = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'

const scheduleLabel = /^(?:e\.?t\.?[abds]\.?(?:\s*\/\s*c)?|a\.?t\.?a\.?|delivery\s+(?:date|window)|laycan|dates?(?:\s+spread)?)\b\s*[:=]?\s*/i
const datedText = new RegExp(`\\b\\d{1,2}\\s*[-./ ]*${monthToken}\\b|\\b${monthToken}\\s+\\d{1,2}|\\b\\d{1,4}[./-]\\d{1,2}[./-]\\d{1,4}\\b|\\d\\s*[月日号월일]`, 'i')
const numericDateWithYear = '\\d{1,4}[./-]\\d{1,2}[./-]\\d{1,4}'
const commaDateList = new RegExp(`\\b(?:${monthToken}\\b(?:\\s*,?\\s*[1-9]\\d{3})?|${numericDateWithYear})\\s*,\\s*(?:\\d{1,2}\\s+(?:of\\s+)?${monthToken}\\b|${monthToken}\\s+\\d|${numericDateWithYear}\\b)`, 'i')
const startsWithDate = new RegExp(`^(?:\\d|${monthToken}\\b)`, 'i')
const monthDash = new RegExp(`(\\b${monthToken})-(?=\\d{1,2}\\s*-\\s*\\d{1,2})`, 'gi')
const emailHeader = /^(?:from|sent|subject|to|cc|bcc|reply-to)\s*:/i
const yearPattern = /\b[1-9]\d{3}\b/g
const monthPattern = new RegExp(`\\b${monthToken}\\b`, 'gi')
const compactNamedDate = new RegExp(`\\b(\\d{1,2})(?=${monthToken}\\b)`, 'gi')
const rangeStart = /^(?:[-~]|to\b)\s*/i
const deliveryRangeWarning = 'Confirm one delivery date or a complete delivery date range.'
const numericEndpoint = /(?<![\d./-])(\d{1,2})([./-])(\d{1,2})(?:([./-])(\d{4}|\d{2}))?(?![\d./])/g

function resolveNumericDates(context: string, referenceDay?: string) {
  if (!referenceDay || !/^\d{4}-\d{2}-\d{2}$/.test(referenceDay)) return context
  const reference = Date.parse(referenceDay)
  if (!Number.isFinite(reference)) return context
  return context.replace(numericEndpoint, (match, a: string, separator: string, b: string, lastSeparator?: string, year?: string) => {
    const first = Number(a), second = Number(b)
    if (!year || separator !== lastSeparator || first === second || Math.min(first, second) < 1 || Math.max(first, second) > 12) return match
    const fullYear = Number(year) + (year.length === 2 ? 2000 : 0)
    const dayFirstDistance = Math.abs(Date.UTC(fullYear, second - 1, first) - reference)
    const monthFirstDistance = Math.abs(Date.UTC(fullYear, first - 1, second) - reference)
    if (dayFirstDistance === monthFirstDistance) return match
    const [day, month] = dayFirstDistance < monthFirstDistance ? [first, second] : [second, first]
    return `${day} ${monthNames[month - 1]} ${fullYear}`
  })
}

function namedEndpoint(day: string, month: string, year?: string) {
  return { day: Number(day), month: monthNames.indexOf(month.slice(0, 3).toLowerCase()) + 1, year: year ? Number(year) : undefined }
}

export const incompleteYearWarning = 'WARNING: Incomplete year. Check ETA.'
export const incompleteYear = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(?:19|20)\d\b(?!\s*(?:m(?:t|etric)|tons?))/i
export const isDeliveryDateWarning = (message: string) => message === incompleteYearWarning || /\bdelivery (?:date|window|month|range)\b/i.test(message)

/** Keep date assumptions out of the reusable upstream modules. */
function reviewedEta(source: string, fallbackEta: string, knownYear?: number, referenceDay?: string): { eta: string; warnings: string[] } {
  const spaced = source.replace(compactNamedDate, '$1 ')
    .replace(new RegExp('\\b(' + monthToken + ')\\.(?=\\s*(?:-|\\d{4}))', 'gi'), '$1')
  const parts = spaced.replace(/(?<=\d)(?:st|nd|rd|th)\b/gi, '').replace(monthDash, '$1 ')
    .split(/\n|\s+\/\s+/).map(part => part.trim()).filter(Boolean)
  const labels = parts.flatMap((part, index) => {
    const label = part.match(scheduleLabel)?.[0]
    if (!label) return []
    const next = parts[index + 1] ?? ''
    const bareValue = part === label && startsWithDate.test(next) && datedText.test(next)
    const line = bareValue ? part + ' ' + next : part
    const tail = parts[index + (bareValue ? 2 : 1)] ?? ''
    const endpoint = tail.replace(rangeStart, '')
    const markedRange = endpoint !== tail || /(?:[-~]|\bto)\s*$/i.test(line)
    // A line break around a range separator belongs to the same delivery window.
    const continuation = markedRange && startsWithDate.test(endpoint) &&
      (datedText.test(endpoint) || /^\d{1,2}(?:\s+AGW)?$/i.test(endpoint))
    return [continuation ? line + ' ' + tail : line]
  })
  // On an arrival / empty berth / sailing form, ETS is not a delivery deadline.
  if (labels.length === 3 && /^eta\b/i.test(labels[0]) &&
    parts.some((part, index) => /^etb\s*[:=]?$/i.test(part) && /^ets\b/i.test(parts[index + 1] ?? ''))) {
    labels.pop()
  }
  const dateLines = (labels.length ? labels : parts.filter(part =>
    !emailHeader.test(part) && !/^(?:remarks?|notes?|buyer|client|a\/?c|acct|account|iso)\b/i.test(part) && datedText.test(part))).join('\n')
  const context = resolveNumericDates(dateLines, referenceDay)
  // Explicit schedule fields take precedence over dates in mail headers or free text.
  const parsedEta = context !== dateLines || labels.length || spaced !== source || parts.some(part => emailHeader.test(part))
    ? parseSpcEnquiryText(context).eta : fallbackEta
  if (commaDateList.test(context)) return { eta: '', warnings: [deliveryRangeWarning] }
  const warnings: string[] = []
  const namedMonth = context.search(monthPattern) >= 0
  const explicitMonth = namedMonth || /\b\d{4}[./-]\d{1,2}[./-]\d{1,2}\b|\b\d{1,2}[./]\d{1,2}\b|\b\d{1,2}-\d{1,2}-\d{4}\b|\d\s*[月월]/.test(context)
  if ((parsedEta || /\d/.test(context)) && !explicitMonth) warnings.push('The delivery month is missing. Confirm the full delivery dates.')
  // Date punctuation does not establish a sender's day/month convention.
  const numericEndpoints: { day: number; month: number; year: number }[] = []
  for (const match of context.matchAll(numericEndpoint)) {
    const [, a, separator, b, lastSeparator, year] = match
    const first = Number(a), second = Number(b)
    // In 12/15-17 the final token is an end day, not the year 2017.
    if (year?.length === 2 && separator !== lastSeparator) {
      if (lastSeparator !== '-' || !parsedEta.includes(' - ')) warnings.push(deliveryRangeWarning)
    } else if (year) {
      const monthFirst = second > 12 && first <= 12
      numericEndpoints.push({ day: monthFirst ? second : first, month: monthFirst ? first : second,
        year: Number(year) + (year.length === 2 ? 2000 : 0) })
    }
    const after = context.slice(match.index + match[0].length)
    if (new RegExp(`^\\s*(?:of\\s+)?${monthToken}\\b`, 'i').test(after)) continue
    if (new RegExp('\\b' + monthToken + '\\s*$', 'i').test(context.slice(0, match.index))) continue
    if (first !== second && first >= 1 && first <= 12 && second >= 1 && second <= 12) {
      warnings.push('The numeric delivery date is ambiguous. Use a month name and confirm the dates.')
    }
  }
  // A full starting date with a bare end day can conceal a missing month or year.
  const incompleteEnd = new RegExp(
    `\\b(?:\\d{1,2}\\s*(?:of\\s+)?${monthToken}|[1-9]\\d{3}[./-]\\d{1,2}[./-]\\d{1,2})(?:\\s*,?\\s*[1-9]\\d{3})?\\s*(?:-|/|\\bto\\b|~)\\s*(?:\\d{1,2}(?:\\s+AGW)?\\s*)?$`, 'im')
  if (incompleteEnd.test(context)) warnings.push('The delivery date range is incomplete. Enter the month at both ends.')
  const named = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${monthToken})(?:\\s*,?\\s*([1-9]\\d{3}))?\\b`, 'gi')
  const namedEndpoints = Array.from(context.matchAll(named), match => namedEndpoint(match[1], match[2], match[3]))
  // A trailing January year anchors the immediately preceding December.
  // Do not join separate schedule fields or alternative dates.
  if (namedEndpoints.length === 2 && !namedEndpoints[0].year && namedEndpoints[0].month === 12
    && namedEndpoints[1].month === 1 && namedEndpoints[1].year && namedEndpoints[1].year > 1000
    && /\bdec(?:ember)?[ \t]*(?:-|~|to)[ \t]*\d{1,2}(?:st|nd|rd|th)?\s*jan(?:uary)?\b/i.test(context)) {
    namedEndpoints[0].year = namedEndpoints[1].year - 1
  }
  const dates = [...namedEndpoints]
  const namedRange = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|/|to|~)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s*(${monthToken})(?:\\s*,?\\s*([1-9]\\d{3}))?\\b`, 'gi')
  for (const match of context.matchAll(namedRange)) {
    dates.push(namedEndpoint(match[1], match[3], match[4]))
    if (Number(match[1]) > Number(match[2])) warnings.push('The delivery date range ends before it starts.')
  }
  const monthFirst = new RegExp(`\\b(${monthToken})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*([1-9]\\d{3}))?\\b`, 'gi')
  for (const match of context.matchAll(monthFirst)) dates.push(namedEndpoint(match[2], match[1], match[3]))
  const monthFirstRange = new RegExp(`\\b(${monthToken})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|/|to|~)\\s*(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*([1-9]\\d{3}))?\\b`, 'gi')
  for (const match of context.matchAll(monthFirstRange)) {
    dates.push(namedEndpoint(match[3], match[1], match[4]))
    if (Number(match[2]) > Number(match[3])) warnings.push('The delivery date range ends before it starts.')
  }
  const isoDates = [...context.matchAll(/\b([1-9]\d{3})[./-](\d{1,2})[./-](\d{1,2})\b/g)]
  const isoEndpoints = isoDates.map(match =>
    ({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }))
  dates.push(...isoEndpoints, ...numericEndpoints)
  for (const match of context.matchAll(/(?:([1-9]\d{3})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) dates.push({ year: match[1] ? Number(match[1]) : undefined, month: Number(match[2]), day: Number(match[3]) })
  const years = [...new Set(dates.flatMap(date => date.year ? [date.year] : []))]
  const endpoints = namedEndpoints.length ? namedEndpoints : isoEndpoints.length ? isoEndpoints : numericEndpoints
  const isoSeparator = isoDates.length === 2 && dates.length === 2
    ? context.slice(isoDates[0].index + isoDates[0][0].length, isoDates[1].index).trim() : ''
  if (/^or$/i.test(isoSeparator)) warnings.push(deliveryRangeWarning)
  if (endpoints.length === 2 && !/\bor\b/i.test(context)) {
    const [first, last] = endpoints
    if (first.year && last.year && Date.UTC(last.year, last.month - 1, last.day) < Date.UTC(first.year, first.month - 1, first.day)) {
      warnings.push('The delivery window ends before it starts. Confirm the full delivery dates.')
    } else if ((!first.year || !last.year) && (last.month < first.month || last.month === first.month && last.day < first.day)
      && !(first.month === 12 && last.month === 1 && !first.year && !last.year)) {
      warnings.push('The delivery window crosses a year boundary. Confirm the year at both ends.')
    }
  }
  const invalid = dates.find(date => {
    const year = date.year ?? (years.length === 1 ? years[0] : knownYear)
    if (!year && date.month === 2 && date.day === 29) return true
    const maxDay = date.month >= 1 && date.month <= 12 ? new Date(Date.UTC(year ?? 2000, date.month, 0)).getUTCDate() : 0
    return date.day < 1 || date.day > maxDay
  })
  if (invalid) {
    const month = monthNames[invalid.month - 1]
    const value = month ? ` (${invalid.day} ${month.toUpperCase()}${invalid.year ? ' ' + invalid.year : ''})` : ''
    warnings.push(`The delivery date${value} is invalid or needs a year. Confirm the full delivery dates.`)
  }
  if (warnings.length || !parsedEta) return { eta: '', warnings: [...new Set(warnings)] }
  const movements = /^(?:eta|ata) (\d{1,2} [a-z]{3}), (?:etb \d{1,2} [a-z]{3}, )?(?:etd|ets) (\d{1,2} [a-z]{3})$/i.exec(parsedEta)
  let eta = movements ? `${movements[1]} - ${movements[2]}` : parsedEta
  if (years.length > 1 || /^(?:[-–—−~]|to)$/i.test(isoSeparator)) {
    // Preserve the two explicit calendar dates even on a combined port/ETA line.
    if (endpoints.length === 2 && endpoints.every(endpoint => endpoint.year)) {
      eta = endpoints.map(({ day, month, year }) => [day, monthNames[month - 1], year].join(' ')).join(' - ')
    } else eta = context.replace(scheduleLabel, '').trim()
  } else if (years.length === 1 && !new RegExp(`\\b${years[0]}\\b`).test(eta)) {
    eta = `${eta} ${years[0]}`
  }
  return /^(?:\d{1,2} - \d{1,2} [A-Z]{3}|\d{1,2} [A-Z]{3}(?: - \d{1,2} [A-Z]{3})?)$/.test(displayEta(eta))
    ? { eta, warnings } : { eta: '', warnings: [deliveryRangeWarning] }
}

export function reviewEnquiryEta(value: string, referenceDay?: string) {
  if (incompleteYear.test(value)) return { eta: '', display: '', warnings: [incompleteYearWarning] }
  const source = 'ETA: ' + value.trim().replace(/[–—−]/g, '-')
  const result = reviewedEta(source, '', undefined, referenceDay)
  return !result.eta && !result.warnings.length && value.trim()
    ? { eta: '', display: '', warnings: ['Enter a delivery date or a complete date range.'] }
    : { ...result, display: displayEta(result.eta) }
}

function displayEta(eta: string) {
  return eta.replace(yearPattern, '').replace(monthPattern, term => term.slice(0, 3))
    .replace(/\s*-\s*/g, ' - ').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim().toUpperCase()
    .replace(/\b(\d{1,2}) ([A-Z]{3}) - (\d{1,2}) \2\b/g, '$1 - $3 $2')
}

export function formatEnquiryEta(value: string) {
  return reviewEnquiryEta(value).display
}

/** Keep the explicit years when a trader edits the existing delivery months. */
export function retainEnquiryEtaYears(value: string, original: string) {
  const years = original.match(yearPattern) ?? []
  if (!years.length || value.match(yearPattern) || incompleteYear.test(value) || !datedText.test(value)) return value
  const months = (text: string) => [...new Set((text.replace(compactNamedDate, '$1 ').match(monthPattern) ?? []).map(term => term.slice(0, 3).toLowerCase()))].join(',')
  if (months(value) !== months(original)) return value
  if (years.length === 1) return `${value.trim()} ${years[0]}`
  const endpoints = value.trim().split(/\s*[-–—−]\s*/)
  return years.length === 2 && endpoints.length === 2 && endpoints.every(endpoint => datedText.test(endpoint))
    ? `${endpoints[0]} ${years[0]} - ${endpoints[1]} ${years[1]}` : value
}

export function enquiryVesselName(raw: string) {
  return parseEnquiryWorksheetGuess(normalizeEnquiryLabels(raw), { detectBuyer: false }).vesselName
}

/** Map supplier email headings to the pinned Worksheet parser's explicit labels. */
export function normalizeEnquiryLabels(raw: string) {
  return raw.replace(/^[\t ]*name[\t ]+of[\t ]+vessel[\t ]*[:：=]/gim, 'VESSEL:')
    .replace(/^[\t ]*bunkering[\t ]+point[\t ]*[:：=]/gim, 'PORT:')
}

// Apply spelling corrections only to port evidence, never to names or the original message.
function correctPortSpelling(text: string) {
  return text.replace(/\b(?:SIGNAPORE|SINAGPORE)\b/gi, (word, offset) => {
    const prefix = text.slice(0, offset)
    const segment = prefix.split(/[\n/]/).pop()!.trim()
    return isEnquiryPortLabel(segment) || /(?:\b\d{7}\s*\/|@|\bport\s*:|\beta\b\s*:?)\s*$/i.test(prefix) ||
      (scheduleLabel.test(segment) && !/\b(?:remarks?|rmk|notes?)\b/i.test(segment))
      ? 'Singapore' : word
  })
}

// Only correct these observed spellings on an explicit AI FIX with quoted port evidence.
// The initial parser still leaves unknown ports for the trader to select.
export function normalizeSuggestedPort(text: string) {
  return text.replace(/\b(?:SINGAPROE|SINGAPO)\b/gi, 'Singapore')
}

export function isPortSelectionWarning(warning: string) {
  return /^(Select the delivery port|Several delivery ports|Port “)/.test(warning)
}

/** Uses the FCUNO/SPC parsers locally; it never sends enquiries or fetches credit. */
export function parseEnquiry(raw: string, companies: ParserCompany[], ports: ParserPort[], referenceDay?: string): ParsedEnquiry {
  const source = normalizeEnquiryLabels(String(raw || '').replace(/[–—−]/g, '-').replace(/\r\n?/g, '\n').replace(/\*([^*\n]+)\*/g, '$1'))
  const portNames = ports.map(port => port.name)
  const guess = parseEnquiryWorksheetGuess(source, { detectBuyer: true, portNames })
  const spc = parseSpcEnquiryText(source)
  const warnings = [...guess.warnings]
  const lines = source.split('\n')
  const labelledValues = (label: (line: string) => boolean, read: (text: string) => string) =>
    lines.flatMap((line, index) => label(line) ? [read(lines.slice(index, index + 2).join('\n'))] : []).filter(Boolean)
  const explicitBuyers = labelledValues(isEnquiryBuyerLabel, text => parseEnquiryWorksheetGuess(text).buyer).map(cleanKey)
  const buyerKey = cleanKey(guess.buyer)
  const matchBuyer = (key: string) => companies.filter(company => [company.name, ...company.aliases].some(alias => cleanKey(alias) === key))
  // A company name in a signature, vessel name or forwarded address is not buyer evidence.
  const candidates = buyerKey && explicitBuyers.length ? matchBuyer(buyerKey) : []
  const conflictingBuyer = conflictingEntries(explicitBuyers, matchBuyer)
  const buyer = candidates.length === 1 && !conflictingBuyer ? candidates[0] : undefined
  if (candidates.length > 1 || conflictingBuyer) warnings.push('Several companies match this buyer. Select the legal entity manually.')
  else if (!buyer) warnings.push('Buyer is not matched. Select an entity or request a new customer.')

  const canonicalPortKey = (value: string) => normalizeIndexedEnquiryPort(value, { portNames, includeShortAliases: true }) || normalizePortKey(value)
  const matchPort = (key: string) => ports.filter(port => [port.name, port.code].some(value => canonicalPortKey(value) === key))
  const corrected = correctPortSpelling(source)
  const portGuess = corrected === source ? guess.port : extractEnquiryPort(corrected, { portNames })
  const portKey = canonicalPortKey(portGuess)
  const portMatches = portKey ? matchPort(portKey) : []
  const explicitPorts = labelledValues(isEnquiryPortLabel, text => extractEnquiryPort(correctPortSpelling(text), { portNames }))
  const conflictingPort = conflictingEntries(explicitPorts.map(canonicalPortKey), matchPort)
  const port = portMatches.length === 1 && !conflictingPort ? portMatches[0] : undefined
  if (conflictingPort) warnings.push('Several delivery ports are specified. Select the delivery port manually.')
  if (!port) warnings.push(portGuess ? `Port “${portGuess}” needs manual selection.` : 'Select the delivery port.')

  const fields = { hsfo: '', vlsfo: '', lsmgo: '' }
  const fuelText = normalizeHsfoViscosity(source, 'validate')
    .replace(/\bLSMG(?=\s+\d[\d,.-]*\s*MTS?\b)/gi, 'LSMGO')
    .replace(/\bqty:\s*min\s+(\d+)\.000\s*MT\s+max\s+(\d+)\.000\s*MT\b/gi, 'Qty: $1-$2 MT')
  const mentionedGrades = [...new Set(gradesIn(fuelText))]
  const quantitySource = normalizeRepeatedMassRanges(fuelText
    .replace(/(\d[\d,.]*)\s+\/\s+(?=\d)/g, (match, value: string, index: number) =>
      (new RegExp(`${monthToken}\\s*$`, 'i').test(fuelText.slice(0, index)) || /\b\d{4}[./-]\d{1,2}[./-]$/.test(fuelText.slice(0, index))) ? match : `${value}-`))
    // ISO identifiers/editions are specifications and cannot supply a fuel amount.
    .replace(/\bISO\s*8217(?:\s*[:\-]?\s*(?:19|20)\d{2})?\b/gi, ' ')
    .replace(viscosityPattern, ' ')
    .replace(flowRatePattern, ' ')
    .replace(/\b(HSFO|VLSFO|LSMGO)[ \t]*\n\s*(?=-\s*\d)/gi, '$1 ')
  const spcQuantities = quantitySource === source ? spc : parseSpcEnquiryText(quantitySource)
  const quantitySegments = quantitySource.split(/\n|\s+\/\s+/)
  const quantityLines = quantitySegments.filter(line => /\b(?:quantit(?:y|ies)|qty|qtty|VLSFO|VSLFO|LSMFO|LSFO|HSFO|HFO|IFO|RMK(?:\s*\d{2,3})?|LSMGO|MGO|DMA|DMB|MDO|LSGO)\b/i.test(line))
  const unsupportedUnits = unsupportedUnitPattern.test(quantityLines.join('\n')) || quantitySegments.some(standaloneNonMtQuantity)
  warnings.unshift(...enquirySourceWarnings(source, unsupportedUnits))

  for (const key of fuelKeys) {
    const grade = key.toUpperCase()
    const related = quantityLines.filter(line => gradesIn(line).includes(grade as EnquiryProduct['grade']))
    // SPC normalizes units and signs, so validate original quantities before accepting its result.
    const negative = related.some(line => Array.from(line.matchAll(/-\s*\d[\d,.]*/g)).some(match => {
      const prefix = line.slice(0, match.index).trim()
      // A dash after a number belongs to a range, including SPC's spaced ranges.
      if (/\d$/.test(prefix)) return false
      const suffix = line.slice(match.index! + match[0].length).trim()
      return !prefix || /[:=]$/.test(prefix) || /\b(?:HSFO|HFO|IFO|RMK|VLSFO|VSLFO|LSFO|LSMGO|MGO|DMA|DMB|MDO|LSGO)(?:\s*\(?\d+(?:\.\d+)?%\)?)?$/i.test(prefix) || /^(?:MT|MTS)\b/i.test(suffix)
    })) || quantityLines.some(line => /^\s*(?:quantit(?:y|ies)|qty|qtty)\s*[:=]\s*-\s*\d/i.test(line))
    const perLineValues = [...new Set(related.map(line => spcFuelInputValue(parseSpcEnquiryText(line)[key], key)).filter(Boolean))]
    const conflicting = perLineValues.length > 1
    // Explicit product segments take precedence: a viscosity suffix in a full SPC
    // string can otherwise make the vendor parser borrow the next grade's amount.
    const value = perLineValues.length === 1 ? perLineValues[0] : spcFuelInputValue(spcQuantities[key], key)
    const parsed = parseProductQuantity(value)
    if (unsupportedUnits) continue
    if (negative) warnings.push(`${grade} quantity must be positive.`)
    else if (conflicting) warnings.push(`Conflicting ${grade} quantities. Confirm the quantity.`)
    else if (parsed) fields[key] = parsed.min === parsed.max ? String(parsed.min) : `${parsed.min}-${parsed.max}`
    else if (value || mentionedGrades.includes(grade as EnquiryProduct['grade'])) warnings.push(`Confirm the ${grade} quantity in MT.`)
  }
  const products = productsFromFields(fields)
  const quantity = singleQuantity(products)
  const grade = products[0]?.grade || mentionedGrades[0] || ''
  if (!products.length && !warnings.some(warning => /quantity/i.test(warning))) warnings.push('Confirm a product and quantity in MT.')
  const schedule = reviewedEta(source, spc.eta, undefined, referenceDay)
  warnings.push(...schedule.warnings)
  if (!schedule.eta && !schedule.warnings.length) warnings.push('Add the delivery window.')
  const rmk = Boolean(fields.hsfo) && quantityLines.some(line => /\brmk(?:\s*\d{2,3})?\b/i.test(line) &&
    (/^\s*(?:(?:product|grade)\s*[:=]\s*)?rmk(?:\s*\d{2,3})?\s*(?:[:=]|\d|$)/i.test(line) ||
      Boolean(parseProductQuantity(spcFuelInputValue(parseSpcEnquiryText(line).hsfo, 'hsfo')))))
  const viscosity = explicitViscosities(source)
  const complete = Boolean(guess.vesselName && guess.imo && buyer && port && products.length && schedule.eta)
  return {
    vessel: guess.vesselName,
    imo: guess.imo,
    buyerText: guess.buyer || buyer?.name || '',
    buyerId: buyer?.id || '',
    portId: port?.id || '',
    eta: schedule.eta,
    ...fields,
    remarks: '',
    rmk,
    vlsfoMaxRemarks: fields.vlsfo && viscosity.length === 1 ? viscosity : [],
    products,
    grade,
    quantity,
    price: 0,
    margin: 0,
    warnings: [...new Set(warnings)],
    confidence: complete && !warnings.length ? 'high' : guess.vesselName || guess.imo ? 'medium' : 'low',
  }
}

/** A custom preview may change wording, but must describe the stored enquiry. */
export function compareEnquiryPreview(
  preview: string,
  expected: { vessel: string; imo: string; buyerId: string; portId: string; products: EnquiryProduct[]; eta?: string; rmk?: boolean; vlsfoMaxRemarks?: string[] },
  companies: ParserCompany[],
  ports: ParserPort[],
): { matches: boolean; differences: string[] } {
  const previewText = stripCommercialDetails(preview)
  const actual = parseEnquiry(previewText, companies, ports)
  const differences: string[] = []
  const vesselKey = (value: string) => cleanKey(value.replace(/^\s*(?:M\s*[./]?\s*[VT])\s+/i, ''))
  if (vesselKey(actual.vessel) !== vesselKey(expected.vessel)) differences.push('Vessel')
  if (actual.imo !== expected.imo.trim()) differences.push('IMO')
  if (!actual.portId || actual.portId !== expected.portId) differences.push('Port')
  const quantities = (products: EnquiryProduct[]) => products.map(product => {
    const quantity = parseProductQuantity(product.quantityText)
    return `${product.grade}:${quantity?.min ?? 'invalid'}:${quantity?.max ?? 'invalid'}`
  }).sort().join('|')
  if (quantities(actual.products) !== quantities(expected.products)) differences.push('Products')
  if ((expected.rmk !== undefined && actual.rmk !== expected.rmk) ||
    (expected.vlsfoMaxRemarks !== undefined && explicitViscosities(previewText).join('|') !== expected.vlsfoMaxRemarks.join('|'))) differences.push('Specs')
  if (expected.eta !== undefined) {
    const expectedDate = reviewEnquiryEta(expected.eta).eta
    const expectedYears = expectedDate.match(yearPattern) ?? []
    const actualDate = actual.eta || (expectedYears.length === 1
      ? reviewedEta(previewText, parseSpcEnquiryText(previewText).eta, Number(expectedYears[0])).eta : '')
    const actualYears = actualDate.match(yearPattern) ?? []
    if (!actualDate || !expectedDate || displayEta(actualDate) !== displayEta(expectedDate)
      || actualYears.length > 0 && actualYears.join() !== expectedYears.join()) differences.push('ETA')
  }
  return { matches: differences.length === 0, differences }
}

export function formatEnquiry(fields: ProductFields & {
  vessel: string; imo: string; buyerName: string; portName: string; eta: string
  grade?: string; quantity?: number; products?: EnquiryProduct[]; remarks?: string
  vlsfoMaxRemarks?: string[]; rmk?: boolean; bimco?: boolean
}) {
  const products = fields.products ?? productsFromFields(fields)
  const quantities: ProductFields = {}
  const amount = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 20 })
  for (const { grade, quantityText } of products) {
    const range = parseProductQuantity(quantityText)
    if (!range) continue
    const { min, max } = range
    quantities[grade.toLowerCase() as keyof ProductFields] = min === max ? amount(min) : amount(min) + '-' + amount(max)
  }
  if (!products.length && fields.quantity && fields.quantity > 0 && Number.isFinite(fields.quantity)) {
    const grade = gradesIn(fields.grade || '')[0]
    if (grade) quantities[grade.toLowerCase() as keyof ProductFields] = amount(fields.quantity)
  }
  const vessel = stripCommercialDetails(fields.vessel).replace(/\s+/g, ' ').toUpperCase() || '[CONFIRM VESSEL]'
  const imo = stripCommercialDetails(fields.imo)
  const port = stripCommercialDetails(fields.portName)
  const eta = formatEnquiryEta(fields.eta)
  const viscosity = fields.vlsfoMaxRemarks?.length === 1
    ? enquiryViscosities.find(option => option === fields.vlsfoMaxRemarks![0]) : undefined
  const terms = enquiryRemarkParts(stripCommercialDetails(fields.remarks || '').toUpperCase())
  const fuel = fuelKeys.flatMap(key => {
    const value = quantities[key]
    // The original RMK flag may refer to another viscosity. Only an explicit selection means RMK500.
    const modifier = key === 'vlsfo' ? '' : fuelSpecifications[key]
    const selected = terms.includes(modifier)
    if (!value) return selected ? [modifier + ' [CONFIRM QUANTITY]'] : []
    const grade = selected ? modifier : key === 'hsfo' && fields.rmk ? 'RMK' : key.toUpperCase()
    const spec = key === 'vlsfo' && viscosity ? ' *' + viscosity.toUpperCase() + '*' : ''
    const label = grade + spec + ' ' + value + ' MT'
    return [key === 'hsfo' ? '*' + label + '*' : label]
  })
  const remarks = terms.filter(term => !Object.values(fuelSpecifications).some(spec => spec === term))
    .filter(term => !quantities.vlsfo || term.toLowerCase() !== viscosity)
  if (fields.bimco && !remarks.includes('BIMCO TERMS')) remarks.push('BIMCO TERMS')
  const segments = [
    imo ? vessel + ' (' + imo + ')' : vessel,
    (port ? normalizeSpcPort(port) : '[CONFIRM PORT]') + ' ' + (eta || '[CONFIRM DATES]'),
    ...(fuel.length ? fuel : ['[CONFIRM QUANTITY]']),
    ...remarks.map(term => specialEnquiryRemarks.some(option => option === term) ? '*' + term + '*' : term),
  ]
  return segments.join(' / ')
}

/** Fictional enquiries contain no commercial price or margin assumptions. */
export const samples = [
  {
    id: 'normal', title: 'Meridian · Singapore', description: 'Meridian · Singapore · 450 MT',
    text: 'Please quote the following bunker enquiry.\nBuyer: Meridian Shipping Pte Ltd\nVessel: PACIFIC HORIZON\nIMO: 9319466\nPort: Singapore\nETA: 15-17 October\nVLSFO: 450 MT',
  },
  {
    id: 'shortfall', title: 'Bluewater · Fujairah', description: 'Bluewater · Fujairah · 700 MT',
    text: 'Please advise best offer and availability.\nBuyer: Bluewater Navigation Ltd\nVessel: OCEAN PATHFINDER\nIMO: 9319466\nPort: Fujairah\nETA: 18-20 October\nVLSFO: 700 MT',
  },
  {
    id: 'new-buyer', title: 'Aurora · Rotterdam', description: 'Aurora · Rotterdam · 300 MT',
    text: 'New enquiry for your consideration.\nBuyer: Aurora Maritime Holdings\nVessel: NORTHERN VOYAGER\nIMO: 9319466\nPort: Rotterdam\nETA: 21-23 October\nVLSFO: 300 MT',
  },
]
