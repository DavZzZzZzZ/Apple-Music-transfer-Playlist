import type { Track } from '../types';

const API = 'https://api.spotify.com/v1';
const ACCOUNTS = 'https://accounts.spotify.com';
const TOKEN_KEY = 'mi-musica.spotify.session';
const PKCE_KEY = 'mi-musica.spotify.pkce';
const BASE_SCOPES = ['playlist-modify-private', 'playlist-read-private'];
let sessionGeneration = 0;
interface Tokens {
  access: string;
  refresh?: string;
  expiresAt: number;
  scope: string;
}
interface PendingAuth {
  verifier: string;
  state: string;
  redirect: string;
  createdAt: number;
}
export interface Candidate {
  id: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  durationMs?: number;
  isrc?: string;
  url?: string;
  explicit?: boolean;
}
export class SpotifyError extends Error {
  constructor(
    message: string,
    public status = 0,
    public reason?: string,
    public uncertain = false,
  ) {
    super(message);
    this.name = 'SpotifyError';
  }
}
function readSession<T>(key: string): T | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}
function tokens() {
  return readSession<Tokens>(TOKEN_KEY);
}
function clientId() {
  return import.meta.env.VITE_SPOTIFY_CLIENT_ID?.trim() || '';
}
function redirectUri() {
  return import.meta.env.VITE_SPOTIFY_REDIRECT_URI?.trim() || `${location.origin}/callback`;
}
export function spotifyConfigured() {
  return Boolean(clientId());
}
export function spotifyConnected() {
  const t = tokens();
  return Boolean(t?.access && (t.expiresAt > Date.now() || t.refresh));
}
export function hasPublicScope() {
  return Boolean(tokens()?.scope.split(' ').includes('playlist-modify-public'));
}
export function disconnectSpotify() {
  sessionGeneration++;
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(PKCE_KEY);
}
function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function connectSpotify(publicPlaylists = false): Promise<void> {
  if (!spotifyConfigured())
    throw new Error('Configura VITE_SPOTIFY_CLIENT_ID para conectar Spotify.');
  const redirect = new URL(redirectUri());
  if (redirect.origin !== location.origin)
    throw new Error('La URL de retorno debe usar el mismo origen que esta aplicación.');
  if (
    redirect.protocol !== 'https:' &&
    !(redirect.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(redirect.hostname))
  )
    throw new Error(
      'Spotify requiere HTTPS o la dirección de pruebas 127.0.0.1. No admite localhost.',
    );
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );
  sessionStorage.setItem(
    PKCE_KEY,
    JSON.stringify({
      verifier,
      state,
      redirect: redirect.href,
      createdAt: Date.now(),
    } satisfies PendingAuth),
  );
  const scopes = [...BASE_SCOPES, ...(publicPlaylists ? ['playlist-modify-public'] : [])];
  const url = new URL(`${ACCOUNTS}/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId(),
    redirect_uri: redirect.href,
    state,
    scope: scopes.join(' '),
    code_challenge_method: 'S256',
    code_challenge: challenge,
  }).toString();
  location.assign(url.href);
}

async function tokenExchange(params: URLSearchParams, previous?: Tokens): Promise<Tokens> {
  const generation = sessionGeneration;
  const response = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    cache: 'no-store',
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json();
  if (!response.ok) {
    if (body.error === 'invalid_grant') {
      disconnectSpotify();
      throw new SpotifyError(
        'La autorización de Spotify venció o fue revocada. Vuelve a conectar tu cuenta.',
        response.status,
        'invalid_grant',
      );
    }
    throw new SpotifyError(
      'Spotify no pudo autorizar la sesión. Revisa el Client ID y la URL de retorno.',
      response.status,
    );
  }
  if (typeof body.access_token !== 'string' || !Number.isFinite(body.expires_in))
    throw new Error('Spotify devolvió una autorización incompleta.');
  const next: Tokens = {
    access: body.access_token,
    refresh: body.refresh_token || previous?.refresh,
    expiresAt: Date.now() + body.expires_in * 1000,
    scope: body.scope ?? previous?.scope ?? '',
  };
  if (generation !== sessionGeneration)
    throw new SpotifyError(
      'La cuenta se desconectó mientras Spotify respondía. Conecta de nuevo para continuar.',
      401,
    );
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify(next));
  return next;
}
let finishing: Promise<boolean> | undefined;
export function finishSpotifyLogin(): Promise<boolean> {
  if (finishing) return finishing;
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return Promise.resolve(false);
  finishing = (async () => {
    const pending = readSession<PendingAuth>(PKCE_KEY);
    sessionStorage.removeItem(PKCE_KEY);
    history.replaceState(null, '', location.pathname + location.hash);
    if (
      !pending ||
      params.get('state') !== pending.state ||
      Date.now() - pending.createdAt > 600000
    )
      throw new Error(
        'La respuesta de Spotify no corresponde a esta sesión o caducó. Conecta de nuevo.',
      );
    if (params.has('error'))
      throw new Error('No se concedió la autorización de Spotify. Puedes intentarlo de nuevo.');
    await tokenExchange(
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId(),
        code: params.get('code')!,
        redirect_uri: pending.redirect,
        code_verifier: pending.verifier,
      }),
    );
    return true;
  })().finally(() => {
    finishing = undefined;
  });
  return finishing;
}
let refreshing: Promise<Tokens> | undefined;
async function accessToken(force = false): Promise<string> {
  const current = tokens();
  if (!current) throw new SpotifyError('Conecta tu cuenta de Spotify.', 401);
  if (!force && current.expiresAt > Date.now() + 30000) return current.access;
  if (!current.refresh) {
    disconnectSpotify();
    throw new SpotifyError('Vuelve a conectar Spotify para renovar la sesión.', 401);
  }
  refreshing ??= tokenExchange(
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: current.refresh,
      client_id: clientId(),
    }),
    current,
  ).finally(() => {
    refreshing = undefined;
  });
  return (await refreshing).access;
}
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(signal.reason || new DOMException('Cancelado', 'AbortError'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason || new DOMException('Cancelado', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Only definite rejections (401/429) may retry writes. A lost response or 5xx is ambiguous. */
export async function spotifyRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Ruta Spotify no válida.');
  const method = options.method?.toUpperCase() || 'GET';
  const write = method !== 'GET';
  let refreshed = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = await accessToken();
    let response: Response;
    const timeout = AbortSignal.timeout(30000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      response = await fetch(API + path, {
        ...options,
        signal,
        cache: 'no-store',
        headers: {
          ...options.headers,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
    } catch (error) {
      if (write)
        throw new SpotifyError(
          'Se perdió la respuesta de Spotify. Es necesario comprobar la playlist antes de repetir.',
          0,
          'NETWORK',
          true,
        );
      if (options.signal?.aborted) throw error;
      if (attempt < 3) {
        await pause(1000 * 2 ** attempt, options.signal ?? undefined);
        continue;
      }
      throw new SpotifyError('No se pudo contactar con Spotify. Revisa tu conexión.');
    }
    let body: any;
    try {
      body = response.status === 204 ? undefined : await response.json();
    } catch {
      if (write && response.ok)
        throw new SpotifyError(
          'Spotify recibió la solicitud pero no se pudo leer su respuesta.',
          response.status,
          'INVALID_RESPONSE',
          true,
        );
    }
    if (response.ok) return body as T;
    if (response.status === 401 && !refreshed) {
      await accessToken(true);
      refreshed = true;
      continue;
    }
    const reason = body?.error?.reason;
    if (response.status === 429) {
      if (reason === 'QUOTA_EXCEEDED')
        throw new SpotifyError(
          'Se agotó la cuota de desarrollo de Spotify. El progreso se conserva; reintenta más tarde.',
          429,
          reason,
        );
      const retry = response.headers.get('Retry-After');
      const seconds = retry ? Number(retry) : NaN;
      const delay = Number.isFinite(seconds)
        ? seconds * 1000
        : Math.max(1000, Date.parse(retry || '') - Date.now() || 1000 * 2 ** attempt);
      if (attempt < 3 && delay <= 60000) {
        await pause(Math.max(1000, delay), options.signal ?? undefined);
        continue;
      }
      throw new SpotifyError(
        `Spotify pidió una pausa${
          Number.isFinite(seconds) ? ` de ${seconds} segundos` : ''
        }. El progreso se conserva.`,
        429,
        'RATE_LIMIT',
      );
    }
    if (!write && response.status >= 500 && attempt < 3) {
      await pause(1000 * 2 ** attempt, options.signal ?? undefined);
      continue;
    }
    const message =
      response.status === 403
        ? 'Spotify rechazó el acceso. Comprueba Premium, la lista de usuarios autorizados y los permisos.'
        : response.status === 401
        ? 'La sesión de Spotify ya no es válida. Vuelve a conectar.'
        : `Spotify devolvió un error (${response.status}).`;
    throw new SpotifyError(message, response.status, reason, write && response.status >= 500);
  }
  throw new SpotifyError('Spotify no respondió después de varios intentos.');
}

interface SearchTrack {
  id: string;
  uri: string;
  name: string;
  artists?: { name: string }[];
  album?: { name: string };
  duration_ms?: number;
  external_ids?: { isrc?: string };
  external_urls?: { spotify?: string };
  explicit?: boolean;
  is_playable?: boolean;
  restrictions?: { reason?: string };
}
export async function searchSpotify(query: string, signal?: AbortSignal): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  for (let page = 0; page < 3; page++) {
    const params = new URLSearchParams({
      q: query,
      type: 'track',
      limit: '10',
      offset: String(page * 10),
    });
    const result = await spotifyRequest<{ tracks: { items: SearchTrack[]; next?: string | null } }>(
      `/search?${params}`,
      { signal },
    );
    for (const track of result.tracks.items) {
      if (
        !track?.id ||
        !/^spotify:track:[a-zA-Z0-9]+$/.test(track.uri) ||
        track.is_playable === false ||
        track.restrictions?.reason
      )
        continue;
      if (!candidates.some((c) => c.id === track.id))
        candidates.push({
          id: track.id,
          uri: track.uri,
          title: track.name,
          artist: track.artists?.map((a) => a.name).join(', ') || '',
          album: track.album?.name || '',
          durationMs: track.duration_ms,
          isrc: track.external_ids?.isrc,
          url: track.external_urls?.spotify,
          explicit: track.explicit,
        });
    }
    if (!result.tracks.next) break;
  }
  return candidates;
}
export function createSpotifyPlaylist(name: string, isPublic: boolean) {
  if (isPublic && !hasPublicScope())
    throw new Error('Vuelve a autorizar Spotify con el permiso para playlists públicas.');
  return spotifyRequest<{ id: string; external_urls?: { spotify?: string } }>('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({
      name,
      public: isPublic,
      collaborative: false,
      description: 'Transferida desde mi copia personal de playlists.',
    }),
  });
}
export function addSpotifyItems(id: string, uris: string[]) {
  if (
    !uris.length ||
    uris.length > 100 ||
    uris.some((uri) => !/^spotify:track:[a-zA-Z0-9]+$/.test(uri))
  )
    throw new Error('Lote Spotify no válido.');
  return spotifyRequest<{ snapshot_id: string }>(`/playlists/${encodeURIComponent(id)}/items`, {
    method: 'POST',
    body: JSON.stringify({ uris }),
  });
}
export async function getSpotifyPlaylistUris(id: string): Promise<string[]> {
  const result: string[] = [];
  for (let offset = 0; ; offset += 50) {
    const page = await spotifyRequest<{
      items: { item?: { uri?: string }; track?: { uri?: string } }[];
      next?: string | null;
    }>(`/playlists/${encodeURIComponent(id)}/items?limit=50&offset=${offset}`);
    for (const row of page.items) result.push(row.item?.uri || row.track?.uri || 'unavailable');
    if (!page.next) return result;
  }
}
export function spotifySearchTerms(track: Track) {
  return `track:"${track.title.replace(/["\\]/g, ' ')}" artist:"${track.artist.replace(
    /["\\]/g,
    ' ',
  )}"`;
}
