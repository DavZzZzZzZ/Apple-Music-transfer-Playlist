import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Playlist } from '../types';
import {
  newYouTubePlan,
  searchYouTubePlan,
  searchYouTubeRow,
  sendYouTubePlan,
  type YouTubePlan,
} from '../services/youtube-transfer';
import {
  addYouTubeItem,
  createYouTubePlaylist,
  getYouTubeAccount,
  getYouTubePlaylistVideoIds,
  searchYouTube,
  YouTubeError,
  type YouTubeCandidate,
} from '../services/youtube';

vi.mock('../services/youtube', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/youtube')>()),
  addYouTubeItem: vi.fn(),
  createYouTubePlaylist: vi.fn(),
  getYouTubeAccount: vi.fn(),
  getYouTubePlaylistVideoIds: vi.fn(),
  searchYouTube: vi.fn(),
}));

const account = { id: `UC${'A'.repeat(22)}`, title: 'Canal ficticio' };
const playlist: Playlist = {
  id: 'local-a',
  name: 'Copia ficticia',
  source: 'manual',
  snapshotAt: '2026-12-11T00:00:00.000Z',
  tracks: [{ id: 'song-a', title: 'Canción', artist: 'Artista', album: 'Álbum' }],
};
const candidate = (i = 0): YouTubeCandidate => ({
  id: `v${String(i % 7).padStart(10, '0')}`,
  title: `Versión ${i}`,
  channel: 'Canal ficticio',
  url: `https://music.youtube.com/watch?v=v${String(i % 7).padStart(10, '0')}`,
});
const ready = (count = 3): YouTubePlan => {
  const plan = newYouTubePlan(
    { ...playlist, tracks: Array.from({ length: count }, () => ({ ...playlist.tracks[0] })) },
    account,
  );
  plan.rows = plan.rows.map((row, i) => ({
    ...row,
    candidates: [candidate(i)],
    selected: candidate(i),
    status: 'selected',
  }));
  return plan;
};
let remote: string[];
let durable: YouTubePlan | undefined;
const save = vi.fn(async (plan: YouTubePlan) => {
  durable = structuredClone(plan);
});
const progress = vi.fn();
const add = async (_target: string, id: string, position: number) => {
  expect(position).toBe(remote.length);
  remote.push(id);
};
beforeEach(() => {
  vi.clearAllMocks();
  remote = [];
  durable = undefined;
  save.mockImplementation(async (plan) => {
    durable = structuredClone(plan);
  });
  vi.mocked(getYouTubeAccount).mockResolvedValue(account);
  vi.mocked(createYouTubePlaylist).mockResolvedValue({
    id: 'PLfictitious123',
    url: 'https://music.youtube.com/playlist?list=PLfictitious123',
  });
  vi.mocked(addYouTubeItem).mockImplementation(add);
  vi.mocked(getYouTubePlaylistVideoIds).mockImplementation(async () => [...remote]);
  vi.mocked(searchYouTube).mockResolvedValue({ candidates: [candidate()] });
});

describe('revisión de YouTube', () => {
  it('preserva el origen y nunca selecciona ni siquiera un resultado único', async () => {
    const plan = newYouTubePlan(playlist, account);
    plan.rows[0].track.title = 'Solo cambia el borrador';
    expect(playlist.tracks[0].title).toBe('Canción');
    const result = await searchYouTubePlan(plan, save, progress);
    expect(result.rows[0]).toMatchObject({ status: 'review', candidates: [candidate()] });
    expect(result.rows[0].selected).toBeUndefined();
    expect(durable?.rows[0].status).toBe('review');
  });

  it('pausa al agotar cuota, guarda cada respuesta y retoma solo pendientes', async () => {
    const plan = ready(4);
    plan.rows[0].status = 'pending';
    plan.rows[0].selected = undefined;
    plan.rows[1].status = 'pending';
    plan.rows[1].selected = undefined;
    plan.rows[2].status = 'pending';
    plan.rows[2].selected = undefined;
    vi.mocked(searchYouTube)
      .mockResolvedValueOnce({ candidates: [candidate()] })
      .mockRejectedValueOnce(new YouTubeError('Cuota agotada', 403, 'quotaExceeded'));
    const paused = await searchYouTubePlan(plan, save, progress);
    expect(paused.state).toBe('paused');
    expect(paused.rows.map((row) => row.status)).toEqual([
      'review',
      'error',
      'pending',
      'selected',
    ]);
    expect(searchYouTube).toHaveBeenCalledTimes(2);
    await searchYouTubePlan(paused, save, progress);
    expect(searchYouTube).toHaveBeenCalledTimes(4);
    expect(durable?.rows[3].selected).toEqual(candidate(3));
  });

  it('une páginas sin duplicar candidatos y mantiene la revisión manual', async () => {
    const row = ready().rows[0];
    row.nextPageToken = 'next';
    vi.mocked(searchYouTube).mockResolvedValue({
      candidates: [candidate(), candidate(1)],
      nextPageToken: 'last',
    });
    const result = await searchYouTubeRow(row, true);
    expect(result.candidates.map((c) => c.id)).toEqual([candidate().id, candidate(1).id]);
    expect(result.status).toBe('review');
    expect(result.selected).toBeUndefined();
    expect(searchYouTube).toHaveBeenCalledWith(row.query, 'next', undefined);
  });
});

