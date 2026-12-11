import type { Playlist, Progress, Track } from '../types';
import { withYouTubePlanLock } from '../lib/youtube-lock';
import {
  addYouTubeItem,
  createYouTubePlaylist,
  getYouTubeAccount,
  getYouTubePlaylistVideoIds,
  searchYouTube,
  YouTubeError,
  type YouTubeAccount,
  type YouTubeCandidate,
} from './youtube';

export interface YouTubeRow {
  index: number;
  track: Track;
  candidates: YouTubeCandidate[];
  status: 'pending' | 'review' | 'missing' | 'selected' | 'excluded' | 'error';
  selected?: YouTubeCandidate;
  query: string;
  nextPageToken?: string;
  error?: string;
}
export interface YouTubePlan {
  id: string;
  playlistId: string;
  name: string;
  sourceSnapshotAt: string;
  rows: YouTubeRow[];
  channelId: string;
  channelTitle: string;
  targetId?: string;
  targetUrl?: string;
  sent: number;
  state: 'review' | 'creating' | 'sending' | 'paused' | 'complete' | 'uncertain';
  pendingPosition?: number;
  error?: string;
  createdAt: string;
}
type Save = (plan: YouTubePlan) => Promise<void>;
type ProgressCallback = (progress: Progress) => void;
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'La operación de YouTube se interrumpió.';
const editable = (plan: YouTubePlan) =>
  !plan.targetId && plan.pendingPosition === undefined && ['review', 'paused'].includes(plan.state);

export function newYouTubePlan(playlist: Playlist, account: YouTubeAccount): YouTubePlan {
  return {
    id: crypto.randomUUID(),
    playlistId: playlist.id,
    name: playlist.name,
    sourceSnapshotAt: playlist.snapshotAt,
    channelId: account.id,
    channelTitle: account.title,
    createdAt: new Date().toISOString(),
    sent: 0,
    state: 'review',
    rows: playlist.tracks.map((track, index) => ({
      index,
      track: structuredClone(track),
      candidates: [],
      status: 'pending',
      query: `${track.title} ${track.artist}`.trim().slice(0, 500),
    })),
  };
}

/** Every candidate, including a single exact-looking result, requires the user's selection. */
export async function searchYouTubeRow(
  row: YouTubeRow,
  more = false,
  signal?: AbortSignal,
): Promise<YouTubeRow> {
  if (signal?.aborted) throw signal.reason || new Error('Búsqueda cancelada.');
  if (more && !row.nextPageToken) return structuredClone(row);
  const result = await searchYouTube(row.query, more ? row.nextPageToken : undefined, signal);
  if (signal?.aborted) throw signal.reason || new Error('Búsqueda cancelada.');
  const candidates = more ? [...row.candidates] : [];
  for (const candidate of result.candidates) {
    if (!candidates.some((previous) => previous.id === candidate.id)) candidates.push(candidate);
  }
  if (more && result.nextPageToken && result.nextPageToken === row.nextPageToken)
    throw new YouTubeError(
      'YouTube repitió la página de resultados. Ajusta la búsqueda antes de reintentar.',
    );
  return {
    ...structuredClone(row),
    candidates,
    selected: undefined,
    status: candidates.length ? 'review' : 'missing',
    nextPageToken: result.nextPageToken,
    error: undefined,
  };
}

export async function searchYouTubePlan(
  original: YouTubePlan,
  onCheckpoint: Save,
  onProgress: ProgressCallback,
  signal?: AbortSignal,
): Promise<YouTubePlan> {
  if (!editable(original))
    throw new Error('Este borrador ya empezó a enviarse y no puede volver a buscarse.');
  const plan = structuredClone(original);
  plan.state = 'review';
  plan.error = undefined;
  for (let position = 0; position < plan.rows.length; position++) {
    const row = plan.rows[position];
    if (!['pending', 'error'].includes(row.status)) continue;
    if (signal?.aborted) {
      plan.state = 'paused';
      plan.error = 'Búsqueda pausada. Las canciones pendientes se conservan.';
      break;
    }
    try {
      plan.rows[position] = await searchYouTubeRow(row, false, signal);
    } catch (error) {
      plan.state = 'paused';
      plan.error = signal?.aborted
        ? 'Búsqueda pausada. Puedes continuar las pendientes.'
        : message(error);
      // A cancelled request remains pending; its result is not treated as "not found".
      if (!signal?.aborted)
        plan.rows[position] = { ...row, status: 'error', selected: undefined, error: plan.error };
      await onCheckpoint(structuredClone(plan));
      return plan;
    }
    await onCheckpoint(structuredClone(plan));
    onProgress({
      done: plan.rows.filter((item) => !['pending', 'error'].includes(item.status)).length,
      total: plan.rows.length,
      message: 'Resultados guardados. Cada canción requiere tu revisión.',
    });
  }
  await onCheckpoint(structuredClone(plan));
  return plan;
}

