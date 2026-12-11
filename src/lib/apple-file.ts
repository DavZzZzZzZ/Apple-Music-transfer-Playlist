import type { Playlist, Track } from '../types';

type Plist = string | number | boolean | Plist[] | { [key: string]: Plist };
type Dictionary = { [key: string]: Plist };
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_TRACKS = 100_000;
const MAX_PLAYLISTS = 2_000;

function dictionary(value: Plist | undefined, label: string): Dictionary {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`XML de iTunes: ${label} debe ser un diccionario.`);
  return value;
}
function textField(dict: Dictionary, key: string, required = false, max = 2_000): string {
  const value = dict[key];
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()))
    throw new Error(`XML de iTunes: campo ${key} inválido o vacío.`);
  return value;
}
function elements(node: Node): Element[] {
  return Array.from(node.childNodes).filter((child) => child.nodeType === 1) as Element[];
}
function parsePlist(element: Element, depth: number, budget: { nodes: number }): Plist {
  if (depth > 32 || ++budget.nodes > 2_000_000)
    throw new Error('El XML es demasiado complejo para importarlo de forma segura.');
  const children = elements(element);
  const raw = element.textContent ?? '';
  switch (element.tagName) {
    case 'dict': {
      if (children.length % 2) throw new Error('El XML contiene un diccionario incompleto.');
      const result = Object.create(null) as Dictionary;
      for (let i = 0; i < children.length; i += 2) {
        const key = children[i];
        if (key.tagName !== 'key' || elements(key).length || !key.textContent)
          throw new Error('El XML contiene una clave de diccionario inválida.');
        if (Object.hasOwn(result, key.textContent))
          throw new Error(`El XML repite la clave «${key.textContent.slice(0, 80)}».`);
        result[key.textContent] = parsePlist(children[i + 1], depth + 1, budget);
      }
      return result;
    }
    case 'array':
      return children.map((child) => parsePlist(child, depth + 1, budget));
    case 'string':
    case 'date':
    case 'data':
      if (children.length) throw new Error('El XML contiene texto con estructura no válida.');
      return raw;
    case 'integer':
      if (children.length || !/^-?\d+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw)))
        throw new Error('El XML contiene un número entero inválido.');
      return Number(raw);
    case 'real':
      if (children.length || !raw.trim() || !Number.isFinite(Number(raw)))
        throw new Error('El XML contiene un número inválido.');
      return Number(raw);
    case 'true':
    case 'false':
      if (children.length || raw.trim()) throw new Error('El XML contiene un booleano inválido.');
      return element.tagName === 'true';
    default:
      throw new Error(`Tipo de dato XML no compatible: ${element.tagName.slice(0, 80)}.`);
  }
}

/** A deterministic fallback for files without Apple's persistent library identifier. */
function fingerprint(text: string): string {
  let hash = 14695981039346656037n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return hash.toString(16).padStart(16, '0');
}
function optionalInteger(record: Dictionary, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`XML de iTunes: ${key} debe ser un entero positivo o cero.`);
  return value;
}
function mapTrack(record: Dictionary, key: string, library: string, warnings: Set<string>): Track {
  const track: Track = {
    id: `itunes-track:${encodeURIComponent(library)}:${key}`,
    title: textField(record, 'Name', true, 1_000),
    artist: textField(record, 'Artist'),
    album: textField(record, 'Album'),
    kind:
      record['Music Video'] === true
        ? 'music-video'
        : record['Podcast'] === true || record['Movie'] === true || record['TV Show'] === true
        ? 'unknown'
        : 'song',
  };
  const duration = optionalInteger(record, 'Total Time');
  if (duration !== undefined) {
    if (duration > 604_800_000) throw new Error('Una duración del XML supera el máximo admitido.');
    track.durationMs = duration;
  }
  if (record['Explicit'] !== undefined) {
    if (typeof record['Explicit'] !== 'boolean')
      throw new Error('El indicador de contenido explícito del XML no es válido.');
    track.explicit = record['Explicit'];
  }
  const isrc = textField(record, 'ISRC', false, 20);
  if (isrc) {
    if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc.replace(/-/g, '').toUpperCase()))
      track.isrc = isrc.replace(/-/g, '').toUpperCase();
    else warnings.add('Se omitieron códigos ISRC que no tenían un formato válido.');
  }
  // Location is deliberately never read: it can contain a private path or an audio URL.
  const storeUrl = textField(record, 'Store URL', false, 2_048);
  if (storeUrl) {
    try {
      const url = new URL(storeUrl);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
      track.url = storeUrl;
    } catch {
      warnings.add('Se omitieron enlaces de tienda que no eran HTTPS válidos.');
    }
  }
  if (!track.artist) warnings.add('Hay canciones sin artista; deberán revisarse al transferir.');
  return track;
}

