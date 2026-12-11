import Papa from 'papaparse';
import type { Playlist, Track } from '../types';

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PLAYLISTS = 2_000;
const MAX_TRACKS = 100_000;
const FORMAT = 'mi-musica';
const CSV_FORMAT = 'mi-musica-v1';
const columns = [
  'format',
  'record',
  'playlistId',
  'source',
  'sourceId',
  'name',
  'description',
  'snapshotAt',
  'position',
  'trackId',
  'title',
  'artist',
  'album',
  'durationMs',
  'isrc',
  'url',
  'catalogId',
  'explicit',
  'kind',
  'present',
];

function object(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${context}: se esperaba un objeto.`);
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string, max = 1_000, optional = false): string | undefined {
  if (optional && (value === undefined || value === null)) return undefined;
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim()))
    throw new Error(`Campo inválido: ${field}.`);
  return value;
}

function safeTrack(value: unknown, index: number): Track {
  const t = object(value, `Canción ${index + 1}`);
  const result: Track = {
    id: string(t.id, 'id de canción')!,
    title: string(t.title, 'título')!,
    artist: string(t.artist, 'artista', 2_000, true) ?? '',
    album: string(t.album, 'álbum', 2_000, true) ?? '',
  };
  if (t.durationMs !== undefined && t.durationMs !== null) {
    if (
      !Number.isSafeInteger(t.durationMs) ||
      (t.durationMs as number) < 0 ||
      (t.durationMs as number) > 604_800_000
    )
      throw new Error('Duración inválida.');
    result.durationMs = t.durationMs as number;
  }
  if (t.isrc !== undefined && t.isrc !== null && t.isrc !== '') {
    const isrc = string(t.isrc, 'ISRC', 20)!;
    if (!/^[A-Za-z0-9-]{12,15}$/.test(isrc)) throw new Error('ISRC inválido.');
    result.isrc = isrc;
  }
  if (t.url !== undefined && t.url !== null && t.url !== '') {
    const url = string(t.url, 'enlace', 2_048)!;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error();
    } catch {
      throw new Error('Los enlaces de canciones deben usar HTTPS y no incluir credenciales.');
    }
    result.url = url;
  }
  if (t.catalogId !== undefined && t.catalogId !== null)
    result.catalogId = string(t.catalogId, 'ID de catálogo', 1_000, true);
  if (t.explicit !== undefined && t.explicit !== null) {
    if (typeof t.explicit !== 'boolean') throw new Error('Indicador explícito inválido.');
    result.explicit = t.explicit;
  }
  if (t.kind !== undefined && t.kind !== null) {
    if (!['song', 'music-video', 'unknown'].includes(t.kind as string))
      throw new Error('Tipo de canción inválido.');
    result.kind = t.kind as Track['kind'];
  }
  return result;
}

function safePlaylists(value: unknown): Playlist[] {
  if (!Array.isArray(value) || value.length > MAX_PLAYLISTS)
    throw new Error(`El respaldo debe contener hasta ${MAX_PLAYLISTS} playlists.`);
  const ids = new Set<string>();
  let total = 0;
  return value.map((item, index) => {
    const p = object(item, `Playlist ${index + 1}`);
    const id = string(p.id, 'id de playlist')!;
    if (ids.has(id)) throw new Error('El respaldo contiene IDs de playlist repetidos.');
    ids.add(id);
    if (!['apple', 'manual', 'demo'].includes(p.source as string))
      throw new Error('Origen de playlist inválido.');
    const snapshotAt = string(p.snapshotAt, 'fecha', 40)!;
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        snapshotAt,
      ) ||
      !Number.isFinite(Date.parse(snapshotAt)) ||
      new Date(`${snapshotAt.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !==
        snapshotAt.slice(0, 10)
    )
      throw new Error('Fecha de copia inválida.');
    if (!Array.isArray(p.tracks) || (total += p.tracks.length) > MAX_TRACKS)
      throw new Error(`El respaldo supera ${MAX_TRACKS} canciones o no tiene una lista válida.`);
    const result: Playlist = {
      id,
      source: p.source as Playlist['source'],
      name: string(p.name, 'nombre')!,
      snapshotAt,
      tracks: p.tracks.map(safeTrack),
    };
    if (p.sourceId !== undefined && p.sourceId !== null)
      result.sourceId = string(p.sourceId, 'id original', 1_000, true);
    if (p.description !== undefined && p.description !== null)
      result.description = string(p.description, 'descripción', 10_000, true);
    return result;
  });
}

/** Whitelisting fields excludes credentials, API responses and unexpected properties. */
export function exportJson(playlists: Playlist[]): string {
  return JSON.stringify(
    {
      format: FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      playlists: safePlaylists(playlists),
    },
    null,
    2,
  );
}