describe('envío de YouTube con checkpoints', () => {
  it('envía más de 200 posiciones, mantiene repeticiones y verifica el resultado completo', async () => {
    const plan = ready(205);
    const result = await sendYouTubePlan(plan, save, progress);
    expect(result.state).toBe('complete');
    expect(result.sent).toBe(205);
    expect(remote).toEqual(plan.rows.map((row) => row.selected!.id));
    expect(new Set(remote).size).toBe(7);
    expect(addYouTubeItem).toHaveBeenCalledTimes(205);
    expect(getYouTubePlaylistVideoIds).toHaveBeenCalledTimes(2);
    expect(save.mock.calls.some(([p]) => p.pendingPosition === 204 && p.sent === 204)).toBe(true);
  });

  it('no crea un destino si faltan decisiones o se conecta otro canal', async () => {
    const unreviewed = ready();
    unreviewed.rows[0].status = 'review';
    expect((await sendYouTubePlan(unreviewed, save, progress)).error).toContain('Elige');
    expect(createYouTubePlaylist).not.toHaveBeenCalled();
    vi.mocked(getYouTubeAccount).mockResolvedValue({
      id: `UC${'B'.repeat(22)}`,
      title: 'Otro canal',
    });
    expect((await sendYouTubePlan(ready(), save, progress)).error).toContain('otro canal');
    expect(createYouTubePlaylist).not.toHaveBeenCalled();
    expect(addYouTubeItem).not.toHaveBeenCalled();
  });

  it('detiene la cuota sin reintentos y continúa desde la última inserción confirmada', async () => {
    vi.mocked(addYouTubeItem)
      .mockImplementationOnce(add)
      .mockImplementationOnce(add)
      .mockRejectedValueOnce(new YouTubeError('Cuota agotada', 403, 'quotaExceeded'));
    const paused = await sendYouTubePlan(ready(4), save, progress);
    expect(paused).toMatchObject({ sent: 2, state: 'paused' });
    expect(paused.pendingPosition).toBeUndefined();
    expect(addYouTubeItem).toHaveBeenCalledTimes(3);
    const result = await sendYouTubePlan(paused, save, progress);
    expect(result.state).toBe('complete');
    expect(remote).toEqual(Array.from({ length: 4 }, (_, i) => candidate(i).id));
    expect(createYouTubePlaylist).toHaveBeenCalledTimes(1);
  });

  it('reconcilia una respuesta perdida sin repetir la canción insertada', async () => {
    vi.mocked(addYouTubeItem).mockImplementationOnce(async (...args) => {
      await add(...args);
      throw new YouTubeError('Respuesta perdida', 0, 'NETWORK', true);
    });
    const paused = await sendYouTubePlan(ready(), save, progress);
    expect(paused).toMatchObject({ state: 'uncertain', sent: 0, pendingPosition: 0 });
    expect(remote).toHaveLength(1);
    const result = await sendYouTubePlan(paused, save, progress);
    expect(result.state).toBe('complete');
    expect(remote).toEqual([candidate(0).id, candidate(1).id, candidate(2).id]);
    expect(addYouTubeItem).toHaveBeenCalledTimes(3);
  });

  it('no reenvía una inserción incierta que todavía no aparece en la lectura', async () => {
    vi.mocked(addYouTubeItem).mockRejectedValueOnce(
      new YouTubeError('Sin respuesta', 0, 'NETWORK', true),
    );
    const paused = await sendYouTubePlan(ready(), save, progress);
    const stillUncertain = await sendYouTubePlan(paused, save, progress);
    expect(stillUncertain).toMatchObject({ state: 'uncertain', pendingPosition: 0, sent: 0 });
    expect(addYouTubeItem).toHaveBeenCalledTimes(1);
  });

  it('no vuelve a crear una playlist cuyo ID se perdió o cuya creación quedó en curso', async () => {
    vi.mocked(createYouTubePlaylist).mockRejectedValueOnce(
      new YouTubeError('Sin ID', 0, 'NETWORK', true),
    );
    const paused = await sendYouTubePlan(ready(), save, progress);
    expect(paused.state).toBe('uncertain');
    await sendYouTubePlan(paused, save, progress);
    expect(createYouTubePlaylist).toHaveBeenCalledTimes(1);
    const interrupted = ready();
    interrupted.state = 'creating';
    await sendYouTubePlan(interrupted, save, progress);
    expect(createYouTubePlaylist).toHaveBeenCalledTimes(1);
  });

  it('se detiene si el destino cambió, aunque tenga la misma cantidad', async () => {
    const plan = ready();
    plan.targetId = 'PLfictitious123';
    plan.sent = 1;
    plan.state = 'paused';
    remote = [candidate(4).id];
    const result = await sendYouTubePlan(plan, save, progress);
    expect(result.state).toBe('paused');
    expect(result.error).toContain('cambió');
    expect(addYouTubeItem).not.toHaveBeenCalled();
  });

  it('conserva el marcador durable cuando falla el checkpoint después de una escritura', async () => {
    save.mockImplementation(async (plan) => {
      if (plan.sent === 1 && plan.pendingPosition === undefined) throw new Error('Disco lleno');
      durable = structuredClone(plan);
    });
    const original = ready();
    await expect(sendYouTubePlan(original, save, progress)).rejects.toThrow('progreso local');
    expect(durable).toMatchObject({ sent: 0, pendingPosition: 0, state: 'sending' });
    expect(remote).toHaveLength(1);
    expect(addYouTubeItem).toHaveBeenCalledTimes(1);
    save.mockImplementation(async (plan) => {
      durable = structuredClone(plan);
    });
    const completed = await sendYouTubePlan(
      original,
      save,
      progress,
      undefined,
      async () => durable,
    );
    expect(completed.state).toBe('complete');
    expect(addYouTubeItem).toHaveBeenCalledTimes(3);
  });

  it('no escribe si no pudo persistir la creación ni recrea después de perder el checkpoint con ID', async () => {
    save.mockRejectedValueOnce(new Error('No se puede guardar'));
    await expect(sendYouTubePlan(ready(), save, progress)).rejects.toThrow('progreso local');
    expect(createYouTubePlaylist).not.toHaveBeenCalled();
    save.mockImplementation(async (plan) => {
      if (plan.targetId) throw new Error('Error al guardar ID');
      durable = structuredClone(plan);
    });
    const original = ready();
    await expect(sendYouTubePlan(original, save, progress)).rejects.toThrow('progreso local');
    expect(durable).toMatchObject({ state: 'creating' });
    expect(durable?.targetId).toBeUndefined();
    save.mockImplementation(async (plan) => {
      durable = structuredClone(plan);
    });
    await sendYouTubePlan(original, save, progress, undefined, async () => durable);
    expect(createYouTubePlaylist).toHaveBeenCalledTimes(1);
    expect(addYouTubeItem).not.toHaveBeenCalled();
  });

  it('pausa entre escrituras y rechaza un borrador eliminado mientras esperaba', async () => {
    const controller = new AbortController();
    const result = await sendYouTubePlan(
      ready(),
      save,
      () => controller.abort(),
      controller.signal,
    );
    expect(result).toMatchObject({ state: 'paused', sent: 1 });
    expect(result.pendingPosition).toBeUndefined();
    expect(addYouTubeItem).toHaveBeenCalledTimes(1);
    await expect(
      sendYouTubePlan(ready(), save, progress, undefined, async () => undefined),
    ).rejects.toThrow('ya no existe');
  });
});
