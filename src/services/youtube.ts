const API = 'https://www.googleapis.com/youtube/v3';
const SDK = 'https://accounts.google.com/gsi/client';
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

export interface YouTubeCandidate {
  id: string;
  title: string;
  channel: string;
  durationMs?: number;
  url: string;
}
export interface YouTubeAccount {
  id: string;
  title: string;
}
export class YouTubeError extends Error {
  constructor(
    message: string,
    public status = 0,
    public reason?: string,
    public uncertain = false,
  ) {
    super(message);
    this.name = 'YouTubeError';
  }
}
interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
}
interface GoogleOAuth {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    include_granted_scopes: boolean;
    callback: (response: TokenResponse) => void;
    error_callback: (error: { type?: string }) => void;
  }): { requestAccessToken(config: { prompt: string }): void };
  revoke(token: string, callback: () => void): void;
}
declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth } };
  }
}
// No authorization tokens, refresh tokens or OAuth responses are persisted anywhere.
let token: { access: string; expiresAt: number } | undefined;
let account: YouTubeAccount | undefined;
let generation = 0;
let preparation: Promise<void> | undefined;
let connecting: Promise<void> | undefined;
let rejectConnection: ((error: Error) => void) | undefined;
const oauth = () => window.google?.accounts?.oauth2;
export const youtubeConfigured = () => Boolean(import.meta.env.VITE_YOUTUBE_CLIENT_ID?.trim());
export const youtubeConnected = () =>
  Boolean(token && account && token.expiresAt > Date.now() + 5000);
export const youtubeAccount = () => (youtubeConnected() && account ? { ...account } : undefined);

export function prepareYouTube(): Promise<void> {
  if (!youtubeConfigured())
    return Promise.reject(new Error('Configura VITE_YOUTUBE_CLIENT_ID para conectar Google.'));
  if (oauth()) return Promise.resolve();
  if (preparation) return preparation;
  preparation = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const finish = (error?: Error) => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (error) {
        script.remove();
        reject(error);
      } else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error('Google tardó demasiado en cargar. Comprueba tu conexión.')),
      20000,
    );
    script.src = SDK;
    script.async = true;
    script.onload = () =>
      oauth() ? finish() : finish(new Error('Google no pudo preparar la autorización.'));
    script.onerror = () =>
      finish(new Error('No se pudo cargar la autorización oficial de Google.'));
    document.head.appendChild(script);
  }).finally(() => {
    preparation = undefined;
  });
  return preparation;
}

export function connectYouTube(): Promise<void> {
  if (connecting) return connecting;
  const google = oauth();
  if (!youtubeConfigured() || !google)
    return Promise.reject(new Error('Primero pulsa Preparar Google.'));
  const current = ++generation;
  token = undefined;
  account = undefined;
  // requestAccessToken runs immediately, inside the click's user activation.
  connecting = new Promise<void>((resolve, reject) => {
    rejectConnection = reject;
    const client = google.initTokenClient({
      client_id: import.meta.env.VITE_YOUTUBE_CLIENT_ID.trim(),
      scope: SCOPE,
      include_granted_scopes: false,
      error_callback: ({ type }) =>
        reject(
          new YouTubeError(
            type === 'popup_closed'
              ? 'Se cerró la ventana de Google. Puedes conectar de nuevo.'
              : 'No se pudo abrir la autorización. Permite la ventana emergente de Google.',
          ),
        ),
      callback: (response) => {
        void (async () => {
          if (current !== generation)
            throw new YouTubeError('La conexión se canceló. Vuelve a conectar Google.', 401);
          const expires = Number(response.expires_in);
          if (
            response.error ||
            !response.access_token ||
            !Number.isFinite(expires) ||
            expires <= 0 ||
            !response.scope?.split(' ').includes(SCOPE)
          )
            throw new YouTubeError(
              'Google no concedió el permiso necesario para crear playlists. Vuelve a conectar.',
              403,
              'insufficientPermissions',
            );
          token = {
            access: response.access_token,
            expiresAt: Date.now() + Math.min(expires, 86400) * 1000,
          };
          await getYouTubeAccount();
          if (current !== generation) throw new YouTubeError('La conexión se canceló.', 401);
        })().then(resolve, reject);
      },
    });
    client.requestAccessToken({ prompt: 'select_account' });
  })
    .catch((error) => {
      if (current === generation) {
        token = undefined;
        account = undefined;
      }
      throw error;
    })
    .finally(() => {
      connecting = undefined;
      rejectConnection = undefined;
    });
  return connecting;
}

