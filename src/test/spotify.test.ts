import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  finishSpotifyLogin,
  getSpotifyPlaylistUris,
  spotifyRequest,
  SpotifyError,
} from '../services/spotify';
const storage = new Map<string, string>();
function token(expiresAt = Date.now() + 3600000) {
  storage.set(
    'mi-musica.spotify.session',
    JSON.stringify({
      access: 'fake-access-test-only',
      refresh: 'fake-refresh-test-only',
      expiresAt,
      scope: 'playlist-modify-private',
    }),
  );
}
beforeEach(() => {
  storage.clear();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('Spotify OAuth y transporte', () => {
  it('rechaza state distinto sin canjear código', async () => {
    storage.set(
      'mi-musica.spotify.pkce',
      JSON.stringify({
        state: 'expected',
        verifier: 'v',
        createdAt: Date.now(),
        redirect: 'http://127.0.0.1:5173/callback',
      }),
    );
    vi.stubGlobal('location', {
      search: '?code=unused&state=bad',
      pathname: '/callback',
      hash: '',
    });
    vi.stubGlobal('history', { replaceState: vi.fn() });
    await expect(finishSpotifyLogin()).rejects.toThrow('no corresponde');
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.has('mi-musica.spotify.pkce')).toBe(false);
  });
  it('renueva acceso sin perder refresh token si Spotify no lo reemplaza', async () => {
    token(0);
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'new-test-token', expires_in: 3600 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(spotifyRequest('/me')).resolves.toEqual({ ok: true });
    const saved = JSON.parse(storage.get('mi-musica.spotify.session')!);
    expect(saved.refresh).toBe('fake-refresh-test-only');
    expect(saved.access).toBe('new-test-token');
  });
  it('borra la sesión ante invalid_grant, sin bucle', async () => {
    token(0);
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
    );
    await expect(spotifyRequest('/me')).rejects.toThrow('venció');
    expect(storage.has('mi-musica.spotify.session')).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('pausa cuota agotada sin reintentos', async () => {
    token();
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: { reason: 'QUOTA_EXCEEDED' } }), { status: 429 }),
    );
    await expect(spotifyRequest('/search?q=x')).rejects.toMatchObject({ reason: 'QUOTA_EXCEEDED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('no reintenta un POST con respuesta perdida', async () => {
    token();
    vi.mocked(fetch).mockRejectedValue(new TypeError('network'));
    await expect(
      spotifyRequest('/me/playlists', { method: 'POST', body: '{}' }),
    ).rejects.toMatchObject({ uncertain: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('pagina la lectura de playlists con máximo 50 y conserva duplicados', async () => {
    token();
    const items = Array.from({ length: 50 }, () => ({ item: { uri: 'spotify:track:same' } }));
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ items, next: 'next' })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [{ item: { uri: 'spotify:track:last' } }], next: null }),
        ),
      );
    const uris = await getSpotifyPlaylistUris('test');
    expect(uris).toHaveLength(51);
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('limit=50&offset=50');
  });
  it('marca 5xx de escritura como resultado incierto', async () => {
    token();
    vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(
      spotifyRequest('/me/playlists', { method: 'POST', body: '{}' }),
    ).rejects.toBeInstanceOf(SpotifyError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
