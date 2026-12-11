import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMParser as XmlDomParser } from '@xmldom/xmldom';
import { parseAppleXml } from '../lib/apple-file';
import { exportCsv, exportJson, parseBackup } from '../lib/backup';

class StrictDOMParser {
  parseFromString(text: string, type: 'application/xml') {
    return new XmlDomParser({
      onError: () => {
        throw new Error('XML incorrecto');
      },
    }).parseFromString(text, type);
  }
}
beforeEach(() => vi.stubGlobal('DOMParser', StrictDOMParser));
afterEach(() => vi.unstubAllGlobals());
const declaration =
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">';
const fixture = readFileSync(new URL('../../public/ejemplo-itunes.xml', import.meta.url), 'utf8');
const entry = (id: number, fields = '') =>
  `<key>${id}</key><dict><key>Track ID</key><integer>${id}</integer><key>Name</key><string>Canción ${id}</string><key>Artist</key><string>Artista</string>${fields}</dict>`;
const playlist = (name: string, ids: number[], fields = '') =>
  `<dict><key>Name</key><string>${name}</string>${fields}<key>Playlist Items</key><array>${ids
    .map((id) => `<dict><key>Track ID</key><integer>${id}</integer></dict>`)
    .join('')}</array></dict>`;
const library = (tracks: string, playlists: string, id = 'LIBRARY000000001') =>
  `<?xml version="1.0"?>${declaration}<plist version="1.0"><dict><key>Library Persistent ID</key><string>${id}</string><key>Tracks</key><dict>${tracks}</dict><key>Playlists</key><array>${playlists}</array></dict></plist>`;