// An apostrophe escapes formula-looking cells. Existing initial apostrophes are doubled,
// allowing the importer to restore the exact original string, including empty strings.
function encodeCell(value: unknown): string {
  const cell = value === undefined || value === null ? '' : String(value);
  return /^(?:\s*[=+\-@]|[\t\r\n'])/.test(cell) ? `'${cell}` : cell;
}
function decodeCell(cell: string): string {
  return cell.startsWith("'") && /^(?:\s*[=+\-@]|[\t\r\n'])/.test(cell.slice(1))
    ? cell.slice(1)
    : cell;
}

export function exportCsv(playlists: Playlist[]): string {
  const rows: string[][] = [];
  for (const playlist of safePlaylists(playlists)) {
    const base: Record<string, unknown> = { format: CSV_FORMAT, playlistId: playlist.id };
    const header = {
      ...base,
      record: 'playlist',
      source: playlist.source,
      sourceId: playlist.sourceId,
      name: playlist.name,
      description: playlist.description,
      snapshotAt: playlist.snapshotAt,
      present: ['sourceId', 'description']
        .filter((key) => playlist[key as keyof Playlist] !== undefined)
        .join('|'),
    };
    rows.push(columns.map((key) => encodeCell(header[key as keyof typeof header])));
    playlist.tracks.forEach((track, position) => {
      const row: Record<string, unknown> = {
        ...base,
        record: 'track',
        position,
        trackId: track.id,
        ...track,
        present: ['durationMs', 'isrc', 'url', 'catalogId', 'explicit', 'kind']
          .filter((key) => track[key as keyof Track] !== undefined)
          .join('|'),
      };
      rows.push(columns.map((key) => encodeCell(row[key])));
    });
  }
  return (
    '\uFEFF' + Papa.unparse({ fields: columns, data: rows }, { quotes: true, newline: '\r\n' })
  );
}

function parseCsv(text: string): Playlist[] {
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' });
  if (parsed.errors.length) throw new Error('El CSV tiene comillas o filas mal formadas.');
  const [headers, ...rows] = parsed.data;
  if (
    !headers ||
    columns.some((column) => !headers.includes(column)) ||
    new Set(headers).size !== headers.length
  )
    throw new Error('CSV no reconocido. Usa el formato exportado por Mi Música.');
  const playlists = new Map<string, Record<string, unknown>>();
  const tracks = new Map<string, Map<number, Record<string, unknown>>>();
  let trackCount = 0;
  for (const cells of rows) {
    if (cells.length !== headers.length)
      throw new Error('Una fila del CSV no tiene el número esperado de columnas.');
    const row = Object.fromEntries(headers.map((header, i) => [header, decodeCell(cells[i])]));
    const present = new Set(row.present.split('|'));
    if (row.format !== CSV_FORMAT) throw new Error('Versión de CSV no compatible.');
    if (row.record === 'playlist') {
      if (playlists.has(row.playlistId)) throw new Error('El CSV repite una cabecera de playlist.');
      if (playlists.size >= MAX_PLAYLISTS) throw new Error('Demasiadas playlists en el CSV.');
      playlists.set(row.playlistId, {
        id: row.playlistId,
        source: row.source,
        sourceId: present.has('sourceId') ? row.sourceId : undefined,
        name: row.name,
        description: present.has('description') ? row.description : undefined,
        snapshotAt: row.snapshotAt,
        tracks: [],
      });
    } else if (row.record === 'track') {
      if (++trackCount > MAX_TRACKS) throw new Error('Demasiadas canciones en el CSV.');
      if (!/^\d+$/.test(row.position) || !Number.isSafeInteger(Number(row.position)))
        throw new Error('Posición de canción inválida.');
      const position = Number(row.position);
      const playlistTracks = tracks.get(row.playlistId) ?? new Map();
      if (playlistTracks.has(position))
        throw new Error('El CSV repite una posición dentro de una playlist.');
      if (present.has('explicit') && row.explicit !== 'true' && row.explicit !== 'false')
        throw new Error('Indicador explícito inválido.');
      if (present.has('durationMs') && !/^\d+$/.test(row.durationMs))
        throw new Error('Duración inválida.');
      playlistTracks.set(position, {
        id: row.trackId,
        title: row.title,
        artist: row.artist,
        album: row.album,
        durationMs: present.has('durationMs') ? Number(row.durationMs) : undefined,
        isrc: present.has('isrc') ? row.isrc : undefined,
        url: present.has('url') ? row.url : undefined,
        catalogId: present.has('catalogId') ? row.catalogId : undefined,
        explicit: present.has('explicit') ? row.explicit === 'true' : undefined,
        kind: present.has('kind') ? row.kind : undefined,
      });
      tracks.set(row.playlistId, playlistTracks);
    } else throw new Error('Tipo de fila CSV no reconocido.');
  }
  for (const [id, positions] of tracks) {
    const playlist = playlists.get(id);
    if (!playlist) throw new Error('Hay canciones sin cabecera de playlist.');
    const ordered = [...positions.entries()].sort(([a], [b]) => a - b);
    if (ordered.some(([position], i) => position !== i))
      throw new Error('Las posiciones del CSV deben ser consecutivas desde cero.');
    playlist.tracks = ordered.map(([, track]) => track);
  }
  return safePlaylists([...playlists.values()]);
}

export function parseBackup(text: string, format: 'json' | 'csv'): Playlist[] {
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES)
    throw new Error('El archivo supera el límite de 50 MB.');
  if (format === 'csv') return parseCsv(text);
  let decoded: unknown;
  try {
    decoded = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('El archivo no es un JSON válido.');
  }
  const root = object(decoded, 'Respaldo');
  if (root.format !== FORMAT || root.version !== 1)
    throw new Error('Formato o versión de respaldo no compatible.');
  return safePlaylists(root.playlists);
}

export function downloadFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