export function disconnectYouTube(): void {
  const access = token?.access;
  generation++;
  token = undefined;
  account = undefined;
  rejectConnection?.(new YouTubeError('La conexión se canceló.', 401));
  if (access) {
    try {
      oauth()?.revoke(access, () => undefined);
    } catch {
      /* Local credentials are already gone. */
    }
  }
}

async function request<T>(
  resource: 'channels' | 'search' | 'videos' | 'playlists' | 'playlistItems',
  params: Record<string, string>,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (!token || token.expiresAt <= Date.now() + 5000) {
    token = undefined;
    account = undefined;
    throw new YouTubeError(
      'Conecta Google de nuevo: la autorización de YouTube caducó.',
      401,
      'AUTH_REQUIRED',
    );
  }
  const current = generation;
  const write = body !== undefined;
  let response: Response;
  try {
    response = await fetch(`${API}/${resource}?${new URLSearchParams(params)}`, {
      method: write ? 'POST' : 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token.access}`, 'Content-Type': 'application/json' },
      body: write ? JSON.stringify(body) : undefined,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000),
    });
  } catch (error) {
    if (!write && signal?.aborted) throw error;
    throw new YouTubeError(
      write
        ? 'Se perdió la respuesta de YouTube. Comprueba el destino antes de repetir la escritura.'
        : 'No se pudo contactar con YouTube. Comprueba tu conexión.',
      0,
      'NETWORK',
      write,
    );
  }
  if (current !== generation)
    throw new YouTubeError(
      'La cuenta se desconectó durante la consulta.',
      401,
      'AUTH_CHANGED',
      write,
    );
  const data = await response.json().catch(() => undefined);
  // Reading the response body is asynchronous too: a new account may have connected meanwhile.
  if (current !== generation)
    throw new YouTubeError(
      'La cuenta cambió mientras YouTube respondía.',
      401,
      'AUTH_CHANGED',
      write,
    );
  if (response.ok) {
    if (!data || typeof data !== 'object')
      throw new YouTubeError(
        'YouTube devolvió una respuesta incompleta.',
        response.status,
        'INVALID_RESPONSE',
        write,
      );
    return data as T;
  }
  const reason =
    typeof data?.error?.errors?.[0]?.reason === 'string' ? data.error.errors[0].reason : undefined;
  if (response.status === 401) {
    token = undefined;
    account = undefined;
    generation++;
  }
  const quota = ['quotaExceeded', 'dailyLimitExceeded', 'dailyLimitExceededUnreg'].includes(
    reason || '',
  );
  const rate =
    response.status === 429 ||
    ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason || '');
  const message = quota
    ? 'Se agotó la cuota de Google. El progreso queda guardado; continúa cuando se restablezca la cuota.'
    : rate
    ? 'YouTube pidió una pausa por demasiadas consultas. Espera y reanuda manualmente.'
    : response.status === 401
    ? 'La autorización de YouTube venció. Conecta Google de nuevo.'
    : reason === 'youtubeSignupRequired'
    ? 'Crea un canal de YouTube en esta cuenta y vuelve a conectarla.'
    : response.status === 403
    ? 'YouTube rechazó el acceso. Revisa permisos, usuario de prueba y API habilitada en Google Cloud.'
    : `YouTube devolvió un error (${response.status}). Revisa la playlist antes de continuar.`;
  throw new YouTubeError(message, response.status, reason, write && response.status >= 500);
}

const videoId = (id: string) => {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new YouTubeError('ID de vídeo de YouTube no válido.');
  return id;
};
const playlistId = (id: string) => {
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(id))
    throw new YouTubeError('ID de playlist de YouTube no válido.');
  return id;
};
function decode(text: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (original, entity: string) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? original;
    const code =
      entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : original;
  });
}
function duration(value?: string): number | undefined {
  const match = value?.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!match) return undefined;
  return Math.round(
    (Number(match[1] || 0) * 86400 +
      Number(match[2] || 0) * 3600 +
      Number(match[3] || 0) * 60 +
      Number(match[4] || 0)) *
      1000,
  );
}
function pageToken(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 2048)
    throw new YouTubeError('YouTube devolvió una página inválida.');
  return value;
}

export async function getYouTubeAccount(signal?: AbortSignal): Promise<YouTubeAccount> {
  const result = await request<{ items?: { id?: string; snippet?: { title?: string } }[] }>(
    'channels',
    { part: 'snippet', mine: 'true', maxResults: '50', fields: 'items(id,snippet/title)' },
    undefined,
    signal,
  );
  const item = result.items?.[0];
  if (
    !item ||
    typeof item.id !== 'string' ||
    !/^UC[A-Za-z0-9_-]{22}$/.test(item.id) ||
    typeof item.snippet?.title !== 'string'
  )
    throw new YouTubeError(
      'No se encontró un canal. Crea tu canal en YouTube y vuelve a conectar Google.',
      403,
      'NO_CHANNEL',
    );
  if (result.items?.length !== 1)
    throw new YouTubeError(
      'Selecciona una cuenta con un único canal de destino.',
      403,
      'AMBIGUOUS_CHANNEL',
    );
  account = { id: item.id, title: decode(item.snippet.title) };
  return { ...account };
}

export async function searchYouTube(
  query: string,
  next?: string,
  signal?: AbortSignal,
): Promise<{ candidates: YouTubeCandidate[]; nextPageToken?: string }> {
  if (!query.trim() || query.length > 500)
    throw new YouTubeError('Escribe una búsqueda de hasta 500 caracteres.');
  const params: Record<string, string> = {
    part: 'snippet',
    type: 'video',
    videoCategoryId: '10',
    maxResults: '5',
    q: query.trim(),
    fields: 'items(id/videoId,snippet(title,channelTitle)),nextPageToken',
  };
  if (next) params.pageToken = pageToken(next)!;
  const result = await request<{
    items?: { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string } }[];
    nextPageToken?: string;
  }>('search', params, undefined, signal);
  if (!Array.isArray(result.items))
    throw new YouTubeError('YouTube devolvió una búsqueda incompleta.');
  const rows = result.items.filter(
    (item) =>
      typeof item.id?.videoId === 'string' &&
      /^[A-Za-z0-9_-]{11}$/.test(item.id.videoId) &&
      typeof item.snippet?.title === 'string' &&
      typeof item.snippet.channelTitle === 'string',
  );
  if (rows.length !== result.items.length)
    throw new YouTubeError('YouTube devolvió candidatos sin datos válidos.');
  if (!rows.length) return { candidates: [], nextPageToken: pageToken(result.nextPageToken) };
  const ids = [...new Set(rows.map((item) => item.id!.videoId!))];
  const details = await request<{
    items?: {
      id?: string;
      contentDetails?: { duration?: string };
      status?: { privacyStatus?: string; uploadStatus?: string };
    }[];
  }>(
    'videos',
    {
      part: 'contentDetails,status',
      id: ids.join(','),
      fields: 'items(id,contentDetails/duration,status(privacyStatus,uploadStatus))',
    },
    undefined,
    signal,
  );
  if (!Array.isArray(details.items))
    throw new YouTubeError('No se pudo comprobar la disponibilidad de los candidatos.');
  const candidates: YouTubeCandidate[] = [];
  for (const row of rows) {
    const id = row.id!.videoId!;
    const detail = details.items.find((item) => item.id === id);
    if (
      !detail ||
      detail.status?.privacyStatus === 'private' ||
      ['deleted', 'failed', 'rejected'].includes(detail.status?.uploadStatus || '')
    )
      continue;
    if (candidates.some((item) => item.id === id)) continue;
    candidates.push({
      id,
      title: decode(row.snippet!.title!),
      channel: decode(row.snippet!.channelTitle!),
      durationMs: duration(detail.contentDetails?.duration),
      url: `https://music.youtube.com/watch?v=${id}`,
    });
  }
  return { candidates, nextPageToken: pageToken(result.nextPageToken) };
}

