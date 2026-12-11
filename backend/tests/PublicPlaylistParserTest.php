<?php
namespace Tests;

use App\Services\PublicPlaylistParser;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

class PublicPlaylistParserTest extends TestCase
{
    private const ID = 'pl.u-Test123';
    private const URL = 'https://music.apple.com/co/playlist/prueba/'.self::ID;

    private function track(string $id = '100'): array
    {
        return [
            'title' => 'Canción de ejemplo 🎵', 'artistName' => 'Artista', 'duration' => 123000,
            'contentDescriptor' => ['kind' => 'song', 'identifiers' => ['storeAdamID' => $id], 'url' => 'https://music.apple.com/co/song/'.$id],
            'tertiaryLinks' => [['title' => 'Álbum', 'segue' => ['destination' => ['contentDescriptor' => ['kind' => 'album']]]]],
            'showExplicitBadge' => false,
        ];
    }

    private function document(array $tracks, ?int $reported = null, string $id = self::ID): array
    {
        $descriptor = ['kind' => 'playlist', 'identifiers' => ['storeAdamID' => $id]];
        return ['data' => [['data' => ['sections' => [
            ['itemKind' => 'containerDetailHeaderLockup', 'items' => [['title' => 'Mi lista', 'trackCount' => $reported ?? count($tracks), 'contentDescriptor' => $descriptor]]],
            ['itemKind' => 'trackLockup', 'containerContentDescriptor' => $descriptor, 'items' => $tracks],
        ]]]]];
    }

    private function html(array $data): string
    {
        return '<!doctype html><html><script id="serialized-server-data" type="application/json">'.json_encode($data, JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_THROW_ON_ERROR).'</script></html>';
    }

    private function parse(array $data, int $count): array
    {
        return (new PublicPlaylistParser())->parse($this->html($data), self::ID, $count, self::URL);
    }

    public function test_preserves_more_than_two_hundred_positions_unicode_and_duplicates(): void
    {
        $tracks = array_map(fn ($id) => $this->track((string) $id), range(304, 100));
        $tracks[204] = $tracks[0];
        $result = $this->parse($this->document($tracks), 205);
        $playlist = $result['backup']['playlists'][0];
        $this->assertSame(205, $result['retrievedCount']);
        $this->assertSame(205, $result['reportedCount']);
        $this->assertSame('manual', $playlist['source']);
        $this->assertSame(array_map(fn ($t) => $t['contentDescriptor']['identifiers']['storeAdamID'], $tracks), array_column($playlist['tracks'], 'catalogId'));
        $this->assertSame('Canción de ejemplo 🎵', $playlist['tracks'][0]['title']);
        $this->assertSame('Álbum', $playlist['tracks'][0]['album']);
        $this->assertMatchesRegularExpression('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/', $playlist['snapshotAt']);
        $this->assertArrayNotHasKey('explicit', $playlist['tracks'][0]);
    }

    public function test_rejects_truncation_and_a_mismatching_user_total(): void
    {
        foreach ([[$this->document([$this->track()], 200), 200], [$this->document([$this->track()]), 205]] as [$data, $count]) {
            try {
                $this->parse($data, $count);
                $this->fail('Se aceptó una copia incompleta.');
            } catch (InvalidArgumentException $e) {
                $this->assertStringContainsString('No se generó una copia incompleta', $e->getMessage());
            }
        }
    }

    public function test_checks_playlist_identity_and_ignores_other_containers(): void
    {
        $data = $this->document([$this->track()]);
        $other = $this->document([$this->track('999')], 1, 'pl.u-Other');
        $data['data'][0]['data']['sections'][] = $other['data'][0]['data']['sections'][1];
        $this->assertSame('100', $this->parse($data, 1)['backup']['playlists'][0]['tracks'][0]['catalogId']);
        $this->expectException(InvalidArgumentException::class);
        $this->parse($other, 1);
    }

    public function test_rejects_missing_track_identity_or_title_without_omitting_positions(): void
    {
        foreach (['title', 'contentDescriptor'] as $field) {
            $track = $this->track(); unset($track[$field]);
            try {
                $this->parse($this->document([$this->track(), $track]), 2);
                $this->fail('Se aceptó una canción incompleta.');
            } catch (InvalidArgumentException $e) {
                $this->assertStringContainsString('campo inválido', $e->getMessage());
            }
        }
    }

    public function test_whitelists_metadata_and_preserves_unknown_disabled_tracks(): void
    {
        $track = $this->track();
        unset($track['artistName'], $track['duration'], $track['tertiaryLinks']);
        $track['contentDescriptor']['kind'] = 'other';
        $track['isDisabled'] = true;
        $track['showExplicitBadge'] = true;
        $track['audio'] = 'https://example.test/private.mp3';
        $track['Location'] = 'C:/private';
        $data = $this->document([$track]);
        $data['userTokenHash'] = 'fake-secret';
        $result = $this->parse($data, 1);
        $saved = $result['backup']['playlists'][0]['tracks'][0];
        $this->assertSame('', $saved['album']);
        $this->assertSame('', $saved['artist']);
        $this->assertSame('unknown', $saved['kind']);
        $this->assertTrue($saved['explicit']);
        $this->assertArrayNotHasKey('durationMs', $saved);
        $this->assertStringNotContainsString('private', json_encode($result));
        $this->assertStringNotContainsString('fake-secret', json_encode($result));
        $this->assertCount(3, $result['warnings']);
    }

    public function test_handles_an_empty_playlist(): void
    {
        $this->assertSame([], $this->parse($this->document([]), 0)['backup']['playlists'][0]['tracks']);
    }

    public function test_rejects_invalid_schema_json_external_entities_and_duplicate_scripts(): void
    {
        $good = $this->html($this->document([$this->track()]));
        foreach (['<html>privada</html>', '<script id="serialized-server-data">{</script>', $good.$good,
            '<!DOCTYPE html SYSTEM "file:///secret">'.$good, '<!ENTITY fake "test">'.$good,
            $this->html(['data' => 'changed'])] as $html) {
            try {
                (new PublicPlaylistParser())->parse($html, self::ID, 1, self::URL);
                $this->fail('Se aceptó una página no compatible.');
            } catch (InvalidArgumentException $e) {
                $this->assertNotSame('', $e->getMessage());
            }
        }
    }

    public function test_rejects_size_limits_invalid_counts_durations_and_unsafe_urls(): void
    {
        $badCount = $this->document([$this->track()]);
        $badCount['data'][0]['data']['sections'][0]['items'][0]['trackCount'] = '1';
        $badDuration = $this->track(); $badDuration['duration'] = -1;
        $badUrl = $this->track(); $badUrl['contentDescriptor']['url'] = 'https://user:password@example.test/a';
        $cases = [[$this->html($badCount), 1], [$this->html($this->document([$badDuration])), 1],
            [$this->html($this->document([$badUrl])), 1], [str_repeat(' ', PublicPlaylistParser::MAX_BYTES + 1), 1],
            [$this->html($this->document([])), -1], [$this->html($this->document([])), 100001]];
        foreach ($cases as [$html, $count]) {
            try {
                (new PublicPlaylistParser())->parse($html, self::ID, $count, self::URL);
                $this->fail('Se aceptaron datos inválidos.');
            } catch (InvalidArgumentException $e) {
                $this->assertNotSame('', $e->getMessage());
            }
        }
    }
}
