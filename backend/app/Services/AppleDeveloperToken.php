<?php
namespace App\Services;

use Firebase\JWT\JWT;
use RuntimeException;

class AppleDeveloperToken
{
    /** @return array{token: string, expiresAt: int} */
    public function issue(string $origin): array
    {
        $team = config('apple.team_id');
        $keyId = config('apple.key_id');
        $path = config('apple.private_key_path');
        $ttl = (int) config('apple.ttl', 3600);
        if (!is_string($team) || !preg_match('/^[A-Z0-9]{10}$/D', $team)
            || !is_string($keyId) || !preg_match('/^[A-Z0-9]{10}$/D', $keyId)
            || !is_string($path) || !is_file($path) || !is_readable($path)
            || $ttl < 300 || $ttl > 86400) {
            throw new RuntimeException('Apple token service is not configured.');
        }
        $realPath = realpath($path);
        $publicPath = realpath(public_path());
        if ($realPath === false || $publicPath === false || str_starts_with(strtolower($realPath), strtolower($publicPath).DIRECTORY_SEPARATOR)) {
            throw new RuntimeException('The private key must be outside public.');
        }
        if (!in_array($origin, config('apple.allowed_origins', []), true)) {
            throw new RuntimeException('Invalid token origin.');
        }
        $key = file_get_contents($realPath);
        if ($key === false || !openssl_pkey_get_private($key)) throw new RuntimeException('Invalid private key.');
        $now = time();
        return [
            'token' => JWT::encode(['iss' => $team, 'iat' => $now, 'exp' => $now + $ttl, 'origin' => [$origin]], $key, 'ES256', $keyId),
            'expiresAt' => $now + $ttl,
        ];
    }
}