export async function createYouTubePlaylist(name: string): Promise<{ id: string; url: string }> {
  if (!name.trim() || name.length > 150)
    throw new YouTubeError('El nombre de la playlist debe tener entre 1 y 150 caracteres.');
  const result = await request<{ id?: string }>(
    'playlists',
    { part: 'snippet,status', fields: 'id' },
    {
      snippet: { title: name },
      status: { privacyStatus: 'private' },
    },
  );
  if (typeof result.id !== 'string' || !/^[A-Za-z0-9_-]{10,150}$/.test(result.id))
    throw new YouTubeError(
      'YouTube pudo crear la playlist, pero no devolvió su ID. Comprueba tu biblioteca antes de repetir.',
      200,
      'INVALID_RESPONSE',
      true,
    );
  return { id: result.id, url: `https://music.youtube.com/playlist?list=${result.id}` };
}

export async function addYouTubeItem(
  target: string,
  video: string,
  position: number,
): Promise<void> {
  if (!Number.isSafeInteger(position) || position < 0)
    throw new YouTubeError('Posición de canción inválida.');
  const result = await request<{ id?: string }>(
    'playlistItems',
    { part: 'snippet', fields: 'id' },
    {
      snippet: {
        playlistId: playlistId(target),
        position,
        resourceId: { kind: 'youtube#video', videoId: videoId(video) },
      },
    },
  );
  if (typeof result.id !== 'string' || !result.id)
    throw new YouTubeError(
      'YouTube pudo añadir la canción, pero su respuesta está incompleta.',
      200,
      'INVALID_RESPONSE',
      true,
    );
}

