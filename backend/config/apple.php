<?php
return [
    'team_id' => env('APPLE_TEAM_ID', ''),
    'key_id' => env('APPLE_KEY_ID', ''),
    'private_key_path' => env('APPLE_PRIVATE_KEY_PATH', ''),
    'ttl' => (int) env('APPLE_TOKEN_TTL', 3600),
    'allowed_origins' => array_values(array_filter(array_map('trim', explode(',', env('APPLE_ALLOWED_ORIGINS', ''))))),
];
