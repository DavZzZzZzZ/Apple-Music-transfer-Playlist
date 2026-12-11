<?php
return [
    'paths' => ['api/apple-token', 'api/public-playlist'], 'allowed_methods' => ['GET', 'POST', 'OPTIONS'],
    'allowed_origins' => array_values(array_unique(array_filter(array_map('trim', explode(',', env('APPLE_ALLOWED_ORIGINS', '').','.env('PUBLIC_PLAYLIST_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://127.0.0.1:4173')))))),
    'allowed_origins_patterns' => [], 'allowed_headers' => ['Accept', 'Content-Type', 'X-App-Origin'],
    'exposed_headers' => ['Retry-After'], 'max_age' => 600, 'supports_credentials' => false,
];
