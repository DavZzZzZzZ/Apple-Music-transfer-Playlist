import type { Playlist, Progress, Track } from '../types';

interface MusicInstance {
  isAuthorized: boolean;
  musicUserToken?: string;
  authorize(): Promise<string>;
  unauthorize(): Promise<void>;
}
interface MusicKitGlobal {
  configure(options: {
    developerToken: string;
    app: { name: string; build: string };
  }): Promise<MusicInstance> | MusicInstance;
  getInstance(): MusicInstance;
}
declare global {
  interface Window {
    MusicKit?: MusicKitGlobal;
  }
}
interface Resource {
  id: string;
  type: string;
  attributes?: {
    name?: string;
    artistName?: string;
    albumName?: string;
    durationInMillis?: number;
    isrc?: string;
    url?: string;
    contentRating?: string;
    description?: { standard?: string };
    playParams?: { catalogId?: string };
  };
  relationships?: { catalog?: { data?: Resource[] } };
}
interface Page {
  data: Resource[];
  next?: string;
}
const APPLE_ORIGIN = 'https://api.music.apple.com';
const SDK_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
let token: { value: string; expiresAt: number } | undefined;
let preparation: Promise<void> | undefined;
let sdkLoad: Promise<void> | undefined;
let music: MusicInstance | undefined;

export const appleConfigured = () => import.meta.env.VITE_APPLE_ENABLED === 'true';
export const appleConnected = () => Boolean(music?.isAuthorized && music?.musicUserToken);

function loadSdk(): Promise<void> {
  if (window.MusicKit) return Promise.resolve();
  if (sdkLoad) return sdkLoad;
  sdkLoad = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const finish = () => {
      clearTimeout(timer);
      document.removeEventListener('musickitloaded', ready);
      script.onerror = null;
    };
    const ready = () => {
      if (window.MusicKit) {
        finish();
        resolve();
      }
    };
    const timer = window.setTimeout(() => {
      finish();
      script.remove();
      reject(
        new Error('MusicKit no respondió. Comprueba la conexión y vuelve a preparar Apple Music.'),
      );
    }, 25000);
    document.addEventListener('musickitloaded', ready);
    script.src = SDK_URL;
    script.async = true;
    script.onload = ready;
    script.onerror = () => {
      finish();
      script.remove();
      reject(new Error('No se pudo cargar MusicKit desde Apple.'));
    };
    document.head.append(script);
  }).catch((error) => {
    sdkLoad = undefined;
    throw error;
  });
  return sdkLoad;
}

async function developerToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 60000) return token.value;
  const response = await fetch(import.meta.env.VITE_APPLE_TOKEN_URL || '/api/apple-token', {
    cache: 'no-store',
    credentials: 'omit',
    headers: { Accept: 'application/json', 'X-App-Origin': location.origin },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok)
    throw new Error(
      `El servidor del token Apple respondió ${response.status}. Revisa su configuración.`,
    );
  const result = (await response.json()) as { token?: unknown; expiresAt?: unknown };
  if (
    typeof result.token !== 'string' ||
    typeof result.expiresAt !== 'number' ||
    result.expiresAt * 1000 <= Date.now()
  ) {
    throw new Error('El servidor devolvió un token Apple inválido o vencido.');
  }
  token = { value: result.token, expiresAt: result.expiresAt * 1000 };
  return token.value;
}

/** Call this BEFORE the user gesture that invokes connectApple; popups need that gesture. */
export async function prepareApple(): Promise<void> {
  if (!appleConfigured())
    throw new Error('Configura VITE_APPLE_ENABLED y el servidor del token Apple.');
  if (preparation) return preparation;
  preparation = (async () => {
    const [developer] = await Promise.all([developerToken(), loadSdk()]);
    if (!window.MusicKit) throw new Error('MusicKit no está disponible.');
    music = await window.MusicKit.configure({
      developerToken: developer,
      app: { name: 'Mi música', build: '1.0.0' },
    });
  })().finally(() => {
    preparation = undefined;
  });
  return preparation;
}

/** No network awaits before authorize(): call directly from a button click. */
export async function connectApple(): Promise<void> {
  if (!music) throw new Error('Prepara Apple Music antes de conectar.');
  if (!token || token.expiresAt <= Date.now())
    throw new Error('Vuelve a preparar Apple Music: el token expiró.');
  await music.authorize();
  if (!appleConnected()) throw new Error('Apple no concedió acceso a la biblioteca.');
}
export async function disconnectApple(): Promise<void> {
  if (music) await music.unauthorize();
  token = undefined;
}

