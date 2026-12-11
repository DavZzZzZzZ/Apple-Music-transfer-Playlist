<?php
namespace Tests;

use Firebase\JWT\JWT;
use Firebase\JWT\Key;

class AppleTokenTest extends TestCase
{
    private ?string $keyFile = null;
    protected function setUp(): void
    {
        parent::setUp();
        config(['apple.allowed_origins' => ['https://music.example.test'], 'apple.team_id' => 'TEAM123456', 'apple.key_id' => 'KEY1234567', 'apple.ttl' => 3600]);
    }
    protected function tearDown(): void
    {
        if ($this->keyFile && is_file($this->keyFile)) unlink($this->keyFile);
        parent::tearDown();
    }
    public function test_unapproved_origin_is_rejected(): void
    {
        $this->getJson('/api/apple-token', ['Origin' => 'https://evil.example'])->assertForbidden();
        $this->getJson('/api/apple-token')->assertForbidden();
        $this->getJson('/api/apple-token', ['Origin' => 'https://music.example.test', 'X-App-Origin' => 'https://evil.example'])->assertForbidden();
    }
    public function test_missing_configuration_does_not_leak_paths(): void
    {
        config(['apple.private_key_path' => '/secret/nonexistent-key.p8']);
        $response = $this->getJson('/api/apple-token', ['Origin' => 'https://music.example.test']);
        $response->assertStatus(503)->assertJsonStructure(['message']);
        $this->assertStringNotContainsString('/secret', $response->getContent());
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
    }
    public function test_token_is_es256_with_expiration_and_exact_origin(): void
    {
        $options = ['config' => __DIR__.'/openssl-test.cnf', 'private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1'];
        $key = openssl_pkey_new($options);
        $this->assertNotFalse($key);
        openssl_pkey_export($key, $private, null, $options);
        $this->keyFile = tempnam(sys_get_temp_dir(), 'apple-test-');
        file_put_contents($this->keyFile, $private);
        config(['apple.private_key_path' => $this->keyFile]);
        $response = $this->getJson('/api/apple-token', ['X-App-Origin' => 'https://music.example.test']);
        $response->assertOk()->assertJsonStructure(['token', 'expiresAt']);
        $public = openssl_pkey_get_details($key)['key'];
        $claims = JWT::decode($response->json('token'), new Key($public, 'ES256'));
        $this->assertSame('TEAM123456', $claims->iss);
        $this->assertSame(['https://music.example.test'], $claims->origin);
        $this->assertSame(3600, $claims->exp - $claims->iat);
        $this->assertSame($claims->exp, $response->json('expiresAt'));
        $this->assertStringNotContainsString('PRIVATE KEY', $response->getContent());
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
    }
    public function test_private_key_inside_public_is_rejected(): void
    {
        $this->keyFile = public_path('test-forbidden-key.p8');
        file_put_contents($this->keyFile, 'not-a-real-key');
        config(['apple.private_key_path' => $this->keyFile]);
        $this->getJson('/api/apple-token', ['Origin' => 'https://music.example.test'])->assertStatus(503);
    }
}