describe('importación de archivos XML de iTunes', () => {
  it('conserva nombres Unicode, entidades XML, repetidos y playlists vacías', () => {
    const { playlists, warnings } = parseAppleXml(fixture, 'prueba.xml');
    expect(playlists).toHaveLength(2);
    expect(playlists[0].tracks.map((t) => t.title)).toEqual([
      'Luz & café — ejemplo ficticio',
      'Otra mañana — ejemplo ficticio',
      'Luz & café — ejemplo ficticio',
    ]);
    expect(playlists[0].tracks[0].durationMs).toBe(183000);
    expect(playlists[1].tracks).toEqual([]);
    expect(warnings.some((w) => w.includes('ISRC'))).toBe(true);
    expect(playlists[0].source).toBe('manual');
  });
  it('permite exportar el resultado como JSON y CSV completos', () => {
    const { playlists } = parseAppleXml(fixture);
    expect(parseBackup(exportJson(playlists), 'json')).toEqual(playlists);
    expect(parseBackup(exportCsv(playlists), 'csv')).toEqual(playlists);
  });
  it('importa más de 200 canciones sin cambiar el orden', () => {
    const ids = Array.from({ length: 205 }, (_, i) => i + 1);
    const { playlists } = parseAppleXml(
      library(ids.map((i) => entry(i)).join(''), playlist('Más de 200', [...ids].reverse())),
    );
    expect(playlists[0].tracks).toHaveLength(205);
    expect(playlists[0].tracks[0].title).toBe('Canción 205');
    expect(playlists[0].tracks.at(-1)?.title).toBe('Canción 1');
  });
  it('mantiene IDs al repetir la importación y separa bibliotecas distintas', () => {
    const data = playlist(
      'Lista',
      [1],
      '<key>Playlist Persistent ID</key><string>PLAYLIST00000001</string>',
    );
    const first = parseAppleXml(library(entry(1), data));
    const again = parseAppleXml(library(entry(1), data));
    const other = parseAppleXml(library(entry(1), data, 'OTHERLIBRARY0001'));
    expect(first.playlists[0].id).toBe(again.playlists[0].id);
    expect(first.playlists[0].id).not.toBe(other.playlists[0].id);
  });
  it('mantiene la identidad sin datos persistentes y advierte sobre cambios de contenido', () => {
    const text = library(entry(1), playlist('Lista', [1]), '').replace(
      '<key>Library Persistent ID</key><string></string>',
      '',
    );
    const first = parseAppleXml(text);
    const second = parseAppleXml(text);
    expect(first.playlists[0].id).toBe(second.playlists[0].id);
    expect(first.warnings.some((w) => w.includes('ID persistente de biblioteca'))).toBe(true);
  });
  it('no importa rutas privadas, archivos de audio ni propiedades desconocidas', () => {
    const xml = library(
      entry(
        1,
        '<key>Location</key><string>file://C:/Users/privado/audio.mp3</string><key>Account</key><string>persona@example.test</string>',
      ),
      playlist('Lista', [1]),
    );
    const serialized = JSON.stringify(parseAppleXml(xml));
    expect(serialized).not.toContain('privado');
    expect(serialized).not.toContain('persona@example.test');
    expect(serialized).not.toContain('audio.mp3');
  });
  it('acepta ISRC válido y enlaces HTTPS; ignora enlaces inseguros', () => {
    const { playlists } = parseAppleXml(
      library(
        entry(
          1,
          '<key>ISRC</key><string>CO-ABC-26-00001</string><key>Store URL</key><string>https://music.apple.com/co/song/123</string>',
        ),
        playlist('Lista', [1]),
      ),
    );
    expect(playlists[0].tracks[0]).toMatchObject({
      isrc: 'COABC2600001',
      url: 'https://music.apple.com/co/song/123',
    });
    const unsafe = parseAppleXml(
      library(
        entry(1, '<key>Store URL</key><string>javascript:alert(1)</string>'),
        playlist('Lista', [1]),
      ),
    );
    expect(unsafe.playlists[0].tracks[0].url).toBeUndefined();
    expect(unsafe.warnings.some((w) => w.includes('enlaces'))).toBe(true);
  });
  it('no inventa artista, duración ni indicador explícito que no estén en el archivo', () => {
    const xml = library(
      entry(1).replace('<key>Artist</key><string>Artista</string>', ''),
      playlist('Lista', [1]),
    );
    const track = parseAppleXml(xml).playlists[0].tracks[0];
    expect(track.artist).toBe('');
    expect(track.durationMs).toBeUndefined();
    expect(track.explicit).toBeUndefined();
  });
  it('rechaza una referencia perdida en vez de importar una lista truncada', () => {
    expect(() => parseAppleXml(library(entry(1), playlist('Importante', [1, 2])))).toThrow(
      'posición 2',
    );
  });
  it('rechaza canciones sin nombre y referencias inconsistentes', () => {
    expect(() =>
      parseAppleXml(library(entry(1).replace('Canción 1', ''), playlist('Lista', [1]))),
    ).toThrow('Name');
    expect(() =>
      parseAppleXml(
        library(
          entry(1).replace('<integer>1</integer>', '<integer>2</integer>'),
          playlist('Lista', [1]),
        ),
      ),
    ).toThrow('ID interno');
  });
  it('omite carpetas e índice master con aviso y conserva el snapshot de una lista inteligente', () => {
    const { playlists, warnings } = parseAppleXml(
      library(
        entry(1),
        playlist('Carpeta', [], '<key>Folder</key><true/>') +
          playlist('Biblioteca', [1], '<key>Master</key><true/>') +
          playlist('Inteligente', [1], '<key>Smart Info</key><data>YWJj</data>'),
      ),
    );
    expect(playlists.map((p) => p.name)).toEqual(['Inteligente']);
    expect(warnings.filter((w) => w.includes('Se omitió'))).toHaveLength(2);
  });
  it('no interpreta una lista inteligente sin elementos como una playlist vacía', () => {
    const xml = library(
      entry(1),
      '<dict><key>Name</key><string>Inteligente</string><key>Smart Criteria</key><data>YWJj</data></dict>',
    );
    expect(() => parseAppleXml(xml)).toThrow('no incluye sus canciones');
  });
  it('rechaza claves e identificadores de playlist duplicados', () => {
    expect(() => parseAppleXml(library(entry(1) + entry(1), playlist('Lista', [1])))).toThrow(
      'repite la clave',
    );
    const field = '<key>Playlist Persistent ID</key><string>duplicate</string>';
    expect(() =>
      parseAppleXml(library(entry(1), playlist('Uno', [1], field) + playlist('Dos', [1], field))),
    ).toThrow('identificador de playlist');
  });
  it('acepta el DOCTYPE oficial antiguo eliminándolo antes de DOMParser', () => {
    expect(
      parseAppleXml(fixture.replace('-//Apple//DTD', '-//Apple Computer//DTD')).playlists,
    ).toHaveLength(2);
  });
  it('rechaza entidades, DTD externos y hojas de estilo sin hacer peticiones', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    for (const declaration of [
      '<!DOCTYPE plist SYSTEM "https://evil.example/file">',
      '<!DOCTYPE plist [<!ENTITY xxe SYSTEM "file:///secret">]>',
      '<!DOCTYPE plist [<!ENTITY a "hello">]>',
      '<?xml-stylesheet href="https://evil.example/style"?>',
    ])
      expect(() => parseAppleXml(fixture.replace(/<!DOCTYPE[^>]*>/, declaration))).toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('rechaza XML roto, raíz ajena, entidades desconocidas y números inválidos', () => {
    for (const xml of [
      fixture.replace('</plist>', ''),
      '<html/>',
      fixture.replace('Artista de ejemplo', '&unknown;'),
      library(
        entry(1).replace('<integer>1</integer>', '<integer>Infinity</integer>'),
        playlist('Lista', [1]),
      ),
    ])
      expect(() => parseAppleXml(xml)).toThrow();
  });
  it('limita la profundidad para rechazar estructuras excesivas', () => {
    const deep = '<array>'.repeat(35) + '<string>x</string>' + '</array>'.repeat(35);
    expect(() =>
      parseAppleXml(
        library(entry(1), playlist('Lista', [1])).replace(
          '<key>Tracks</key>',
          `<key>Extra</key>${deep}<key>Tracks</key>`,
        ),
      ),
    ).toThrow('demasiado complejo');
  });
});
