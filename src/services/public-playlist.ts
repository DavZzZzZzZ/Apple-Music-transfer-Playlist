import { parseBackup } from '../lib/backup';
import type { Playlist } from '../types';

export type PublicPlaylistResult = {
  playlist: Playlist;
  reportedCount: number;
  retrievedCount: number;
  sourceUrl: string;
  warnings: string[];
};

export function normalizePlaylistUrl(input: string): { url: string; id: string } {
  const error = new Error(
    'Pega el enlace HTTPS de una playlist de Apple Music, no el código iframe ni una canción.',
  );
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw error;
  }
  if (
    input.length > 2048 ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !['music.apple.com', 'embed.music.apple.com'].includes(url.hostname)
  )
    throw error;
  const path = url.pathname.replace(/\/$/, '');
  const match = path.match(/^\/[a-z]{2}\/playlist\/(?:[^/]+\/)?(pl\.[a-zA-Z0-9.-]+)$/);
  if (!match || /[\\\x00-\x20]/.test(path)) throw error;
  return { url: `https://music.apple.com${path}`, id: match[1] };
}

export async function extractPublicPlaylist(
  input: string,
  expectedCount: number,
  signal?: AbortSignal,
): Promise<PublicPlaylistResult> {
  const { url, id } = normalizePlaylistUrl(input);
  if (!Number.isInteger(expectedCount) || expectedCount < 0 || expectedCount > 100_000)
    throw new Error('Indica el número de canciones que ves en Apple Music, entre 0 y 100.000.');
  let response: Response;
  try {
    response = await fetch(import.meta.env.VITE_PUBLIC_PLAYLIST_URL || '/api/public-playlist', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-App-Origin': location.origin,
      },
      body: JSON.stringify({ url, expectedCount }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
    });
  } catch {
    if (signal?.aborted) throw new Error('Lectura cancelada.');
    throw new Error(
      'No se pudo contactar con el lector de enlaces. Comprueba la conexión y que el servidor esté iniciado.',
    );
  }
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error(
      'El lector de enlaces no está disponible. Inicia el servidor siguiendo las instrucciones del proyecto.',
    );
  const body = await response.text();
  if (body.length > 50 * 1024 * 1024) throw new Error('La respuesta supera el tamaño admitido.');
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error('El servidor devolvió una respuesta inválida.');
  }
  if (!response.ok) {
    const message =
      typeof data?.message === 'string'
        ? data.message.slice(0, 1000)
        : 'No se pudo leer esta playlist.';
    throw new Error(
      response.status === 429 ? `${message} Espera antes de volver a intentarlo.` : message,
    );
  }
  const playlists = parseBackup(JSON.stringify(data?.backup), 'json');
  if (
    playlists.length !== 1 ||
    playlists[0].sourceId !== id ||
    playlists[0].id !== `apple-public:${id}` ||
    playlists[0].source !== 'manual' ||
    data.reportedCount !== expectedCount ||
    data.retrievedCount !== expectedCount ||
    playlists[0].tracks.length !== expectedCount
  )
    throw new Error(
      'La respuesta no coincide con la playlist y el total solicitado. No se preparó una copia incompleta.',
    );
  if (
    typeof data.sourceUrl !== 'string' ||
    normalizePlaylistUrl(data.sourceUrl).id !== id ||
    !Array.isArray(data.warnings) ||
    data.warnings.length > 100 ||
    data.warnings.some((warning: unknown) => typeof warning !== 'string' || warning.length > 2000)
  )
    throw new Error('El lector devolvió datos de verificación inválidos.');
  return {
    playlist: playlists[0],
    reportedCount: data.reportedCount,
    retrievedCount: data.retrievedCount,
    sourceUrl: normalizePlaylistUrl(data.sourceUrl).url,
    warnings: data.warnings,
  };
}
