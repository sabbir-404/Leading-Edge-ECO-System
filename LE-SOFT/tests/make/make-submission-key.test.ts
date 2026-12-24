import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

describe('MAKE submission request IDs', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.resetModules();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('window', {
      confirm: () => true,
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('retains the same ID for an unchanged retry after a reload', async () => {
    const first = await import('../../src/utils/makeSubmissionKey');
    const key = await first.getMakeSubmissionKey('payment:42', { amount: 25, method: 'CASH' });
    vi.resetModules();
    const reloaded = await import('../../src/utils/makeSubmissionKey');
    expect(await reloaded.getMakeSubmissionKey('payment:42', { amount: 25, method: 'CASH' })).toBe(key);
    expect(storage.get('payment:42')).not.toContain('CASH');
  });

  it('uses a new ID for changed or confirmed submissions', async () => {
    const { getMakeSubmissionKey, clearMakeSubmissionKey } = await import('../../src/utils/makeSubmissionKey');
    const first = await getMakeSubmissionKey('payment:42', { amount: 25 });
    const changed = await getMakeSubmissionKey('payment:42', { amount: 30 });
    expect(changed).not.toBe(first);
    clearMakeSubmissionKey('payment:42');
    expect(await getMakeSubmissionKey('payment:42', { amount: 30 })).not.toBe(changed);
  });

  it('shares an ID across simultaneous calls for the same submission', async () => {
    const { getMakeSubmissionKey } = await import('../../src/utils/makeSubmissionKey');
    const keys = await Promise.all([
      getMakeSubmissionKey('order', { items: [1] }),
      getMakeSubmissionKey('order', { items: [1] }),
    ]);
    expect(keys[0]).toBe(keys[1]);
  });

  it('keeps an unconfirmed submission when a replacement is declined', async () => {
    const { getMakeSubmissionKey } = await import('../../src/utils/makeSubmissionKey');
    const first = await getMakeSubmissionKey('payment:42', { amount: 25 });
    vi.stubGlobal('window', { confirm: () => false, sessionStorage: window.sessionStorage });
    await expect(getMakeSubmissionKey('payment:42', { amount: 30 })).rejects.toThrow('Submission paused');
    expect(await getMakeSubmissionKey('payment:42', { amount: 25 })).toBe(first);
  });
});
