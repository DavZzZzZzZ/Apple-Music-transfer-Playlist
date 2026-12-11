<?php
namespace App\Http\Controllers;

use App\Services\PublicPlaylistFetcher;
use App\Services\PublicPlaylistParser;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;
use InvalidArgumentException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

class PublicPlaylistController
{
    public function __invoke(Request $request, PublicPlaylistFetcher $fetcher, PublicPlaylistParser $parser): JsonResponse
    {
        $validator = Validator::make($request->only(['url', 'expectedCount']), [
            'url' => ['required', 'string', 'max:2048'],
            'expectedCount' => ['required', 'integer', 'min:0', 'max:100000'],
        ]);
        if ($validator->fails()) {
            return response()->json(['message' => 'Indica un enlace de playlist y el total de canciones que ves en Apple Music (entre 0 y 100.000).'], 422);
        }
        try {
            $input = $validator->validated();
            $target = $fetcher->normalize($input['url']);
            $html = $fetcher->fetch($target['url']);
            return response()->json($parser->parse($html, $target['id'], (int) $input['expectedCount'], $target['url']));
        } catch (InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        } catch (HttpExceptionInterface $e) {
            return response()->json(['message' => $e->getMessage()], $e->getStatusCode(), $e->getHeaders());
        } catch (Throwable) {
            return response()->json(['message' => 'No se pudo consultar Apple Music. Comprueba la conexión del servidor y vuelve a intentar.'], 503);
        }
    }
}
