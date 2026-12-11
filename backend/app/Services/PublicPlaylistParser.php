<?php
namespace App\Services;

use DateTimeImmutable;
use DateTimeZone;
use DOMDocument;
use DOMXPath;
use InvalidArgumentException;
use JsonException;

class PublicPlaylistParser
{
    public const MAX_BYTES = 12 * 1024 * 1024;

    public function parse(string $html, string $playlistId, int $expectedCount, string $sourceUrl): array
    {
        if ($expectedCount < 0 || $expectedCount > 100000 || strlen($html) > self::MAX_BYTES) {
            throw new InvalidArgumentException('La página supera los límites de importación o la cantidad indicada no es válida.');
        }
        if ($html === '' || preg_match('/<!ENTITY\b|<!DOCTYPE[^>]*(?:SYSTEM|PUBLIC|\[)/i', $html)) {
            throw new InvalidArgumentException('Apple no entregó una página pública compatible.');
        }
        $dom = new DOMDocument();
        $dom->resolveExternals = false;
        $dom->substituteEntities = false;
        $previous = libxml_use_internal_errors(true);
        try {
            $loaded = $dom->loadHTML('<?xml encoding="UTF-8">'.$html, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        $scripts = (new DOMXPath($dom))->query('//script[@id="serialized-server-data"]');
        if (!$loaded || !$scripts || $scripts->length !== 1) {
            throw new InvalidArgumentException('La página no contiene un listado compatible. Puede ser privada o Apple cambió su formato.');
        }
        try {
            $data = json_decode($scripts->item(0)->textContent, true, 64, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new InvalidArgumentException('El listado de Apple no tiene un formato válido.');
        }
        if (!is_array($data) || !is_array($data['data'] ?? null) || !array_is_list($data['data'])) {
            throw new InvalidArgumentException('Apple cambió el formato de la página. No se generó una copia.');
        }
        $headers = [];
        $items = [];
        foreach ($data['data'] as $page) {
            $sections = $page['data']['sections'] ?? null;
            if (!is_array($sections) || !array_is_list($sections)) {
                continue;
            }
            foreach ($sections as $section) {
                if (!is_array($section)) {
                    continue;
                }
                if (($section['itemKind'] ?? null) === 'containerDetailHeaderLockup') {
                    foreach (is_array($section['items'] ?? null) ? $section['items'] : [] as $header) {
                        if (is_array($header) && $this->identifier($header['contentDescriptor'] ?? null) === $playlistId) {
                            $headers[] = $header;
                        }
                    }
                }
                if (($section['itemKind'] ?? null) === 'trackLockup'
                    && $this->identifier($section['containerContentDescriptor'] ?? null) === $playlistId) {
                    if (!is_array($section['items'] ?? null) || !array_is_list($section['items'])) {
                        throw new InvalidArgumentException('El listado de canciones está incompleto o cambió de formato.');
                    }
                    foreach ($section['items'] as $item) {
                        $items[] = $item;
                    }
                    if (count($items) > 100000) {
                        throw new InvalidArgumentException('El listado supera 100.000 canciones.');
                    }
                }
            }
        }
        if (count($headers) !== 1 || !is_int($headers[0]['trackCount'] ?? null) || $headers[0]['trackCount'] < 0) {
            throw new InvalidArgumentException('No se pudo verificar la identidad y cantidad de canciones de la playlist.');
        }
        $header = $headers[0];
        $reported = $header['trackCount'];
        $received = count($items);
        if ($reported !== $received || $received !== $expectedCount) {
            throw new InvalidArgumentException("Apple anunció {$reported} canciones y entregó {$received}; indicaste {$expectedCount}. No se generó una copia incompleta. Comprueba la cantidad dentro de Apple Music.");
        }
        $warnings = [];
        $tracks = [];
        foreach ($items as $position => $item) {
            if (!is_array($item)) {
                throw new InvalidArgumentException('La página contiene una canción sin datos válidos.');
            }
            $descriptor = $item['contentDescriptor'] ?? null;
            $catalogId = $this->text($this->identifier($descriptor), 'ID de canción', 960);
            $artist = $this->text($item['artistName'] ?? '', 'artista', 2000, true);
            $albums = [];
            if (isset($item['tertiaryLinks']) && !is_array($item['tertiaryLinks'])) {
                throw new InvalidArgumentException('Los datos del álbum cambiaron de formato.');
            }
            foreach ($item['tertiaryLinks'] ?? [] as $link) {
                if (is_array($link) && ($link['segue']['destination']['contentDescriptor']['kind'] ?? null) === 'album') {
                    $albums[] = $this->text($link['title'] ?? null, 'álbum', 2000, true);
                }
            }
            if (count($albums) > 1) {
                throw new InvalidArgumentException('Una canción tiene varios álbumes posibles. No se eligió uno automáticamente.');
            }
            $kind = is_array($descriptor) ? ($descriptor['kind'] ?? null) : null;
            $track = [
                'id' => 'apple-catalog:'.$catalogId,
                'catalogId' => $catalogId,
                'title' => $this->text($item['title'] ?? null, 'título', 1000),
                'artist' => $artist,
                'album' => $albums[0] ?? '',
                'kind' => match ($kind) { 'song' => 'song', 'music-video', 'musicVideo' => 'music-video', default => 'unknown' },
            ];
            if ($artist === '' || $track['album'] === '') {
                $warnings['metadata'] = 'Hay canciones sin artista o álbum. Se conservaron sin inventar esos datos.';
            }
            if (($item['duration'] ?? null) !== null) {
                if (!is_int($item['duration']) || $item['duration'] < 0 || $item['duration'] > 604800000) {
                    throw new InvalidArgumentException('Una canción tiene una duración inválida.');
                }
                $track['durationMs'] = $item['duration'];
            }
            if (is_array($descriptor) && isset($descriptor['url']) && $descriptor['url'] !== '') {
                $url = $this->text($descriptor['url'], 'enlace', 2048);
                $parts = parse_url($url);
                if (!$parts || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host']) || isset($parts['user']) || isset($parts['pass']) || !filter_var($url, FILTER_VALIDATE_URL)) {
                    throw new InvalidArgumentException('Una canción contiene un enlace no válido.');
                }
                $track['url'] = $url;
            }
            if (($item['showExplicitBadge'] ?? null) === true) {
                $track['explicit'] = true;
            }
            if (($item['isDisabled'] ?? false) === true || $track['kind'] === 'unknown') {
                $warnings['availability'] = 'Hay elementos no disponibles o de tipo desconocido. Se conservaron para su revisión.';
            }
            // Append every position, including repeated IDs and disabled tracks.
            $tracks[] = $track;
        }
        if ($tracks !== []) {
            $warnings['isrc'] = 'La página pública no aporta ISRC. Spotify buscará por título y artista y pedirá revisar las coincidencias dudosas.';
        }
        $time = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s.v\Z');
        $playlist = [
            'id' => 'apple-public:'.$this->text($playlistId, 'ID de playlist', 960),
            'source' => 'manual',
            'sourceId' => $playlistId,
            'name' => $this->text($header['title'] ?? null, 'nombre de playlist', 1000),
            'snapshotAt' => $time,
            'tracks' => $tracks,
        ];
        return [
            'backup' => ['format' => 'mi-musica', 'version' => 1, 'exportedAt' => $time, 'playlists' => [$playlist]],
            'reportedCount' => $reported,
            'retrievedCount' => $received,
            'sourceUrl' => $sourceUrl,
            'warnings' => array_values($warnings),
        ];
    }

    private function identifier(mixed $descriptor): mixed
    {
        return is_array($descriptor) && is_array($descriptor['identifiers'] ?? null)
            ? ($descriptor['identifiers']['storeAdamID'] ?? null) : null;
    }

    private function text(mixed $value, string $field, int $max, bool $allowEmpty = false): string
    {
        // Match JavaScript's UTF-16 length limits used by the importer's validator.
        if (!is_string($value) || strlen(mb_convert_encoding($value, 'UTF-16LE', 'UTF-8')) / 2 > $max || (!$allowEmpty && trim($value) === '')) {
            throw new InvalidArgumentException("La página contiene un campo inválido: {$field}.");
        }
        return $value;
    }
}
