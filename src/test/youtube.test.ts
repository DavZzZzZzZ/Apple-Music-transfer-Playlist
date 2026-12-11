import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const VIDEO = 'abcdefghijk';
const OTHER = 'mnopqrstuvw';
const PLAYLIST = 'PLabcdefghijk';
const CHANNEL = `UC${'A'.repeat(22)}`;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let service: typeof import('../services/youtube');
let oauthConfig: { callback: (data: unknown) => void; error_callback: (error: unknown) => void };
let authorize: ReturnType<typeof vi.fn>;
let revoke: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_YOUTUBE_CLIENT_ID', 'test-client.apps.googleusercontent.com');
  authorize = vi.fn(() =>
    oauthConfig.callback({ access_token: 'fictional-test-token', expires_in: 3600, scope: SCOPE }),
  );
  revoke = vi.fn();
  vi.stubGlobal('window', {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: vi.fn((config) => {
            oauthConfig = config;
            return { requestAccessToken: authorize };
          }),
          revoke,
        },
      },
    },
  });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        response({ items: [{ id: CHANNEL, snippet: { title: 'Canal ficticio' } }] }),
      ),
  );
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  vi.stubGlobal('sessionStorage', { setItem: vi.fn() });
  service = await import('../services/youtube');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const connect = async () => {
  await service.prepareYouTube();
  await service.connectYouTube();
  vi.mocked(fetch).mockReset();
};

