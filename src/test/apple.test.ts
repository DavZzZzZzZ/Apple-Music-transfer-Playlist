import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist } from '../types';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const resource = (index: number) => ({
  id: `i.${index}`,
  type: 'library-songs',
  attributes: {
    name: `Canción ${index}`,
    artistName: 'Artista',
    albumName: 'Álbum',
    durationInMillis: 180000,
    playParams: { catalogId: String(index + 1) },
  },
});
const origin = 'https://music.example.test';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_APPLE_ENABLED', 'true');
  vi.stubEnv('VITE_APPLE_TOKEN_URL', '/api/apple-token');
  vi.stubGlobal('location', { origin });
  const instance = {
    isAuthorized: true,
    musicUserToken: 'test-user-token',
    authorize: vi.fn(),
    unauthorize: vi.fn(),
  };
  vi.stubGlobal('window', {
    MusicKit: { configure: vi.fn().mockResolvedValue(instance), getInstance: () => instance },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Apple Music', () => {
  it('recorre 205 canciones, conserva orden y enriquece catálogo en lotes de 100', async () => {
    const batchSizes: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        if (String(input) === '/api/apple-token')
          return json({
            token: 'test-developer-token',
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          });
        const url = new URL(input);
        if (url.pathname === '/v1/me/storefront')
          return json({ data: [{ id: 'co', type: 'storefronts' }] });
        if (url.pathname === '/v1/me/library/playlists')
          return json({
            data: [{ id: 'p.1', type: 'library-playlists', attributes: { name: 'Mi playlist' } }],
          });
        if (url.pathname.endsWith('/tracks')) {
          const offset = Number(url.searchParams.get('offset') || 0);
          const end = Math.min(offset + 100, 205);
          return json({
            data: Array.from({ length: end - offset }, (_, n) => resource(n + offset)),
            next: end < 205 ? `/v1/me/library/playlists/p.1/tracks?offset=${end}` : undefined,
          });
        }
        if (url.pathname === '/v1/catalog/co/songs') {
          const ids = url.searchParams.get('ids')!.split(',');
          batchSizes.push(ids.length);
          return json({
            data: ids.map((id) => ({ id, type: 'songs', attributes: { isrc: `ISRC${id}` } })),
          });
        }
        throw new Error(`Petición inesperada: ${input}`);
      }),
    );
    const apple = await import('../services/apple');
    await apple.prepareApple();
    const saved: Playlist[] = [];
    const result = await apple.syncApple(async (playlist) => {
      saved.push(playlist);
    }, vi.fn());
    expect(result).toEqual({ saved: 1, warnings: [] });
    expect(saved[0].tracks).toHaveLength(205);
    expect(saved[0].tracks[204]).toMatchObject({ title: 'Canción 204', isrc: 'ISRC205' });
    expect(batchSizes).toEqual([100, 100, 5]);
  });

  it('no guarda una playlist cuando falla una página intermedia', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const value = String(input);
        if (value === '/api/apple-token')
          return json({ token: 'developer', expiresAt: Math.floor(Date.now() / 1000) + 3600 });
        if (value.endsWith('/storefront')) return json({ data: [{ id: 'co' }] });
        if (value.endsWith('/playlists'))
          return json({ data: [{ id: 'p.1', attributes: { name: 'Respaldo importante' } }] });
        if (value.includes('offset=')) return json({ errors: [] }, 404);
        return json({ data: [resource(0)], next: '/v1/me/library/playlists/p.1/tracks?offset=1' });
      }),
    );
    const apple = await import('../services/apple');
    await apple.prepareApple();
    const save = vi.fn();
    const result = await apple.syncApple(save, vi.fn());
    expect(save).not.toHaveBeenCalled();
    expect(result.saved).toBe(0);
    expect(result.warnings[0]).toContain('404');
  });

  it('rechaza next fuera del dominio Apple sin enviarle credenciales', async () => {
    const fetchMock = vi.fn(async (input: string | URL) =>
      String(input) === '/api/apple-token'
        ? json({ token: 'developer', expiresAt: Math.floor(Date.now() / 1000) + 3600 })
        : json({ data: [], next: 'https://evil.example/steal' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const apple = await import('../services/apple');
    await apple.prepareApple();
    await expect(apple.syncApple(vi.fn(), vi.fn())).rejects.toThrow('paginación no válida');
    expect(fetchMock.mock.calls).toHaveLength(2);
  });

  it('guarda metadatos originales si no se puede consultar catálogo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const value = String(input);
        if (value === '/api/apple-token')
          return json({ token: 'developer', expiresAt: Math.floor(Date.now() / 1000) + 3600 });
        if (value.endsWith('/storefront')) return json({ data: [{ id: 'co' }] });
        if (value.endsWith('/playlists'))
          return json({ data: [{ id: 'p.1', attributes: { name: 'Mi lista' } }] });
        if (value.includes('/catalog/')) return json({}, 404);
        return json({ data: [resource(0), resource(0)] });
      }),
    );
    const apple = await import('../services/apple');
    await apple.prepareApple();
    const saved: Playlist[] = [];
    const result = await apple.syncApple(async (playlist) => {
      saved.push(playlist);
    }, vi.fn());
    expect(result.saved).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(saved[0].tracks.map((t) => t.title)).toEqual(['Canción 0', 'Canción 0']);
    expect(new Set(saved[0].tracks.map((t) => t.id)).size).toBe(2);
  });
});
