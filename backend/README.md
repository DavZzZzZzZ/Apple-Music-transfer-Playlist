# Servidor de Mi Música

Este Laravel 12 mínimo convierte páginas públicas de playlists a JSON y, opcionalmente, firma tokens de desarrollador de Apple Music con ES256. No necesita MySQL y no guarda playlists. Las copias permanecen en IndexedDB o en los archivos que descargues.

## Convertir enlaces sin membresía ni claves de Apple

Requiere PHP 8.4 con cURL, DOM, mbstring y OpenSSL y Composer 2. Ejecuta `composer.bat install`, copia `.env.example` a `.env` solo si todavía no existe, ejecuta `php artisan key:generate` y arranca `php artisan serve --host=127.0.0.1 --port=8000`. No rellenes las claves de Apple si solo vas a convertir enlaces.

`POST /api/public-playlist` recibe JSON `{ "url": "https://music.apple.com/co/playlist/nombre/pl.u-ID", "expectedCount": 100 }`. El total es obligatorio y debe ser el mostrado en la app Apple Music. Responde `{backup, reportedCount, retrievedCount, sourceUrl, warnings}`; `backup` es directamente importable por Mi Música. Una cantidad distinta produce 422 sin archivo. Solo admite enlaces HTTPS de playlist en `music.apple.com` o `embed.music.apple.com`, normalizados al primero; elimina query/fragment y no sigue redirecciones. La consulta usa la página pública sin sesión, sin tokens internos ni API privada.

El cliente envía `X-App-Origin` y, entre dominios, `Origin`. Deben coincidir y estar en `PUBLIC_PLAYLIST_ALLOWED_ORIGINS` (por defecto `http://127.0.0.1:5173,http://127.0.0.1:4173`). Configura en producción únicamente el origen HTTPS de tu PWA y `APP_DEBUG=false`. CORS no es autenticación: si solo tú usarás el servidor, puedes restringir el acceso desde tu servidor o red privada. No pongas una contraseña estática en variables `VITE_`.

El endpoint limita a 6 solicitudes/minuto/IP, conexión a 5 segundos, consulta a 20 segundos y cuerpo HTML a 12 MiB. Solo exporta metadatos permitidos; no guarda HTML, resultados, audio ni credenciales. Las respuestas llevan `Cache-Control: no-store`. El limitador usa caché de archivos para contadores, no para playlists. Ante redirección, página privada, cambios de formato, recorte o límites se devuelve un error legible; no se promete paginación de la página pública. Mantiene el orden y los duplicados y comprueba tres cantidades: esperada, anunciada y recibida.

En el frontend, el valor predeterminado es `VITE_PUBLIC_PLAYLIST_URL=/api/public-playlist`. Vite redirige `/api` a este servidor en desarrollo y preview. En producción publica `backend/public/` y encamina `/api/*` a Laravel bajo HTTPS, o configura la URL HTTPS completa del endpoint en el frontend. Para la PWA en tu Samsung el servidor debe estar disponible desde el teléfono; `127.0.0.1` solo sirve en el propio dispositivo.

## Integración oficial opcional: requisitos y configuración del token

