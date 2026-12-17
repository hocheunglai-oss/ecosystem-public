export function boardVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){1,3}$/.test(value)
    && value.split('.').every(part => Number(part) <= 65535);
}

export function supportsBoard(installed, required) {
  if (!boardVersion(installed) || !boardVersion(required)) return false;
  const a = installed.split('.').map(Number),
    b = required.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return difference > 0;
  }
  return true;
}
