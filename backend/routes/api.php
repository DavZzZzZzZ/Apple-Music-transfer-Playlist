<?php
use App\Http\Controllers\AppleTokenController;
use App\Http\Controllers\PublicPlaylistController;
use Illuminate\Support\Facades\Route;

Route::get('/apple-token', AppleTokenController::class)
    ->middleware(['apple.origin', 'throttle:20,1']);

Route::post('/public-playlist', PublicPlaylistController::class)
    ->middleware(['public-playlist.origin', 'throttle:6,1']);