function checkAbort(signal?: AbortSignal) {
  signal?.throwIfAborted();
}
async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Cancelado', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
function appleUrl(path: string): URL {
  const url = new URL(path, APPLE_ORIGIN);
  if (
    url.origin !== APPLE_ORIGIN ||
    !url.pathname.startsWith('/v1/') ||
    url.username ||
    url.password
  ) {
    throw new Error('Apple devolvió una URL de paginación no válida.');
  }
  return url;
}
async function request(path: string, signal?: AbortSignal): Promise<Page> {
  const url = appleUrl(path);
  for (let attempt = 0; attempt < 5; attempt++) {
    checkAbort(signal);
    if (!appleConnected()) throw new Error('Conecta Apple Music para leer tu biblioteca.');
    const developer = await developerToken();
    const timeout = AbortSignal.timeout(30000);
    let response: Response;
    try {
      response = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        headers: {
          Authorization: `Bearer ${developer}`,
          'Music-User-Token': music!.musicUserToken!,
        },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      checkAbort(signal);
      if (attempt === 4) throw error;
      await pause(1000 * 2 ** attempt, signal);
      continue;
    }
    if (response.status === 401 && attempt === 0) {
      token = undefined;
      continue;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      const retry = response.headers.get('Retry-After');
      const parsed =
        retry && /^\d+(\.\d+)?$/.test(retry)
          ? Number(retry) * 1000
          : retry
          ? Date.parse(retry) - Date.now()
          : 0;
      await pause(Math.max(Number.isFinite(parsed) ? parsed || 0 : 0, 1000 * 2 ** attempt), signal);
      continue;
    }
    if (response.status === 401 || response.status === 403)
      throw new Error(
        'Apple rechazó el acceso. Reautoriza la cuenta y comprueba la suscripción. La copia local se conserva.',
      );
    if (!response.ok)
      throw new Error(`Apple Music respondió ${response.status}. La copia anterior se conserva.`);
    const body = (await response.json()) as Page;
    if (!body || !Array.isArray(body.data)) throw new Error('Respuesta inesperada de Apple Music.');
    return body;
  }
  throw new Error('Apple Music no respondió después de varios intentos.');
}
async function allPages(path: string, signal?: AbortSignal): Promise<Resource[]> {
  const items: Resource[] = [];
  const seen = new Set<string>();
  let next: string | undefined = path;
  while (next) {
    const href = appleUrl(next).href;
    if (seen.has(href))
      throw new Error(
        'Apple repitió una página; se detuvo la lectura para evitar una copia incompleta.',
      );
    seen.add(href);
    const page = await request(href, signal);
    items.push(...page.data);
    next = page.next;
  }
  return items;
}
function trackFrom(resource: Resource, index: number): Track {
  const a = resource.attributes;
  if (!a?.name || !a.artistName)
    throw new Error('Una canción no tiene sus datos completos; no se reemplazó la copia anterior.');
  const kind =
    resource.type === 'songs' || resource.type === 'library-songs'
      ? 'song'
      : /music-videos$/.test(resource.type)
      ? 'music-video'
      : 'unknown';
  return {
    id: `${index}:${resource.id}`,
    title: a.name,
    artist: a.artistName,
    album: a.albumName || '',
    durationMs: a.durationInMillis,
    catalogId:
      a.playParams?.catalogId ||
      (resource.type === 'songs' ? resource.id : resource.relationships?.catalog?.data?.[0]?.id),
    isrc: a.isrc,
    url: a.url,
    explicit: a.contentRating ? a.contentRating === 'explicit' : undefined,
    kind,
  };
}

/** Only calls onPlaylist after every track page completed. Missing Apple playlists never delete local copies. */
export async function syncApple(
  onPlaylist: (playlist: Playlist) => Promise<void>,
  onProgress: (progress: Progress) => void,
  signal?: AbortSignal,
): Promise<{ saved: number; warnings: string[] }> {
  if (!appleConnected()) throw new Error('Conecta Apple Music antes de sincronizar.');
  const warnings: string[] = [];
  onProgress({ done: 0, total: 0, message: 'Leyendo la lista de playlists de Apple Music…' });
  const playlists = await allPages('/v1/me/library/playlists', signal);
  let storefront: string | undefined;
  try {
    storefront = (await request('/v1/me/storefront', signal)).data[0]?.id;
  } catch {
    checkAbort(signal);
    warnings.push(
      'No se pudo obtener la región de Apple: esta copia conserva los datos de biblioteca, pero puede no tener ISRC.',
    );
  }
  let saved = 0;
  for (let index = 0; index < playlists.length; index++) {
    checkAbort(signal);
    const item = playlists[index];
    const name = item.attributes?.name || 'Playlist sin nombre';
    onProgress({ done: index, total: playlists.length, message: `Leyendo «${name}»…` });
    try {
      const raw = await allPages(
        `/v1/me/library/playlists/${encodeURIComponent(item.id)}/tracks`,
        signal,
      );
      const tracks = raw.map(trackFrom);
      if (storefront) {
        const ids = [
          ...new Set(
            tracks.filter((t) => t.kind === 'song' && t.catalogId).map((t) => t.catalogId!),
          ),
        ];
        const catalog = new Map<string, Resource>();
        for (let offset = 0; offset < ids.length; offset += 100) {
          try {
            const page = await request(
              `/v1/catalog/${encodeURIComponent(storefront)}/songs?ids=${ids
                .slice(offset, offset + 100)
                .map(encodeURIComponent)
                .join(',')}`,
              signal,
            );
            page.data.forEach((value) => catalog.set(value.id, value));
          } catch {
            checkAbort(signal);
            warnings.push(
              `«${name}»: no se pudo enriquecer un lote con ISRC; los datos originales se conservaron.`,
            );
          }
        }
        tracks.forEach((track) => {
          const a = track.catalogId ? catalog.get(track.catalogId)?.attributes : undefined;
          if (a) {
            track.isrc ||= a.isrc;
            track.url ||= a.url;
            track.explicit ??= a.contentRating ? a.contentRating === 'explicit' : undefined;
          }
        });
      }
      await onPlaylist({
        id: `apple:${item.id}`,
        source: 'apple',
        sourceId: item.id,
        name,
        description: item.attributes?.description?.standard,
        snapshotAt: new Date().toISOString(),
        tracks,
      });
      saved++;
    } catch (error) {
      checkAbort(signal);
      warnings.push(
        `«${name}»: ${
          error instanceof Error
            ? error.message
            : 'No se pudo guardar; se conserva la copia anterior.'
        }`,
      );
    }
    onProgress({
      done: index + 1,
      total: playlists.length,
      message: `Procesadas ${index + 1} de ${playlists.length} playlists.`,
    });
  }
  return { saved, warnings };
}