/** Imports an actual iTunes/Music plist export, never audio, local paths or credentials. */
export function parseAppleXml(
  text: string,
  _fileName?: string,
): { playlists: Playlist[]; warnings: string[] } {
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES)
    throw new Error('El archivo supera el límite de 50 MB.');
  if (/<!ENTITY\b|<\?xml-stylesheet\b/i.test(text))
    throw new Error('El XML contiene entidades o recursos externos no permitidos.');
  const doctypes = text.match(/<!DOCTYPE[\s\S]*?>/gi) ?? [];
  if (
    doctypes.length > 1 ||
    doctypes.some(
      (doctype) =>
        !/^<!DOCTYPE\s+plist\s+PUBLIC\s+["']-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN["']\s+["']https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd["']\s*>$/i.test(
          doctype,
        ),
    )
  )
    throw new Error(
      'El XML declara un DTD no permitido. Solo se admite el plist estándar de Apple.',
    );
  // Remove the known declaration before DOMParser: no external DTD is ever resolved.
  const inertXml = text.replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  let document: Document;
  try {
    document = new DOMParser().parseFromString(inertXml, 'application/xml');
  } catch {
    throw new Error('El archivo XML está mal formado. Exporta una nueva copia desde iTunes.');
  }
  if (
    document.getElementsByTagName('parsererror').length ||
    document.documentElement?.tagName !== 'plist' ||
    document.documentElement.namespaceURI
  )
    throw new Error('El archivo no es un XML plist válido de iTunes/Music.');
  const roots = elements(document.documentElement);
  if (roots.length !== 1 || roots[0].tagName !== 'dict')
    throw new Error('La raíz del XML de iTunes debe contener un diccionario.');
  const root = dictionary(parsePlist(roots[0], 0, { nodes: 0 }), 'biblioteca');
  const trackRecords = dictionary(root['Tracks'], 'Tracks');
  if (Object.keys(trackRecords).length > MAX_TRACKS)
    throw new Error('El archivo supera 100.000 canciones de catálogo local.');
  if (!Array.isArray(root['Playlists']) || root['Playlists'].length > MAX_PLAYLISTS)
    throw new Error('El XML debe contener una lista de hasta 2.000 playlists.');
  const warnings = new Set<string>();
  let library = textField(root, 'Library Persistent ID', false, 128);
  if (!library) {
    library = `archivo-${fingerprint(inertXml)}`;
    warnings.add(
      'El archivo no incluye ID persistente de biblioteca. Si su contenido cambia, se importará como una copia nueva.',
    );
  }
  const tracks = new Map<string, Track>();
  for (const [key, value] of Object.entries(trackRecords)) {
    if (!/^\d+$/.test(key) || !Number.isSafeInteger(Number(key)))
      throw new Error('El XML contiene un identificador de canción inválido.');
    const record = dictionary(value, `canción ${key}`);
    if (record['Track ID'] !== undefined && optionalInteger(record, 'Track ID') !== Number(key))
      throw new Error('El ID interno de una canción no coincide con su referencia.');
    const canonical = String(Number(key));
    if (tracks.has(canonical)) throw new Error('El XML repite un identificador de canción.');
    tracks.set(canonical, mapTrack(record, canonical, library, warnings));
  }
  const playlists: Playlist[] = [];
  const ids = new Set<string>();
  const snapshotAt = new Date().toISOString();
  let total = 0;
  root['Playlists'].forEach((value, index) => {
    const record = dictionary(value, 'playlist');
    const name = textField(record, 'Name', true, 1_000);
    if (record['Folder'] === true || record['Master'] === true) {
      warnings.add(
        `Se omitió «${name}»: ${
          record['Folder'] === true ? 'carpeta' : 'índice general de biblioteca'
        }, no una playlist personal.`,
      );
      return;
    }
    const rawItems = record['Playlist Items'];
    if (rawItems !== undefined && !Array.isArray(rawItems))
      throw new Error(`Los elementos de «${name}» no forman una lista válida.`);
    if (
      rawItems === undefined &&
      (record['Smart Info'] !== undefined || record['Smart Criteria'] !== undefined)
    )
      throw new Error(
        `La playlist inteligente «${name}» no incluye sus canciones. Exporta una copia con sus elementos.`,
      );
    const items = (rawItems ?? []) as Plist[];
    total += items.length;
    if (total > MAX_TRACKS) throw new Error('El respaldo supera 100.000 posiciones de canciones.');
    const playlistTracks = items.map((item, position) => {
      const id = optionalInteger(dictionary(item, 'referencia de canción'), 'Track ID');
      const track = id !== undefined ? tracks.get(String(id)) : undefined;
      if (!track)
        throw new Error(
          `«${name}», posición ${
            position + 1
          }: falta la canción referenciada. No se importó una copia incompleta.`,
        );
      return { ...track };
    });
    const persistent = textField(record, 'Playlist Persistent ID', false, 128);
    const numeric = optionalInteger(record, 'Playlist ID');
    const playlistKey =
      persistent ||
      (numeric !== undefined ? `id-${numeric}` : `nombre-${fingerprint(`${index}:${name}`)}`);
    if (!persistent && numeric === undefined)
      warnings.add(
        'Hay playlists sin ID persistente: un cambio de nombre u orden puede crear otra copia al importar.',
      );
    const id = `itunes-xml:${encodeURIComponent(library)}:${encodeURIComponent(playlistKey)}`;
    if (ids.has(id)) throw new Error('El archivo repite un identificador de playlist.');
    ids.add(id);
    playlists.push({
      id,
      source: 'manual',
      sourceId: id,
      name,
      snapshotAt,
      tracks: playlistTracks,
    });
  });
  if (!playlists.length) throw new Error('El XML no contiene playlists personales para importar.');
  if (playlists.some((playlist) => playlist.tracks.some((track) => !track.isrc)))
    warnings.add(
      'El archivo no incluye ISRC para todas las canciones. Spotify usará título y artista, con revisión cuando falten datos.',
    );
  return { playlists, warnings: [...warnings] };
}
