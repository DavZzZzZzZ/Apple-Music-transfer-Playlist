<?php
namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

class AllowedPublicPlaylistOrigin
{
    public function handle(Request $request, Closure $next): Response
    {
        $origin = $request->header('Origin') ?: $request->header('X-App-Origin');
        $claimed = $request->header('X-App-Origin');
        if (!is_string($origin) || !in_array($origin, config('public_playlist.allowed_origins', []), true)
            || ($claimed && $claimed !== $origin)) {
            $response = response()->json(['message' => 'Origen no permitido para convertir playlists.'], 403);
        } else {
            try {
                $response = $next($request);
            } catch (HttpExceptionInterface $e) {
                $status = $e->getStatusCode();
                $headers = $status === 429 ? array_intersect_key($e->getHeaders(), ['Retry-After' => true]) : [];
                $response = response()->json(['message' => $status === 429
                    ? 'Has realizado demasiadas consultas. Espera un minuto antes de reintentar.'
                    : 'No se pudo completar la consulta.'], $status, $headers);
            } catch (Throwable) {
                $response = response()->json(['message' => 'No se pudo completar la consulta.'], 503);
            }
        }
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->setVary(['Origin', 'X-App-Origin'], false);
        return $response;
    }
}
