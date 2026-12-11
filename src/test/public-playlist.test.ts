import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractPublicPlaylist, normalizePlaylistUrl } from '../services/public-playlist';

const url = 'https://music.apple.com/co/playlist/ejemplo/pl.u-example';
const track = { id: 't1', title: 'Canción ficticia', artist: 'Artista', album: 'Álbum' };
const result = () => ({
  backup: {
    format: 'mi-musica',
    version: 1,
    playlists: [
      {
        id: 'apple-public:pl.u-example',
        sourceId: 'pl.u-example',
        source: 'manual',
        name: 'Ejemplo',
        snapshotAt: '2026-12-09T00:00:00.000Z',
        tracks: [track, track],
      },
    ],
  },
  reportedCount: 2,
  retrievedCount: 2,
  sourceUrl: url,
  warnings: [],
});
beforeEach(() => vi.stubGlobal('location', { origin: 'http://127.0.0.1:5173' }));
afterEach(() => vi.unstubAllGlobals());
function respond(body: unknown, status = 200) {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
describe('leer playlists compartidas', () => {
  it('admite enlaces públicos y embed, eliminando seguimiento', () => {
    expect(normalizePlaylistUrl(`${url}?foo=bar#share`).url).toBe(url);
    expect(normalizePlaylistUrl(url.replace('music.apple.com', 'embed.music.apple.com')).url).toBe(
      url,
    );
    for (const input of [
      'http://music.apple.com/co/playlist/pl.u-x',
      'https://music.apple.com.evil.test/co/playlist/pl.u-x',
      'https://x:secret@music.apple.com/co/playlist/pl.u-x',
      'https://music.apple.com/co/album/x/123',
      '<iframe>',
    ])
      expect(() => normalizePlaylistUrl(input)).toThrow();
  });
  it('conserva repeticiones y envía solo enlace, total y origen sin credenciales', async () => {
    const fetcher = respond(result());
    const value = await extractPublicPlaylist(url, 2);
    expect(value.playlist.tracks.map((t) => t.id)).toEqual(['t1', 't1']);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      body: JSON.stringify({ url, expectedCount: 2 }),
    });
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });
  it('rechaza discrepancias de cantidad, identidad y metadatos inválidos', async () => {
    for (const change of [
      (data: ReturnType<typeof result>) => {
        data.retrievedCount = 1;
      },
      (data: ReturnType<typeof result>) => {
        data.backup.playlists[0].tracks.pop();
      },
      (data: ReturnType<typeof result>) => {
        data.backup.playlists[0].sourceId = 'otro';
      },
      (data: ReturnType<typeof result>) => {
        data.backup.playlists[0].tracks = [{ ...track, title: '' }];
      },
    ]) {
      const data = result();
      change(data);
      respond(data);
      await expect(extractPublicPlaylist(url, 2)).rejects.toThrow();
    }
  });
  it('explica el límite de peticiones sin reintentar automáticamente', async () => {
    const fetcher = respond({ message: 'Demasiadas solicitudes.' }, 429);
    await expect(extractPublicPlaylist(url, 2)).rejects.toThrow('Espera');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('explica un servidor ausente o una respuesta HTML', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Network')));
    await expect(extractPublicPlaylist(url, 2)).rejects.toThrow('servidor');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('<html/>', { headers: { 'Content-Type': 'text/html' } })),
    );
    await expect(extractPublicPlaylist(url, 2)).rejects.toThrow('servidor');
  });
  it('rechaza un total inválido antes de contactar al servidor', async () => {
    const fetcher = respond(result());
    await expect(extractPublicPlaylist(url, -1)).rejects.toThrow();
    await expect(extractPublicPlaylist(url, 1.5)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
