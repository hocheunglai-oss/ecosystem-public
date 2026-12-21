// Freeze local writes on connection loss or cross-tab changes until the server verifies the session.
let unavailable = false;
export function setSessionUnavailable(value: boolean): void { unavailable = value; }
export function isSessionUnavailable(): boolean { return unavailable; }
export function assertSessionAvailable(): void {
  if (unavailable) throw new Error('CONNECTION UNAVAILABLE. WAIT FOR YOUR SESSION TO RECONNECT.');
}