export async function getYouTubePlaylistVideoIds(
  target: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const ids: string[] = [];
  const seen = new Set<string>();
  let next: string | undefined;
  do {
    const params: Record<string, string> = {
      part: 'snippet',
      playlistId: playlistId(target),
      maxResults: '50',
      fields: 'items(snippet(resourceId/videoId,position)),nextPageToken',
    };
    if (next) params.pageToken = next;
    const result = await request<{
      items?: { snippet?: { resourceId?: { videoId?: string }; position?: number } }[];
      nextPageToken?: string;
    }>('playlistItems', params, undefined, signal);
    if (!Array.isArray(result.items))
      throw new YouTubeError('El destino no pudo leerse completamente.');
    for (const item of result.items) {
      if (item.snippet?.position !== ids.length || !item.snippet.resourceId?.videoId)
        throw new YouTubeError(
          'El destino tiene elementos sin datos o fuera de orden. Revisa la playlist en YouTube.',
        );
      ids.push(videoId(item.snippet.resourceId.videoId));
      if (ids.length > 100000) throw new YouTubeError('El destino supera el límite de lectura.');
    }
    next = pageToken(result.nextPageToken);
    if (next && seen.has(next))
      throw new YouTubeError(
        'YouTube repitió una página; no se pudo verificar el destino completo.',
      );
    if (next) seen.add(next);
  } while (next);
  return ids;
}
