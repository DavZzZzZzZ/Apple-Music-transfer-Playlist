<?php
return [
    'name' => env('APP_NAME', 'Mi musica'), 'env' => env('APP_ENV', 'production'),
    'debug' => (bool) env('APP_DEBUG', false), 'url' => env('APP_URL', 'http://127.0.0.1:8000'),
    'timezone' => 'UTC', 'locale' => 'es', 'fallback_locale' => 'en', 'faker_locale' => 'es_ES',
    'key' => env('APP_KEY'), 'cipher' => 'AES-256-CBC',
    'maintenance' => ['driver' => 'file'],
];
