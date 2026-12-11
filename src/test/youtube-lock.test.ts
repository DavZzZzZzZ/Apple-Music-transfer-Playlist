import { afterEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { withYouTubePlanLock } from '../lib/youtube-lock';
import { clearLocalData } from '../lib/storage';

afterEach(() => vi.unstubAllGlobals());

it('prevents editing or clearing the library while a transfer holds the shared lock', async () => {
  let release!: () => void;
  const action = vi.fn();
  const pending = withYouTubePlanLock(
    'plan-a',
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await expect(withYouTubePlanLock('plan-b', action)).rejects.toThrow('Otra pestaña');
  await expect(clearLocalData()).rejects.toThrow('Otra pestaña');
  expect(action).not.toHaveBeenCalled();
  release();
  await pending;
  await expect(clearLocalData()).resolves.toBeUndefined();
});

it('uses a global browser lock and refuses a lock owned by another tab', async () => {
  const request = vi.fn(async (_name, _options, callback) => callback(null));
  vi.stubGlobal('navigator', { locks: { request } });
  const action = vi.fn();
  await expect(withYouTubePlanLock('x', action)).rejects.toThrow('Otra pestaña');
  expect(request).toHaveBeenCalledWith(
    'mi-musica.youtube-work',
    { mode: 'exclusive', ifAvailable: true },
    expect.any(Function),
  );
  expect(action).not.toHaveBeenCalled();
});

it('rejects unsafe browser work without locks but still permits local cleanup', async () => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', {});
  await expect(withYouTubePlanLock('x', async () => true)).rejects.toThrow('Chrome');
  await expect(clearLocalData()).resolves.toBeUndefined();
});
