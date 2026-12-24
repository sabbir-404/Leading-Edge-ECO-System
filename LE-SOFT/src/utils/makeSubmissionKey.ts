const pendingKeys = new Map<string, { fingerprint: string; key: string }>();

function newRequestId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Request IDs are unavailable in this environment.');
  }
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Retain the request ID until the same form submission is confirmed. */
export async function getMakeSubmissionKey(slot: string, payload: unknown): Promise<string> {
  const serialized = JSON.stringify(payload);
  let fingerprint = serialized;
  let canPersist = false;
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
    fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    canPersist = true;
  }
  let pending = pendingKeys.get(slot);
  if (!pending && canPersist) {
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(slot) || 'null');
      if (typeof stored?.fingerprint === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored.key || '')) {
        pendingKeys.set(slot, stored);
        pending = stored;
      }
    } catch { /* Session storage is optional. */ }
  }
  if (pending?.fingerprint === fingerprint) return pending.key;
  if (pending && !window.confirm('An earlier submission has no confirmation. Check the order or payment history first. Have you verified its outcome and do you want to start a new submission?')) {
    throw new Error('Submission paused. Retry the original details or verify the earlier outcome before starting a new request.');
  }
  const key = newRequestId();
  pendingKeys.set(slot, { fingerprint, key });
  if (canPersist) {
    try { window.sessionStorage.setItem(slot, JSON.stringify({ fingerprint, key })); } catch { /* Keep the in-memory ID. */ }
  }
  return key;
}

export function clearMakeSubmissionKey(slot: string): void {
  pendingKeys.delete(slot);
  try { window.sessionStorage.removeItem(slot); } catch { /* Session storage is optional. */ }
}
