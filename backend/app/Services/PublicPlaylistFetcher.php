<?php
namespace App\Services;

use Illuminate\Support\Facades\Http;
use InvalidArgumentException;
use Symfony\Component\HttpKernel\Exception\HttpException;

class PublicPlaylistFetcher
{
    public const MAX_BYTES = 12 * 1024 * 1024;

    /** Never use a caller-controlled host, credentials, query or redirect target. */
    public function normalize(string $input): array
    {
        $parts = parse_url(trim($input));
        if (!$parts || ($parts['scheme'] ?? '') !== 'https'
            || !in_array(strtolower($parts['host'] ?? ''), ['music.apple.com', 'embed.music.apple.com'], true)
            || isset($parts['user']) || isset($parts['pass'])
            || (isset($parts['port']) && $parts['port'] !== 443)
            || preg_match('/[\x00-\x20\\\\]/', trim($input))
            || !preg_match('#^/([a-z]{2})/playlist/(?:[A-Za-z0-9._~%!-]+/)?(pl\.[A-Za-z0-9.-]+)/*$#D', $parts['path'] ?? '', $match)) {
            throw new InvalidArgumentException('Pega el enlace HTTPS de una playlist de Apple Music, no una canción ni el código iframe.');
        }
        // The slug is optional; keep the supplied path for Apple routing, but never its query.
        $path = rtrim($parts['path'], '/');
        if (preg_match('/%(?![A-Fa-f0-9]{2})/', $path)
            || preg_match('/%(?:2f|5c|00|0a|0d)/i', $path)) {
            throw new InvalidArgumentException('El enlace contiene una ruta de playlist no válida.');
        }
        return ['url' => 'https://music.apple.com'.$path, 'id' => $match[2]];
    }

    public function fetch(string $url): string
    {
        // Normalize again so this method cannot accidentally become a general-purpose proxy.
        $url = $this->normalize($url)['url'];
        $response = Http::withOptions([
            'stream' => true, 'allow_redirects' => false, 'cookies' => false,
            'verify' => true, 'read_timeout' => 20,
        ])->connectTimeout(5)->timeout(20)
            ->withHeaders(['Accept' => 'text/html', 'User-Agent' => 'MiMusicaPersonal/1.0'])
            ->get($url);
        $stream = $response->toPsrResponse()->getBody();
        try {
            if ($response->status() === 429) {
                $raw = (string) $response->header('Retry-After');
                $wait = ctype_digit($raw) ? min(3600, max(1, (int) $raw)) : 60;
                throw new HttpException(429, 'Apple limita temporalmente las consultas. Espera antes de reintentar.', null, ['Retry-After' => (string) $wait]);
            }
            if ($response->redirect()) {
                throw new HttpException(422, 'Apple redirige este enlace. Ábrelo en tu navegador y copia la dirección final de la playlist.');
            }
            if (!$response->successful()) {
                throw new HttpException(502, 'No se pudo leer la página pública. Comprueba que el enlace esté disponible sin iniciar sesión.');
            }
            if (!preg_match('~^(?:text/html|application/xhtml\+xml)(?:;|$)~i', (string) $response->header('Content-Type'))) {
                throw new HttpException(502, 'Apple no devolvió una página de playlist compatible.');
            }
            $length = (string) $response->header('Content-Length');
            if (ctype_digit($length) && (float) $length > self::MAX_BYTES) {
                throw new HttpException(422, 'La página supera el máximo de 12 MB. Usa una exportación de archivo.');
            }
            $html = '';
            while (!$stream->eof()) {
                $chunk = $stream->read(65536);
                if ($chunk === '' && !$stream->eof()) {
                    throw new HttpException(502, 'La lectura de Apple se interrumpió. Puedes reintentar.');
                }
                $html .= $chunk;
                if (strlen($html) > self::MAX_BYTES) {
                    throw new HttpException(422, 'La página supera el máximo de 12 MB. Usa una exportación de archivo.');
                }
            }
            return $html;
        } finally {
            $stream->close();
        }
    }
}