function selectedIds(plan: YouTubePlan): string[] {
  if (!plan.name.trim() || plan.name.length > 150)
    throw new Error('Guarda un nombre de entre 1 y 150 caracteres antes de transferir.');
  const ids: string[] = [];
  for (const [index, row] of plan.rows.entries()) {
    if (row.index !== index)
      throw new Error('El orden del borrador no es válido. Revisa sus datos.');
    if (row.status === 'excluded') continue;
    if (
      row.status !== 'selected' ||
      !row.selected ||
      !/^[A-Za-z0-9_-]{11}$/.test(row.selected.id) ||
      !row.candidates.some((candidate) => candidate.id === row.selected!.id)
    )
      throw new Error('Elige una versión o deja fuera cada canción antes de crear la playlist.');
    ids.push(row.selected.id);
  }
  if (!Number.isSafeInteger(plan.sent) || plan.sent < 0 || plan.sent > ids.length)
    throw new Error('El progreso guardado no es válido. No se enviarán canciones.');
  if (
    plan.pendingPosition !== undefined &&
    (plan.pendingPosition !== plan.sent || plan.pendingPosition >= ids.length)
  )
    throw new Error('La posición pendiente no es válida. Revisa el historial antes de continuar.');
  return ids;
}

class CheckpointError extends Error {
  constructor() {
    super(
      'No se pudo guardar el progreso local. Se detuvo la transferencia para evitar duplicados. Reabre el historial y verifica el destino antes de continuar.',
    );
  }
}
const running = new Set<string>();

