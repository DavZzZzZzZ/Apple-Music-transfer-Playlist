<?php
namespace App\Http\Controllers;

use App\Services\AppleDeveloperToken;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Throwable;

class AppleTokenController
{
    public function __invoke(Request $request, AppleDeveloperToken $service): JsonResponse
    {
        try {
            return response()->json($service->issue($request->attributes->get('apple_origin')));
        } catch (Throwable) {
            // Never return key contents, paths, claims, credentials or exception traces.
            return response()->json(['message' => 'El servicio de Apple no está configurado correctamente. Revisa las variables del servidor.'], 503);
        }
    }
}
