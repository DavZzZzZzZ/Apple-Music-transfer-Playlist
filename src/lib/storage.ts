import { openDB, type DBSchema } from 'idb';
import type { Playlist } from '../types';
import type { TransferPlan } from '../services/transfer';
import type { YouTubePlan } from '../services/youtube-transfer';
import { withYouTubePlanLock } from './youtube-lock';

interface MusicDatabase extends DBSchema {
  playlists: { key: string; value: Playlist };
  transfers: { key: string; value: TransferPlan };
  youtubeTransfers: { key: string; value: YouTubePlan };
}

// Only playlist metadata and transfer checkpoints live here. Tokens never do.
const database = () =>
  openDB<MusicDatabase>('mi-musica-local', 2, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('playlists', { keyPath: 'id' });
        db.createObjectStore('transfers', { keyPath: 'id' });
      }
      if (oldVersion < 2) db.createObjectStore('youtubeTransfers', { keyPath: 'id' });
    },
  });

export async function listPlaylists(): Promise<Playlist[]> {
  const db = await database();
  try {
    return (await db.getAll('playlists')).sort((a, b) => b.snapshotAt.localeCompare(a.snapshotAt));
  } finally {
    db.close();
  }
}

export async function savePlaylist(playlist: Playlist): Promise<void> {
  await savePlaylists([playlist]);
}

/** A whole import commits together or leaves the previous library untouched. */
export async function savePlaylists(playlists: Playlist[]): Promise<void> {
  const db = await database();
  try {
    const tx = db.transaction('playlists', 'readwrite');
    // Observe completion immediately; put() can also throw synchronously (invalid key).
    const done = tx.done;
    void done.catch(() => undefined);
    try {
      await Promise.all(playlists.map(async (playlist) => tx.store.put(playlist)));
      await done;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* The transaction may already have aborted. */
      }
      await tx.done.catch(() => undefined);
      throw error;
    }
  } finally {
    db.close();
  }
}

export async function deletePlaylist(id: string): Promise<void> {
  return withYouTubePlanLock('library', () => deletePlaylistUnlocked(id), true);
}
async function deletePlaylistUnlocked(id: string): Promise<void> {
  const db = await database();
  try {
    const tx = db.transaction(['playlists', 'transfers', 'youtubeTransfers'], 'readwrite');
    await tx.objectStore('playlists').delete(id);
    const jobs = await tx.objectStore('transfers').getAll();
    await Promise.all(
      jobs
        .filter((job) => job.playlistId === id)
        .map((job) => tx.objectStore('transfers').delete(job.id)),
    );
    const youtubeJobs = await tx.objectStore('youtubeTransfers').getAll();
    await Promise.all(
      youtubeJobs
        .filter((job) => job.playlistId === id)
        .map((job) => tx.objectStore('youtubeTransfers').delete(job.id)),
    );
    await tx.done;
  } finally {
    db.close();
  }
}

export async function clearLocalData(): Promise<void> {
  return withYouTubePlanLock('library', clearLocalDataUnlocked, true);
}
async function clearLocalDataUnlocked(): Promise<void> {
  const db = await database();
  try {
    const tx = db.transaction(['playlists', 'transfers', 'youtubeTransfers'], 'readwrite');
    await Promise.all([
      tx.objectStore('playlists').clear(),
      tx.objectStore('transfers').clear(),
      tx.objectStore('youtubeTransfers').clear(),
    ]);
    await tx.done;
  } finally {
    db.close();
  }
}

export async function saveTransfer(plan: TransferPlan): Promise<void> {
  const db = await database();
  try {
    await db.put('transfers', plan);
  } finally {
    db.close();
  }
}

export async function listTransfers(): Promise<TransferPlan[]> {
  const db = await database();
  try {
    return (await db.getAll('transfers')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } finally {
    db.close();
  }
}

export async function deleteTransfer(id: string): Promise<void> {
  const db = await database();
  try {
    await db.delete('transfers', id);
  } finally {
    db.close();
  }
}

export async function requestPersistence(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  return navigator.storage.persist();
}

export async function saveYouTubeTransfer(plan: YouTubePlan): Promise<void> {
  const db = await database();
  try {
    await db.put('youtubeTransfers', plan);
  } finally {
    db.close();
  }
}

export async function listYouTubeTransfers(): Promise<YouTubePlan[]> {
  const db = await database();
  try {
    return (await db.getAll('youtubeTransfers')).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  } finally {
    db.close();
  }
}

export async function deleteYouTubeTransfer(id: string): Promise<void> {
  return withYouTubePlanLock(id, () => deleteYouTubeTransferUnlocked(id), true);
}
async function deleteYouTubeTransferUnlocked(id: string): Promise<void> {
  const db = await database();
  try {
    await db.delete('youtubeTransfers', id);
  } finally {
    db.close();
  }
}
