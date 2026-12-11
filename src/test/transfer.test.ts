import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../types';
import {
  assessCandidates,
  buildPlan,
  chunks,
  reconcilePrefix,
  transferPlan,
  type TransferPlan,
} from '../services/transfer';
import {
  addSpotifyItems,
  createSpotifyPlaylist,
  getSpotifyPlaylistUris,
  SpotifyError,
  type Candidate,
} from '../services/spotify';
vi.mock('../services/spotify', async (importOriginal) => {
  const original = await importOriginal<typeof import('../services/spotify')>();
  return {
    ...original,
    addSpotifyItems: vi.fn(),
    createSpotifyPlaylist: vi.fn(),
    getSpotifyPlaylistUris: vi.fn(),
  };
});
const track: Track = {
  id: 'apple1',
  title: 'Canción',
  artist: 'Artista',
  album: 'Álbum',
  durationMs: 180000,
  isrc: 'COABC2600001',
  explicit: false,
};
const candidate: Candidate = {
  id: 'sp1',
  uri: 'spotify:track:sp1',
  title: 'Canción',
  artist: 'Artista',
  album: 'Álbum',
  durationMs: 181000,
  isrc: 'COABC2600001',
  explicit: false,
};
const makePlan = (count = 205): TransferPlan => ({
  id: 'plan1',
  playlistId: 'local1',
  name: 'Mi playlist',
  sourceSnapshotAt: '2026-12-03T00:00:00Z',
  createdAt: '2026-12-03T00:00:00Z',
  sent: 0,
  state: 'ready',
  public: false,
  rows: Array.from({ length: count }, (_, index) => ({
    index,
    track: { ...track, id: String(index) },
    candidates: [candidate],
    selected: { ...candidate, id: String(index), uri: `spotify:track:id${index}` },
    status: 'matched',
    reason: 'Elegida',
  })),
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createSpotifyPlaylist).mockResolvedValue({ id: 'created1' });
  vi.mocked(getSpotifyPlaylistUris).mockResolvedValue([]);
  vi.mocked(addSpotifyItems).mockResolvedValue({ snapshot_id: 'snapshot1' });
});
describe('matching conservador', () => {
  it('acepta una coincidencia única con todas las evidencias', () =>
    expect(assessCandidates(track, [candidate]).status).toBe('matched'));
  it('no cambia una grabación por una versión live', () =>
    expect(assessCandidates(track, [{ ...candidate, title: 'Canción (Live)' }]).status).toBe(
      'review',
    ));
  it('requiere revisión si falta ISRC, duración o versión explícita', () => {
    for (const patch of [{ isrc: undefined }, { durationMs: undefined }, { explicit: undefined }])
      expect(assessCandidates(track, [{ ...candidate, ...patch }]).status).toBe('review');
  });
  it('no decide entre duplicados del catálogo', () =>
    expect(assessCandidates(track, [candidate, { ...candidate, id: 'another' }]).status).toBe(
      'review',
    ));
  it('informa de búsqueda no exhaustiva al faltar resultados', () =>
    expect(assessCandidates(track, []).reason).toContain('no es una búsqueda exhaustiva'));
  it('el fallback sin ISRC exige álbum y duración exactos', () =>
    expect(
      assessCandidates({ ...track, isrc: undefined }, [{ ...candidate, album: 'Otro álbum' }])
        .status,
    ).toBe('review'));
});
describe('transferencias ordenadas y recuperables', () => {
  it('conserva una búsqueda cancelada como un plan reanudable', async () => {
    const controller = new AbortController();
    controller.abort();
    const checkpoints: TransferPlan[] = [];
    const result = await buildPlan(
      {
        id: 'local',
        source: 'manual',
        name: 'Lista',
        snapshotAt: '2026-12-03T00:00:00Z',
        tracks: [track, track],
      },
      vi.fn(),
      controller.signal,
      async (plan) => {
        checkpoints.push(plan);
      },
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((r) => r.status === 'error')).toBe(true);
    expect(checkpoints.at(-1)?.id).toBe(result.id);
    expect(createSpotifyPlaylist).not.toHaveBeenCalled();
  });
  it('conserva una playlist vacía sin enviar lotes vacíos', async () => {
    const result = await transferPlan(makePlan(0), async () => {}, vi.fn());
    expect(result.state).toBe('complete');
    expect(result.sent).toBe(0);
    expect(createSpotifyPlaylist).toHaveBeenCalledTimes(1);
    expect(addSpotifyItems).not.toHaveBeenCalled();
  });
  it('divide más de 200 canciones sin perder orden ni duplicados', () => {
    const input = Array.from({ length: 251 }, (_, i) => i % 9);
    const batches = chunks(input);
    expect(batches.map((b) => b.length)).toEqual([100, 100, 51]);
    expect(batches.flat()).toEqual(input);
  });
  it('escribe 205 canciones en tres lotes guardando antes de escribir', async () => {
    const saves: TransferPlan[] = [];
    const progress = vi.fn();
    vi.mocked(addSpotifyItems).mockImplementation(async (_id, uris) => {
      expect(saves.at(-1)?.pendingBatch?.count).toBe(uris.length);
      return { snapshot_id: 's' };
    });
    const result = await transferPlan(
      makePlan(),
      async (p) => {
        saves.push(p);
      },
      progress,
    );
    expect(result.state).toBe('complete');
    expect(result.sent).toBe(205);
    expect(addSpotifyItems).toHaveBeenCalledTimes(3);
    expect(vi.mocked(addSpotifyItems).mock.calls.map((c) => c[1].length)).toEqual([100, 100, 5]);
    expect(saves[0].state).toBe('creating');
    expect(createSpotifyPlaylist).toHaveBeenCalledWith('Mi playlist', false);
  });
  it('bloquea escrituras si quedan dudas', async () => {
    const plan = makePlan();
    plan.rows[0].status = 'review';
    const result = await transferPlan(plan, async () => {}, vi.fn());
    expect(result.state).toBe('paused');
    expect(createSpotifyPlaylist).not.toHaveBeenCalled();
  });
  it('no recrea una playlist después de perder la respuesta de creación', async () => {
    vi.mocked(createSpotifyPlaylist).mockRejectedValue(
      new SpotifyError('Sin respuesta', 0, 'NETWORK', true),
    );
    const result = await transferPlan(makePlan(), async () => {}, vi.fn());
    expect(result.state).toBe('uncertain');
    await transferPlan(result, async () => {}, vi.fn());
    expect(createSpotifyPlaylist).toHaveBeenCalledTimes(1);
  });
  it('reconcilia lote ambiguo aceptado antes de continuar, sin duplicarlo', async () => {
    const plan = makePlan();
    vi.mocked(addSpotifyItems).mockRejectedValueOnce(
      new SpotifyError('Sin respuesta', 0, 'NETWORK', true),
    );
    const first = await transferPlan(plan, async () => {}, vi.fn());
    expect(first.state).toBe('uncertain');
    expect(first.sent).toBe(0);
    vi.mocked(getSpotifyPlaylistUris).mockResolvedValue(
      plan.rows.slice(0, 100).map((r) => r.selected!.uri),
    );
    const resumed = await transferPlan(first, async () => {}, vi.fn());
    expect(resumed.sent).toBe(205);
    expect(resumed.state).toBe('complete');
    expect(vi.mocked(addSpotifyItems).mock.calls[1][1][0]).toBe('spotify:track:id100');
  });
  it('no reenvía un lote incierto si aún no aparece en una lectura', async () => {
    const plan = makePlan();
    plan.spotifyId = 'existing';
    plan.state = 'uncertain';
    plan.pendingBatch = { start: 0, count: 100 };
    const result = await transferPlan(plan, async () => {}, vi.fn());
    expect(result.state).toBe('uncertain');
    expect(addSpotifyItems).not.toHaveBeenCalled();
  });
  it('se detiene cuando alguien cambió el destino', async () => {
    const plan = makePlan();
    plan.spotifyId = 'existing';
    plan.sent = 1;
    vi.mocked(getSpotifyPlaylistUris).mockResolvedValue(['spotify:track:different']);
    const result = await transferPlan(plan, async () => {}, vi.fn());
    expect(result.state).toBe('paused');
    expect(addSpotifyItems).not.toHaveBeenCalled();
  });
  it('compara orden y duplicados, no solo cantidad', () => {
    expect(reconcilePrefix(['a', 'a'], ['a', 'a', 'b'], 1)).toBe(2);
    expect(() => reconcilePrefix(['a', 'b'], ['a', 'a', 'b'], 1)).toThrow();
  });
});
