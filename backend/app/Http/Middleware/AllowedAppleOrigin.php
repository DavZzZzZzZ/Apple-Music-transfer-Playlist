<?php
namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class AllowedAppleOrigin
{
    public function handle(Request $request, Closure $next): Response
    {
        // Browsers omit Origin for same-origin GET; the frontend sends X-App-Origin.
        $origin = $request->header('Origin') ?: $request->header('X-App-Origin');
        $claimed = $request->header('X-App-Origin');
        if (!is_string($origin) || !in_array($origin, config('apple.allowed_origins', []), true)
            || ($claimed && $claimed !== $origin)) {
            return response()->json(['message' => 'Origen no permitido.'], 403)
                ->header('Cache-Control', 'no-store, private');
        }
        $request->attributes->set('apple_origin', $origin);
        $response = $next($request);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->setVary(['Origin', 'X-App-Origin'], false);
        return $response;
    }
}
