<?php
namespace Tests;

use App\Services\PublicPlaylistFetcher;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Http;
use InvalidArgumentException;

class PublicPlaylistEndpointTest extends TestCase
{
    private const URL = 'https://music.apple.com/co/playlist/prueba/pl.u-test123';
    private const ORIGIN = ['X-App-Origin' => 'https://music.example.test'];

    protected function setUp(): void
    {
        parent::setUp();
        config(['public_playlist.allowed_origins' => ['https://music.example.test']]);
        Http::preventStrayRequests();
    }

    private function html(): string
    {
        $descriptor = ['kind' => 'playlist', 'identifiers' => ['storeAdamID' => 'pl.u-test123'], 'url' => self::URL];
        $data = ['data' => [['data' => ['sections' => [
            ['itemKind' => 'containerDetailHeaderLockup', 'items' => [['title' => 'Prueba ficticia', 'trackCount' => 1, 'contentDescriptor' => $descriptor]]],
            ['itemKind' => 'trackLockup', 'containerContentDescriptor' => $descriptor, 'items' => [[
                'title' => 'Canción ficticia', 'artistName' => 'Artista ficticio', 'duration' => 1000,
                'contentDescriptor' => ['kind' => 'song', 'identifiers' => ['storeAdamID' => '123'], 'url' => 'https://music.apple.com/co/song/123'],
                'tertiaryLinks' => [],
            ]]],
        ]]]]];
        return '<html><script id="serialized-server-data" type="application/json">'.json_encode($data, JSON_THROW_ON_ERROR).'</script></html>';
    }

    public function test_public_link_works_without_apple_credentials_and_disables_redirects(): void
    {
        config(['apple.team_id' => '', 'apple.key_id' => '', 'apple.private_key_path' => '']);
        $options = [];
        Http::fake(function ($request, $requestOptions) use (&$options) {
            $options = $requestOptions;
            return Http::response($this->html(), 200, ['Content-Type' => 'text/html; charset=utf-8']);
        });
        $result = $this->postJson('/api/public-playlist', ['url' => str_replace('music.apple.com', 'embed.music.apple.com', self::URL).'?tracking=discarded#fragment', 'expectedCount' => 1], self::ORIGIN);
        $result->assertOk()->assertJsonPath('backup.playlists.0.name', 'Prueba ficticia')->assertJsonPath('retrievedCount', 1);
        $this->assertStringContainsString('no-store', $result->headers->get('Cache-Control'));
        Http::assertSent(fn ($request) => $request->url() === self::URL && !$request->hasHeader('Authorization') && !$request->hasHeader('Cookie'));
        $this->assertFalse($options['allow_redirects']);
        $this->assertTrue($options['stream']);
        $this->assertTrue($options['verify']);
    }

    public function test_invalid_urls_never_reach_network(): void
    {
        $service = new PublicPlaylistFetcher;
        foreach (['http://music.apple.com/co/playlist/x/pl.u-test', 'https://music.apple.com.evil.test/co/playlist/x/pl.u-test',
            'https://music.apple.com@127.0.0.1/co/playlist/x/pl.u-test', 'https://127.0.0.1/co/playlist/x/pl.u-test',
            'https://music.apple.com:444/co/playlist/x/pl.u-test', 'https://user@music.apple.com/co/playlist/x/pl.u-test',
            'https://music.apple.com/co/album/x/123', 'https://music.apple.com/co/playlist/%2fadmin/pl.u-test',
            '<iframe src="'.self::URL.'"></iframe>', 'https://music.apple.com/co/playlist/x\\x/pl.u-test'] as $url) {
            try {
                $service->normalize($url);
                $this->fail('Se aceptó una URL ajena al contrato.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
        Http::assertNothingSent();
    }

    public function test_missing_expected_total_and_unapproved_origins_are_rejected(): void
    {
        $this->postJson('/api/public-playlist', ['url' => self::URL], self::ORIGIN)->assertStatus(422);
        $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1])->assertForbidden();
        $response = $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1], ['Origin' => 'https://evil.test'] + self::ORIGIN);
        $response->assertForbidden();
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
        Http::assertNothingSent();
    }

    public function test_incomplete_playlist_is_not_returned_as_backup(): void
    {
        Http::fake([self::URL => Http::response($this->html(), 200, ['Content-Type' => 'text/html'])]);
        $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 205], self::ORIGIN)
            ->assertStatus(422)->assertJsonMissingPath('backup');
    }

    public function test_redirect_is_not_followed(): void
    {
        Http::fake([self::URL => Http::response('', 302, ['Location' => 'http://127.0.0.1/private'])]);
        $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1], self::ORIGIN)->assertStatus(422);
        Http::assertSentCount(1);
    }

    public function test_stream_size_is_limited_with_and_without_content_length(): void
    {
        Http::fake([self::URL => Http::sequence()
            ->push('small', 200, ['Content-Type' => 'text/html', 'Content-Length' => PublicPlaylistFetcher::MAX_BYTES + 1])
            ->push(str_repeat('x', PublicPlaylistFetcher::MAX_BYTES + 1), 200, ['Content-Type' => 'text/html'])]);
        for ($i = 0; $i < 2; $i++) {
            $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1], self::ORIGIN)->assertStatus(422)->assertJsonMissingPath('backup');
        }
    }

    public function test_rate_limit_is_not_retried_and_retry_after_is_bounded(): void
    {
        Http::fake([self::URL => Http::response('', 429, ['Retry-After' => '999999'])]);
        $response = $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1], self::ORIGIN);
        $response->assertStatus(429)->assertHeader('Retry-After', '3600');
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
        Http::assertSentCount(1);
    }

    public function test_network_errors_do_not_expose_details(): void
    {
        Http::fake(fn () => throw new ConnectionException('SECRET TRACE AND SERVER PATH'));
        $response = $this->postJson('/api/public-playlist', ['url' => self::URL, 'expectedCount' => 1], self::ORIGIN);
        $response->assertStatus(503);
        $this->assertStringNotContainsString('SECRET', $response->getContent());
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
    }
}