/** A write is never retried until its durable checkpoint and the destination agree. */
export async function sendYouTubePlan(
  original: YouTubePlan,
  onCheckpoint: Save,
  onProgress: ProgressCallback,
  signal?: AbortSignal,
  loadLatest?: (id: string) => Promise<YouTubePlan | undefined>,
): Promise<YouTubePlan> {
  if (running.has(original.id)) throw new Error('Esta transferencia de YouTube ya está en curso.');
  running.add(original.id);
  const execute = async () => {
    const latest = loadLatest ? await loadLatest(original.id) : original;
    if (!latest || latest.id !== original.id)
      throw new Error('El historial ya no existe. Vuelve a abrir tus playlists.');
    let plan = structuredClone(latest);
    const save = async (changes: Partial<YouTubePlan>) => {
      const next = { ...plan, ...changes };
      try {
        await onCheckpoint(structuredClone(next));
      } catch {
        throw new CheckpointError();
      }
      // Keep the last confirmed checkpoint if persisting the next one fails.
      plan = next;
    };
    const pause = async () => {
      await save({
        state: plan.pendingPosition !== undefined ? 'uncertain' : 'paused',
        error: 'Transferencia pausada. Puedes verificar el destino y continuar.',
      });
      return plan;
    };
    try {
      const ids = selectedIds(plan);
      if (plan.state === 'complete') return plan;
      if (
        !plan.targetId &&
        (['creating', 'sending', 'uncertain'].includes(plan.state) ||
          plan.sent > 0 ||
          plan.pendingPosition !== undefined)
      ) {
        await save({
          state: 'uncertain',
          error:
            'No se conoce el resultado de la creación anterior. Comprueba tu biblioteca de YouTube. No se creará otra playlist automáticamente.',
        });
        return plan;
      }
      if (signal?.aborted) return await pause();
      const account = await getYouTubeAccount(signal);
      if (account.id !== plan.channelId)
        throw new Error(
          'Este borrador pertenece a otro canal. Conecta el canal indicado antes de continuar.',
        );
      if (signal?.aborted) return await pause();
      if (!plan.targetId) {
        await save({ state: 'creating', error: undefined });
        if (signal?.aborted) return await pause(); // No request was sent yet.
        let created: Awaited<ReturnType<typeof createYouTubePlaylist>>;
        try {
          created = await createYouTubePlaylist(plan.name);
        } catch (error) {
          await save({
            state: error instanceof YouTubeError && !error.uncertain ? 'paused' : 'uncertain',
            error: message(error),
          });
          return plan;
        }
        if (!created.id) {
          await save({
            state: 'uncertain',
            error:
              'YouTube pudo crear la playlist, pero falta su identificador. Revisa tu biblioteca antes de repetir.',
          });
          return plan;
        }
        await save({
          targetId: created.id,
          targetUrl: created.url,
          sent: 0,
          state: 'sending',
          error: undefined,
        });
      }
      if (signal?.aborted) return await pause();
      const observed = await getYouTubePlaylistVideoIds(plan.targetId!, signal);
      if (
        observed.some((id, index) => id !== ids[index]) ||
        observed.length < plan.sent ||
        observed.length > ids.length
      )
        throw new Error(
          'La playlist de YouTube cambió o contiene canciones inesperadas. No se añadirá nada hasta revisar el destino.',
        );
      if (plan.pendingPosition !== undefined) {
        if (observed.length === plan.sent) {
          await save({
            state: 'uncertain',
            error:
              'La última canción aún no puede confirmarse en YouTube. Espera y vuelve a verificar; no se repetirá porque podría duplicarse.',
          });
          return plan;
        }
        if (observed.length !== plan.sent + 1)
          throw new Error(
            'El destino no coincide con la única inserción pendiente. Revisa la playlist antes de continuar.',
          );
        await save({
          sent: observed.length,
          pendingPosition: undefined,
          state: 'sending',
          error: undefined,
        });
      } else {
        if (observed.length !== plan.sent)
          throw new Error(
            'El destino contiene cambios fuera del progreso confirmado. No se añadirán canciones.',
          );
        await save({ state: 'sending', error: undefined });
      }
      while (plan.sent < ids.length) {
        if (signal?.aborted) return await pause();
        await save({ state: 'sending', pendingPosition: plan.sent, error: undefined });
        if (signal?.aborted) {
          await save({ pendingPosition: undefined }); // Cancelled before the request, so nothing is ambiguous.
          return await pause();
        }
        try {
          await addYouTubeItem(plan.targetId!, ids[plan.sent], plan.sent);
        } catch (error) {
          const definite = error instanceof YouTubeError && !error.uncertain;
          await save({
            state: definite ? 'paused' : 'uncertain',
            pendingPosition: definite ? undefined : plan.pendingPosition,
            error: message(error),
          });
          return plan;
        }
        await save({ sent: plan.sent + 1, pendingPosition: undefined, state: 'sending' });
        onProgress({
          done: plan.sent,
          total: ids.length,
          message: `Enviadas ${plan.sent} de ${ids.length} canciones a YouTube.`,
        });
      }
      if (signal?.aborted) return await pause();
      const final = await getYouTubePlaylistVideoIds(plan.targetId!, signal);
      if (final.length !== ids.length || final.some((id, index) => id !== ids[index]))
        throw new Error(
          'No se pudo confirmar el resultado completo en orden. Verifica el destino antes de dar la transferencia por terminada.',
        );
      await save({ state: 'complete', error: undefined });
      return plan;
    } catch (error) {
      // Never replace a durable in-flight marker after a failed local commit.
      if (error instanceof CheckpointError) throw error;
      await save({
        state:
          plan.pendingPosition !== undefined ||
          plan.state === 'creating' ||
          plan.state === 'uncertain'
            ? 'uncertain'
            : 'paused',
        error: signal?.aborted ? 'Operación pausada. El progreso queda guardado.' : message(error),
      });
      return plan;
    }
  };
  try {
    return await withYouTubePlanLock(original.id, execute);
  } finally {
    running.delete(original.id);
  }
}
