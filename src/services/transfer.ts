import type { Playlist, Progress, Track } from '../types';
import {
  addSpotifyItems,
  createSpotifyPlaylist,
  getSpotifyPlaylistUris,
  searchSpotify,
  SpotifyError,
  spotifySearchTerms,
  type Candidate,
} from './spotify';
export type { Candidate } from './spotify';
export interface MatchRow {
  index: number;
  track: Track;
  candidates: Candidate[];
  status: 'matched' | 'review' | 'missing' | 'excluded' | 'error';
  selected?: Candidate;
  reason: string;
}
export interface TransferPlan {
  id: string;
  playlistId: string;
  name: string;
  sourceSnapshotAt: string;
  rows: MatchRow[];
  spotifyId?: string;
  spotifyUrl?: string;
  sent: number;
  state: 'review' | 'ready' | 'creating' | 'sending' | 'paused' | 'complete' | 'uncertain';
  error?: string;
  public: boolean;
  createdAt: string;
  pendingBatch?: { start: number; count: number };
}
const clean = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const isrc = (text?: string) => text?.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** No fuzzy score is promoted to a confirmed match. Missing evidence requires a person. */
export function assessCandidates(track: Track, candidates: Candidate[], index = 0): MatchRow {
  const base = { index, track, candidates };
  if (!candidates.length)
    return {
      ...base,
      status: 'missing',
      reason:
        'Sin resultados en las páginas consultadas. Puedes reintentar o excluirla; no es una búsqueda exhaustiva.',
    };
  const safe = candidates.filter((c) => {
    const titleAndArtist =
      clean(track.title) === clean(c.title) && clean(track.artist) === clean(c.artist);
    const album = Boolean(track.album && c.album && clean(track.album) === clean(c.album));
    const duration =
      track.durationMs !== undefined &&
      c.durationMs !== undefined &&
      Math.abs(track.durationMs - c.durationMs) <= 2000;
    const version =
      track.explicit !== undefined && c.explicit !== undefined && track.explicit === c.explicit;
    const code = track.isrc ? Boolean(c.isrc && isrc(track.isrc) === isrc(c.isrc)) : true;
    return titleAndArtist && album && duration && version && code;
  });
  // Even two apparently identical results may be different editions. Never silently choose one.
  if (safe.length === 1 && candidates.length === 1)
    return {
      ...base,
      status: 'matched',
      selected: safe[0],
      reason: track.isrc
        ? 'ISRC, título, artista, álbum, duración y versión coinciden.'
        : 'Título, artista, álbum, duración y versión coinciden exactamente.',
    };
  return {
    ...base,
    status: 'review',
    reason:
      safe.length > 1 || candidates.length > 1
        ? 'Hay varias versiones posibles. Elige la edición correcta.'
        : 'Faltan datos o hay diferencias de edición, duración, artista o álbum. Revisa antes de elegir.',
  };
}
async function matchRow(track: Track, index: number, signal?: AbortSignal): Promise<MatchRow> {
  if (track.kind === 'music-video' || track.kind === 'unknown')
    return {
      index,
      track,
      candidates: [],
      status: 'review',
      reason: 'Este elemento no está identificado como canción. Debes revisarlo o excluirlo.',
    };
  let candidates: Candidate[] = [];
  if (track.isrc) candidates = await searchSpotify(`isrc:${isrc(track.isrc)}`, signal);
  const exactCode = track.isrc ? candidates.filter((c) => isrc(c.isrc) === isrc(track.isrc)) : [];
  if (exactCode.length) candidates = exactCode;
  else {
    const byName = await searchSpotify(spotifySearchTerms(track), signal);
    candidates = [
      ...candidates,
      ...byName.filter((c) => !candidates.some((previous) => previous.id === c.id)),
    ];
  }
  if (!candidates.length && track.album)
    candidates = await searchSpotify(
      `${spotifySearchTerms(track)} album:"${track.album.replace(/["\\]/g, ' ')}"`,
      signal,
    );
  return assessCandidates(track, candidates, index);
}
export async function buildPlan(
  playlist: Playlist,
  onProgress: (progress: Progress) => void,
  signal?: AbortSignal,
  onCheckpoint?: (plan: TransferPlan) => Promise<void>,
): Promise<TransferPlan> {
  const rows: MatchRow[] = playlist.tracks.map((track, index) => ({
    index,
    track,
    candidates: [],
    status: 'error',
    reason: 'Búsqueda pendiente. Usa Reintentar pendientes para continuar.',
  }));
  const plan: TransferPlan = {
    id: crypto.randomUUID(),
    playlistId: playlist.id,
    name: playlist.name,
    sourceSnapshotAt: playlist.snapshotAt,
    rows,
    sent: 0,
    state: 'review',
    public: false,
    createdAt: new Date().toISOString(),
  };
  await onCheckpoint?.(structuredClone(plan));
  for (const [index, track] of playlist.tracks.entries()) {
    if (signal?.aborted) break;
    try {
      rows[index] = await matchRow(track, index, signal);
    } catch (error) {
      if (signal?.aborted) break;
      const message = error instanceof Error ? error.message : 'No se pudo buscar esta canción.';
      rows[index] = { index, track, candidates: [], status: 'error', reason: message };
      // An auth/quota/network failure affects following requests too. Preserve a reviewable plan.
      if (error instanceof SpotifyError) {
        for (let next = index + 1; next < playlist.tracks.length; next++)
          rows[next] = {
            index: next,
            track: playlist.tracks[next],
            candidates: [],
            status: 'error',
            reason: `Búsqueda pausada: ${message}`,
          };
        onProgress({ done: index + 1, total: playlist.tracks.length, message });
        break;
      }
    }
    onProgress({
      done: index + 1,
      total: playlist.tracks.length,
      message: `Revisadas ${index + 1} de ${playlist.tracks.length} canciones`,
    });
    if (index % 10 === 0) await onCheckpoint?.(structuredClone(plan));
  }
  plan.state = rows.every((r) => r.status === 'matched' || r.status === 'excluded')
    ? 'ready'
    : 'review';
  await onCheckpoint?.(structuredClone(plan));
  return plan;
}
export async function retryRow(row: MatchRow): Promise<MatchRow> {
  try {
    return await matchRow(row.track, row.index);
  } catch (error) {
    return {
      ...row,
      status: 'error',
      selected: undefined,
      reason: error instanceof Error ? error.message : 'Falló la búsqueda.',
    };
  }
}
export function chunks<T>(items: T[], size = 100): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('Tamaño de lote no válido.');
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}
function approvedUris(plan: TransferPlan) {
  if (
    plan.rows.some(
      (row) => row.status !== 'excluded' && (row.status !== 'matched' || !row.selected),
    )
  )
    throw new Error('Resuelve o excluye todas las canciones pendientes antes de transferir.');
  return [...plan.rows]
    .sort((a, b) => a.index - b.index)
    .filter((r) => r.status === 'matched')
    .map((r) => r.selected!.uri);
}
/** Compare full ordered prefixes, including intentional duplicates. A count alone is unsafe. */
export function reconcilePrefix(observed: string[], expected: string[], confirmed: number): number {
  if (
    observed.length < confirmed ||
    observed.length > expected.length ||
    observed.some((uri, index) => uri !== expected[index])
  )
    throw new Error(
      'La playlist de Spotify cambió o contiene elementos inesperados. No se añadirá nada: revisa el destino antes de continuar.',
    );
  return observed.length;
}
const inFlight = new Set<string>();
export async function transferPlan(
  original: TransferPlan,
  onSave: (plan: TransferPlan) => Promise<void>,
  onProgress: (progress: Progress) => void,
): Promise<TransferPlan> {
  if (inFlight.has(original.id)) throw new Error('Esta transferencia ya está en curso.');
  inFlight.add(original.id);
  let plan: TransferPlan = structuredClone(original);
  const save = async (changes: Partial<TransferPlan>) => {
    plan = { ...plan, ...changes };
    await onSave(structuredClone(plan));
  };
  try {
    const uris = approvedUris(plan);
    if (plan.state === 'complete') return plan;
    if (!plan.spotifyId && ['creating', 'uncertain'].includes(plan.state))
      throw new Error(
        'La creación anterior tiene un resultado incierto. Busca la playlist en Spotify y comprueba qué ocurrió. No se creará otra automáticamente.',
      );
    if (!plan.spotifyId) {
      await save({ state: 'creating', error: undefined });
      let created: Awaited<ReturnType<typeof createSpotifyPlaylist>>;
      try {
        created = await createSpotifyPlaylist(plan.name, plan.public);
      } catch (error) {
        await save({
          state: error instanceof SpotifyError && !error.uncertain ? 'paused' : 'uncertain',
          error: error instanceof Error ? error.message : 'No se pudo confirmar la creación.',
        });
        return plan;
      }
      if (!created?.id) {
        await save({
          state: 'uncertain',
          error:
            'Spotify no devolvió el identificador. Comprueba la playlist en Spotify antes de crear otra.',
        });
        return plan;
      }
      await save({
        spotifyId: created.id,
        spotifyUrl:
          created.external_urls?.spotify || `https://open.spotify.com/playlist/${created.id}`,
        state: 'sending',
        sent: 0,
      });
    }
    // Read before sending, also after reload or a failed POST. Avoid duplicate batches.
    const observed = await getSpotifyPlaylistUris(plan.spotifyId!);
    const confirmed = reconcilePrefix(observed, uris, plan.sent);
    if (plan.pendingBatch && confirmed !== plan.pendingBatch.start + plan.pendingBatch.count) {
      await save({
        state: 'uncertain',
        error:
          'El último lote todavía no se puede confirmar completo en Spotify. Espera y comprueba de nuevo. No se repetirá automáticamente porque podría duplicar canciones.',
      });
      return plan;
    }
    await save({ sent: confirmed, state: 'sending', error: undefined, pendingBatch: undefined });
    for (const batch of chunks(uris.slice(plan.sent))) {
      await save({ state: 'sending', pendingBatch: { start: plan.sent, count: batch.length } }); // Persist before mutation.
      try {
        await addSpotifyItems(plan.spotifyId!, batch);
      } catch (error) {
        if (error instanceof SpotifyError && error.uncertain) {
          // Do not immediately resend: eventual consistency can temporarily hide an accepted batch.
          await save({
            state: 'uncertain',
            error: `${error.message} Espera y usa Reanudar para comprobar el destino.`,
          });
        } else
          await save({
            state: 'paused',
            pendingBatch: undefined,
            error: error instanceof Error ? error.message : 'Transferencia pausada.',
          });
        return plan;
      }
      await save({ sent: plan.sent + batch.length, pendingBatch: undefined });
      onProgress({
        done: plan.sent,
        total: uris.length,
        message: `Transferidas ${plan.sent} de ${uris.length} canciones`,
      });
    }
    await save({ state: 'complete', error: undefined });
    return plan;
  } catch (error) {
    await save({
      state: plan.state === 'creating' || plan.state === 'uncertain' ? 'uncertain' : 'paused',
      error: error instanceof Error ? error.message : 'Transferencia pausada.',
    });
    return plan;
  } finally {
    inFlight.delete(original.id);
  }
}
