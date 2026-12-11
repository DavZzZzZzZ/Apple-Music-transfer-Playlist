import { describe, expect, it } from 'vitest';
import Papa from 'papaparse';
import { exportCsv, exportJson, parseBackup } from '../lib/backup';
import type { Playlist } from '../types';

const playlist: Playlist = {
  id: 'test-1',
  source: 'apple',
  sourceId: 'p.original',
  name: 'Canciones, "mías" 🎵',
  description: 'Primera línea\nSegunda línea',
  snapshotAt: '2026-12-03T12:00:00.000Z',
  tracks: [
    {
      id: 'same-id',
      title: 'Música de aquí',
      artist: 'Peña, Sol',
      album: '"Sueño"',
      durationMs: 230000,
      isrc: 'USABC1234567',
      url: 'https://music.apple.com/co/song/123',
      catalogId: '123',
      explicit: false,
      kind: 'song',
    },
    { id: 'same-id', title: 'Música de aquí', artist: 'Peña, Sol', album: '"Sueño"' },
  ],
};

describe('backups', () => {
  it.each(['json', 'csv'] as const)(
    'roundtrips Unicode, duplicate songs and ordering in %s',
    (format) => {
      const input: Playlist[] = [
        playlist,
        { ...playlist, id: 'empty', name: 'Vacía', description: '', sourceId: '', tracks: [] },
      ];
      const encoded = format === 'json' ? exportJson(input) : exportCsv(input);
      expect(parseBackup(encoded, format)).toEqual(input);
    },
  );

  it('roundtrips 250 tracks, empty playlists and an empty library', () => {
    const long = {
      ...playlist,
      tracks: Array.from({ length: 250 }, (_, i) => ({
        ...playlist.tracks[0],
        title: `Pista ${i}`,
        id: String(i),
      })),
    };
    expect(parseBackup(exportCsv([long]), 'csv')[0].tracks).toEqual(long.tracks);
    expect(parseBackup(exportCsv([]), 'csv')).toEqual([]);
    expect(parseBackup(exportJson([]), 'json')).toEqual([]);
  });

  it('neutralizes spreadsheet formulas while restoring literal text', () => {
    const titles = [
      '=HYPERLINK("https://example.com")',
      '+cmd',
      '-2+3',
      '@sum',
      '\t=2+3',
      '\r=2+3',
      '\n=2+3',
      '  =2+3',
      "'literal",
      "''literal",
    ];
    const input = [
      {
        ...playlist,
        name: '=SUM(A1)',
        tracks: titles.map((title, i) => ({ id: String(i), title, artist: '', album: '' })),
      },
    ];
    const csv = exportCsv(input);
    const rows = Papa.parse<string[]>(csv).data;
    const titleIndex = rows[0].indexOf('title');
    expect(rows[2][titleIndex]).toBe(`'${titles[0]}`);
    expect(parseBackup(csv, 'csv')).toEqual(input);
  });

  it('whitelists fields so tokens cannot be exported or imported', () => {
    const unsafe = [
      {
        ...playlist,
        access_token: 'secret',
        tracks: [{ ...playlist.tracks[0], refresh_token: 'secret' }],
      },
    ];
    const json = exportJson(unsafe);
    expect(json).not.toContain('secret');
    const root = JSON.parse(json);
    root.playlists[0].password = 'secret';
    expect(parseBackup(JSON.stringify(root), 'json')[0]).not.toHaveProperty('password');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'http://example.com',
    'https://user:password@example.com',
  ])('rejects unsafe link %s', (url) => {
    const root = JSON.parse(exportJson([playlist]));
    root.playlists[0].tracks[0].url = url;
    expect(() => parseBackup(JSON.stringify(root), 'json')).toThrow('HTTPS');
  });

  it('rejects unsupported versions, broken CSV and duplicate playlist IDs', () => {
    expect(() => parseBackup('{"format":"mi-musica","version":2,"playlists":[]}', 'json')).toThrow(
      'versión',
    );
    expect(() => exportJson([playlist, playlist])).toThrow('repetidos');
    expect(() => parseBackup('name,title\nlist,song', 'csv')).toThrow('CSV no reconocido');
    expect(() => parseBackup('invalid', 'json')).toThrow('JSON');
  });

  it('rejects invalid dates, duration and track fields', () => {
    expect(() => exportJson([{ ...playlist, snapshotAt: 'not-a-date' }])).toThrow('Fecha');
    expect(() => exportJson([{ ...playlist, snapshotAt: '2026-02-30T00:00:00.000Z' }])).toThrow(
      'Fecha',
    );
    expect(() =>
      exportJson([{ ...playlist, tracks: [{ ...playlist.tracks[0], durationMs: -1 }] }]),
    ).toThrow('Duración');
    expect(() =>
      exportJson([{ ...playlist, tracks: [{ ...playlist.tracks[0], title: '' }] }]),
    ).toThrow('título');
  });

  it('rejects repeated or missing CSV positions and orphan tracks', () => {
    const rows = Papa.parse<string[]>(exportCsv([playlist]).replace(/^\uFEFF/, '')).data;
    const position = rows[0].indexOf('position');
    rows[3][position] = '0';
    expect(() => parseBackup(Papa.unparse(rows), 'csv')).toThrow('repite una posición');
    rows[3][position] = '2';
    expect(() => parseBackup(Papa.unparse(rows), 'csv')).toThrow('consecutivas');
    rows.splice(1, 1);
    expect(() => parseBackup(Papa.unparse(rows), 'csv')).toThrow('sin cabecera');
  });
});
