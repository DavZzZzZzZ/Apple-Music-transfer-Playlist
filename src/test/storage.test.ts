import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteDB, openDB } from 'idb';
import {
  clearLocalData,
  deletePlaylist,
  listPlaylists,
  listTransfers,
  savePlaylist,
  savePlaylists,
  saveTransfer,
  deleteTransfer,
  listYouTubeTransfers,
  saveYouTubeTransfer,
} from '../lib/storage';
import type { Playlist } from '../types';
import type { TransferPlan } from '../services/transfer';
import type { YouTubePlan } from '../services/youtube-transfer';

const playlist: Playlist = {
  id: 'a',
  name: 'Mi copia',
  source: 'manual',
  snapshotAt: '2026-12-03T12:00:00.000Z',
  tracks: [{ id: '1', title: 'Canción', artist: 'Artista', album: '' }],
};
const transfer = {
  id: 'job-a',
  playlistId: 'a',
  createdAt: '2026-12-03T13:00:00.000Z',
  name: 'Mi copia',
  sourceSnapshotAt: playlist.snapshotAt,
  rows: [],
  sent: 0,
  state: 'review',
  public: false,
} satisfies TransferPlan;

beforeEach(clearLocalData);
const youtubeTransfer: YouTubePlan = {
  id: 'youtube-a',
  playlistId: 'a',
  name: playlist.name,
  sourceSnapshotAt: playlist.snapshotAt,
  createdAt: transfer.createdAt,
  rows: [],
  sent: 0,
  channelId: 'test-channel',
  channelTitle: 'Canal ficticio',
  state: 'review',
};

describe('local persistence', () => {
  it('stores full snapshots and returns independent clones', async () => {
    await savePlaylist(playlist);
    const loaded = await listPlaylists();
    expect(loaded).toEqual([playlist]);
    loaded[0].tracks[0].title = 'Changed in memory';
    expect((await listPlaylists())[0].tracks[0].title).toBe('Canción');
  });

  it('commits valid imports atomically and preserves previous state on a failed import', async () => {
    await savePlaylist(playlist);
    const invalid = { ...playlist, id: undefined } as unknown as Playlist;
    await expect(savePlaylists([{ ...playlist, id: 'b' }, invalid])).rejects.toBeDefined();
    expect(await listPlaylists()).toEqual([playlist]);
    await savePlaylists([
      { ...playlist, id: 'b' },
      { ...playlist, id: 'c' },
    ]);
    expect(await listPlaylists()).toHaveLength(3);
  });

  it('removes a playlist and its transfer checkpoints without touching others', async () => {
    await savePlaylists([playlist, { ...playlist, id: 'b' }]);
    await saveTransfer(transfer);
    await saveTransfer({ ...transfer, id: 'job-b', playlistId: 'b' });
    await saveYouTubeTransfer(youtubeTransfer);
    await saveYouTubeTransfer({ ...youtubeTransfer, id: 'youtube-b', playlistId: 'b' });
    await deletePlaylist('a');
    expect((await listPlaylists()).map((p) => p.id)).toEqual(['b']);
    expect((await listTransfers()).map((p) => p.id)).toEqual(['job-b']);
    expect((await listYouTubeTransfers()).map((p) => p.id)).toEqual(['youtube-b']);
    await deleteTransfer('job-b');
    expect(await listTransfers()).toEqual([]);
  });

  it('clears library and checkpoints', async () => {
    await savePlaylist(playlist);
    await saveTransfer(transfer);
    await saveYouTubeTransfer(youtubeTransfer);
    await clearLocalData();
    expect(await listPlaylists()).toEqual([]);
    expect(await listTransfers()).toEqual([]);
    expect(await listYouTubeTransfers()).toEqual([]);
  });

  it('upgrades the existing database without losing playlists or Spotify checkpoints', async () => {
    await deleteDB('mi-musica-local');
    const old = await openDB('mi-musica-local', 1, {
      upgrade(db) {
        db.createObjectStore('playlists', { keyPath: 'id' });
        db.createObjectStore('transfers', { keyPath: 'id' });
      },
    });
    await old.put('playlists', playlist);
    await old.put('transfers', transfer);
    old.close();
    expect(await listPlaylists()).toEqual([playlist]);
    expect(await listTransfers()).toEqual([transfer]);
    await saveYouTubeTransfer(youtubeTransfer);
    expect(await listYouTubeTransfers()).toEqual([youtubeTransfer]);
  });
});
