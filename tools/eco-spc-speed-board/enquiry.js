const grades = /^(HSFO|RMK(?:500)?|VLSFO|LSMGO|MGO S0\.5% MAX)\b/;
const plain = (text) => text.replaceAll('*', '').trim();

export function parts(text) {
  const [ship = '', date = '', ...rest] = text.split(/\s+\/\s+/);
  const identity = plain(ship).match(/^(.*?)\s+\((\d{7})\)$/);
  const fuels = new Map(),
    terms = [];
  for (const part of rest) {
    const grade = plain(part).match(grades)?.[0];
    if (grade) fuels.set(grade.startsWith('RMK') ? 'HSFO' : grade.startsWith('MGO') ? 'LSMGO' : grade, part);
    else terms.push(part);
  }
  return { ship, vessel: identity?.[1] || ship, imo: identity?.[2] || '', date, fuels, terms };
}

const fuelParts = (line) => plain(line).match(/^(.*?)\s+([\d.,]+(?:\s*[-–]\s*[\d.,]+)?\s*MT)$/i);
// The Singapore message formatter has already validated the amounts and
// normalised grade aliases, thousands separators and range endpoints.
export function quantityKey(fuels) {
  const amounts = [];
  for (const [grade, line] of fuels) {
    const value = fuelParts(line)?.[2];
    if (!value) return '';
    const [min, max = min] = value.replace(/,|MT|\s/gi, '').split(/[-–]/).map(Number);
    if (!(min > 0 && max >= min && Number.isFinite(max))) return '';
    amounts.push(grade + ':' + min + ':' + max);
  }
  return amounts.sort().join('|');
}

const bold = (value) => '*' + plain(value) + '*';

// Both delivery paths compare only the reviewed text that is safe to forward.
export function amendment({ text, previousText }) {
  const after = parts(text);
  const before = parts(previousText || text);
  const changes = new Set();
  const changed = (label, oldValue, value) => {
    if (plain(oldValue) === plain(value)) return plain(value);
    changes.add(label);
    return bold(value);
  };
  const ship = changed('VESSEL NAME', before.vessel, after.vessel);
  const imo = changed('IMO', before.imo, after.imo);
  const date = (part) => plain(part).replace(/^SG\s+/i, '');
  const marked = [
    ship + (imo ? ' (' + imo + ')' : ''),
    'SG ' + changed('ETA', date(before.date), date(after.date)),
  ];
  for (const [grade, line] of after.fuels) {
    const prior = before.fuels.get(grade);
    if (!prior) {
      changes.add('ADDITIONAL GRADE');
      marked.push(bold(line));
      continue;
    }
    const old = fuelParts(prior), next = fuelParts(line);
    if (!old || !next) {
      marked.push(changed(grade, prior, line));
      continue;
    }
    const spec = changed(grade + ' SPECIFICATION', old[1], next[1]);
    const quantity = changed(grade + ' QUANTITY', old[2], next[2]);
    marked.push(spec + ' ' + quantity);
  }
  for (const grade of before.fuels.keys()) if (!after.fuels.has(grade)) changes.add(grade + ' CANCELLED');
  for (const term of after.terms) {
    if (before.terms.includes(term)) marked.push(plain(term));
    else {
      changes.add('ADDITIONAL REMARKS');
      marked.push(bold(term));
    }
  }
  if (before.terms.some((term) => !after.terms.includes(term))) changes.add('REMARKS REMOVED');
  const heading = changes.size ? 'AMENDED (' + [...changes].join(', ') + ')' : 'AMENDED';
  return { heading, marked, message: bold(heading) + '\n' + marked.join(' / ') };
}
