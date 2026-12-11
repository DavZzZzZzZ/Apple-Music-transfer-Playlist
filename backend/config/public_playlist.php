<?php
return [
    'allowed_origins' => array_values(array_filter(array_map('trim', explode(',', env('PUBLIC_PLAYLIST_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://127.0.0.1:4173'))))),
];
