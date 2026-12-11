export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs?: number;
  isrc?: string;
  url?: string;
  catalogId?: string;
  explicit?: boolean;
  kind?: 'song' | 'music-video' | 'unknown';
}
export interface Playlist {
  id: string;
  source: 'apple' | 'manual' | 'demo';
  sourceId?: string;
  name: string;
  description?: string;
  snapshotAt: string;
  tracks: Track[];
}
export interface Progress {
  done: number;
  total: number;
  message: string;
}