describe('YouTube OAuth oficial y transporte', () => {
  it('solicita autorización desde el gesto y no persiste tokens ni usa client secret', async () => {
    await service.prepareYouTube();
    const promise = service.connectYouTube();
    expect(authorize).toHaveBeenCalledTimes(1);
    await promise;
    expect(service.youtubeConnected()).toBe(true);
    expect(service.youtubeAccount()).toEqual({ id: CHANNEL, title: 'Canal ficticio' });
    expect(window.google!.accounts!.oauth2!.initTokenClient).toHaveBeenCalledWith(
      expect.objectContaining({
        client_id: 'test-client.apps.googleusercontent.com',
        scope: SCOPE,
        include_granted_scopes: false,
      }),
    );
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(sessionStorage.setItem).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(
      'https://www.googleapis.com/youtube/v3/channels?',
    );
  });
  it('desconectar impide que un callback tardío reactive la cuenta', async () => {
    authorize.mockImplementation(() => undefined);
    const pending = service.connectYouTube();
    const rejected = expect(pending).rejects.toThrow('canceló');
    service.disconnectYouTube();
    oauthConfig.callback({ access_token: 'fictional-late-token', expires_in: 3600, scope: SCOPE });
    await rejected;
    expect(service.youtubeConnected()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('una respuesta anterior no cambia ni desconecta la cuenta nueva mientras se lee su cuerpo', async () => {
    await connect();
    const nextChannel = `UC${'B'.repeat(22)}`;
    for (const status of [200, 401]) {
      let finishBody!: (value: unknown) => void;
      let startedReading!: () => void;
      const reading = new Promise<void>((resolve) => {
        startedReading = resolve;
      });
      const body = new Promise<unknown>((resolve) => {
        finishBody = resolve;
      });
      vi.mocked(fetch).mockResolvedValueOnce({
        ok: status === 200,
        status,
        json: () => {
          startedReading();
          return body;
        },
      } as Response);
      const pending = service.getYouTubeAccount();
      const rejected = expect(pending).rejects.toMatchObject({ reason: 'AUTH_CHANGED' });
      await reading;
      service.disconnectYouTube();
      vi.mocked(fetch).mockResolvedValueOnce(
        response({
          items: [{ id: nextChannel, snippet: { title: 'Canal nuevo' } }],
        }),
      );
      await service.connectYouTube();
      finishBody(
        status === 200
          ? { items: [{ id: CHANNEL, snippet: { title: 'Canal anterior' } }] }
          : { error: { errors: [{ reason: 'authError' }] } },
      );
      await rejected;
      expect(service.youtubeConnected()).toBe(true);
      expect(service.youtubeAccount()).toEqual({ id: nextChannel, title: 'Canal nuevo' });
    }
  });
  it('rechaza permisos incompletos y una cuenta sin canal', async () => {
    authorize.mockImplementationOnce(() =>
      oauthConfig.callback({ access_token: 'test', expires_in: 3600, scope: 'openid' }),
    );
    await expect(service.connectYouTube()).rejects.toMatchObject({
      reason: 'insufficientPermissions',
    });
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValue(response({ items: [] }));
    await expect(service.connectYouTube()).rejects.toMatchObject({ reason: 'NO_CHANNEL' });
    expect(service.youtubeConnected()).toBe(false);
  });
  it('al vencer el token pide reconectar sin renovar ni enviar escrituras', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await connect();
    vi.spyOn(Date, 'now').mockReturnValue(now + 3600001);
    await expect(service.createYouTubePlaylist('Mi lista')).rejects.toMatchObject({ status: 401 });
    expect(fetch).not.toHaveBeenCalled();
    expect(service.youtubeAccount()).toBeUndefined();
  });
  it('busca candidatos musicales sin elegir versiones y conserva paginación', async () => {
    await connect();
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: { videoId: VIDEO },
              snippet: { title: 'Luz &amp; café', channelTitle: 'Canal &#39;A&#39;' },
            },
            {
              id: { videoId: OTHER },
              snippet: { title: 'Versión no disponible', channelTitle: 'Canal' },
            },
          ],
          nextPageToken: 'next-page',
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: VIDEO,
              contentDetails: { duration: 'PT3M4S' },
              status: { privacyStatus: 'public', uploadStatus: 'processed' },
            },
            { id: OTHER, status: { privacyStatus: 'private' } },
          ],
        }),
      );
    const result = await service.searchYouTube('Luz artista');
    expect(result).toEqual({
      candidates: [
        {
          id: VIDEO,
          title: 'Luz & café',
          channel: "Canal 'A'",
          durationMs: 184000,
          url: `https://music.youtube.com/watch?v=${VIDEO}`,
        },
      ],
      nextPageToken: 'next-page',
    });
    const url = new URL(String(vi.mocked(fetch).mock.calls[0][0]));
    expect(url.searchParams.get('videoCategoryId')).toBe('10');
    expect(url.searchParams.get('maxResults')).toBe('5');
    expect(result.candidates[0]).not.toHaveProperty('selected');
  });
  it('crea como privada y añade una posición por petición sin alterar duplicados', async () => {
    await connect();
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ id: PLAYLIST }, 201))
      .mockResolvedValueOnce(response({ id: 'item-1' }, 201));
    expect(await service.createYouTubePlaylist('Nombre original')).toEqual({
      id: PLAYLIST,
      url: `https://music.youtube.com/playlist?list=${PLAYLIST}`,
    });
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({
      snippet: { title: 'Nombre original' },
      status: { privacyStatus: 'private' },
    });
    await service.addYouTubeItem(PLAYLIST, VIDEO, 5);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[1][1]!.body as string)).toEqual({
      snippet: {
        playlistId: PLAYLIST,
        position: 5,
        resourceId: { kind: 'youtube#video', videoId: VIDEO },
      },
    });
  });
  it('lee páginas de 50 posiciones, conserva repetidos y rechaza paginación cíclica', async () => {
    await connect();
    const item = (position: number) => ({ snippet: { position, resourceId: { videoId: VIDEO } } });
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        response({ items: Array.from({ length: 50 }, (_, i) => item(i)), nextPageToken: 'page-2' }),
      )
      .mockResolvedValueOnce(response({ items: [item(50)] }));
    expect(await service.getYouTubePlaylistVideoIds(PLAYLIST)).toEqual(Array(51).fill(VIDEO));
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('pageToken=page-2');
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('maxResults=50');
    vi.mocked(fetch)
      .mockReset()
      .mockResolvedValueOnce(response({ items: [item(0)], nextPageToken: 'same' }))
      .mockResolvedValueOnce(response({ items: [item(1)], nextPageToken: 'same' }));
    await expect(service.getYouTubePlaylistVideoIds(PLAYLIST)).rejects.toThrow('repitió');
  });
  it('no oculta posiciones perdidas o sin ID al verificar destino', async () => {
    await connect();
    vi.mocked(fetch).mockResolvedValue(
      response({ items: [{ snippet: { position: 0, resourceId: {} } }] }),
    );
    await expect(service.getYouTubePlaylistVideoIds(PLAYLIST)).rejects.toThrow('sin datos');
  });
  it('pausa por cuotas sin reintentos y marca escrituras inciertas', async () => {
    await connect();
    vi.mocked(fetch).mockResolvedValueOnce(
      response({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403),
    );
    await expect(service.createYouTubePlaylist('Lista')).rejects.toMatchObject({
      reason: 'quotaExceeded',
      uncertain: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockReset().mockRejectedValue(new TypeError('Network'));
    await expect(service.addYouTubeItem(PLAYLIST, VIDEO, 0)).rejects.toMatchObject({
      uncertain: true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockReset().mockResolvedValue(response({}, 503));
    await expect(service.createYouTubePlaylist('Lista')).rejects.toMatchObject({ uncertain: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('valida IDs y títulos antes de llamar a la API y detecta creación sin ID', async () => {
    await connect();
    await expect(service.addYouTubeItem('https://evil.test/', VIDEO, 0)).rejects.toThrow('ID');
    await expect(service.createYouTubePlaylist('x'.repeat(151))).rejects.toThrow('150');
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValue(response({}));
    await expect(service.createYouTubePlaylist('Lista')).rejects.toMatchObject({
      uncertain: true,
      reason: 'INVALID_RESPONSE',
    });
  });
});