PHP 8.4 con OpenSSL, Composer 2 y una membresía activa del Apple Developer Program. El lock de dependencias se resolvió con PHP 8.4. Debes crear un **Media ID** habilitado para MusicKit y una **Media Services private key**, asociarlos y anotar Team ID y Key ID. [Pasos oficiales de Apple](https://developer.apple.com/help/account/capabilities/create-a-media-identifier-and-private-key/).

Desde esta carpeta, en PowerShell:

```powershell
composer.bat install
Copy-Item .env.example .env
php artisan key:generate
```

Edita `.env` localmente. No lo subas a Git ni compartas su contenido:

```dotenv
APPLE_TEAM_ID=TU_TEAM_ID
APPLE_KEY_ID=TU_KEY_ID
APPLE_PRIVATE_KEY_PATH=C:/ruta-privada/AuthKey.p8
APPLE_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://127.0.0.1:4173
APPLE_TOKEN_TTL=3600
```

Los IDs reales tienen 10 caracteres. La ruta debe apuntar a la clave `.p8` que descargaste de Apple, **fuera de `public/` y del repositorio**. El servidor rechaza claves situadas dentro de su `public/`. El proceso PHP debe tener permiso de lectura de la clave, y escritura en `storage/` y `bootstrap/cache/`.

```powershell
php artisan serve --host=127.0.0.1 --port=8000
```

En el `.env.local` del frontend:

```dotenv
VITE_APPLE_ENABLED=true
VITE_APPLE_TOKEN_URL=http://127.0.0.1:8000/api/apple-token
```

Reinicia Vite. En la app pulsa **Preparar Apple Music** y, una vez listo, **Autorizar Apple Music**. Son pasos separados para que Chrome pueda abrir la autorización desde una pulsación real. MusicKit se carga directamente del CDN oficial de Apple; no se empaqueta ni se guarda offline. La autorización real requiere acceso a tu cuenta y no forma parte de los tests simulados.

## Contrato y protección

`GET /api/apple-token` responde `{ "token": "JWT", "expiresAt": 1234567890 }`; `expiresAt` son segundos Unix UTC. El token dura una hora por defecto. La aplicación limita su duración a entre 300 y 86.400 segundos, menor que el máximo de seis meses permitido por Apple.

El frontend envía `X-App-Origin`. Para solicitudes entre dominios, el navegador también envía `Origin`; ambos deben coincidir con un origen exacto de `APPLE_ALLOWED_ORIGINS`. CORS solo admite esa lista. El JWT incluye un claim `origin` con el origen solicitado. El endpoint limita a 20 solicitudes por minuto e IP usando caché de archivos y devuelve `Cache-Control: no-store`. Los errores no exponen clave ni ruta privada.

Un developer token es público para el navegador y **no equivale a acceso a tu biblioteca**: Apple exige además autorización de usuario. CORS y la cabecera de origen no son autenticación para clientes externos; el claim `origin` restringe el uso web del JWT. Si deseas ocultar completamente este servidor personal, añade autenticación en tu proxy o acceso privado. Nunca uses una contraseña estática en una variable `VITE_`.

Los archivos de caché contienen datos del limitador, no playlists. No se conserva el JWT en caché del servidor. MusicKit administra su sesión de autorización; la app no añade una copia del token de usuario a IndexedDB ni a exportaciones.

## Despliegue HTTPS para Samsung

Publica solamente `backend/public/` como raíz del servidor PHP (Nginx/Apache), nunca la carpeta backend completa. Configura `APP_ENV=production`, `APP_DEBUG=false`, `APP_URL=https://api.tudominio` y `APPLE_ALLOWED_ORIGINS=https://musica.tudominio`. Actualiza `VITE_APPLE_TOKEN_URL=https://api.tudominio/api/apple-token`, recompila el frontend y sirve también la PWA por HTTPS. Evita cambiar de dominio luego: IndexedDB pertenece al origen del navegador.

También puedes servir ambos por el mismo dominio, encaminando `/api/*` a Laravel y el resto al `dist/` de Vite. En ese caso usa `VITE_APPLE_TOKEN_URL=/api/apple-token` y conserva el dominio exacto en la lista de orígenes. No almacenes la clave `.p8` junto al frontend.

Después de cambiar variables en producción:

```powershell
php artisan config:clear
php artisan config:cache
```

Si la API rechaza la autorización, comprueba primero IDs, clave habilitada, reloj del servidor, origen exacto y suscripción. No registres cabeceras de autorización ni respuestas con tokens. Revoca y reemplaza la clave en Apple si se expone.

## Verificación

```powershell
composer.bat test
php artisan route:list
```

Los tests generan claves temporales para comprobar firma ES256, expiración, claim de origen, rechazo de orígenes desconocidos, clave dentro de `public/` y mensajes sin rutas privadas. No usan claves reales ni llaman a Apple.

La API de Apple documenta paginación por `next`, consultas de catálogo de hasta 300 IDs y respuestas `429` cuando se excede la tasa. El frontend sigue todas las páginas, consulta catálogo en lotes de 100 y aplica reintentos para lecturas. Si falla una página no reemplaza la copia anterior; si falla solo el enriquecimiento de catálogo conserva los campos originales y muestra una advertencia. [Tokens y límites](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens), [catálogo por IDs](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-id).
