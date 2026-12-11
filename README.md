# Mi Música

Aplicación personal en español para conservar **datos de playlists**, consultarlos sin conexión y crear equivalentes en Spotify o YouTube. Las playlists de YouTube se pueden consultar en YouTube Music cuando sus elementos están reconocidos como música. No descarga, reproduce ni guarda audio. React + TypeScript + Vite, IndexedDB y PWA; Laravel permite convertir enlaces públicos a JSON y, opcionalmente, firmar el token de desarrollador de Apple. Sin MySQL.

## Empieza por la versión local

Requisitos: Node.js 22.14 o superior compatible y npm. Para convertir enlaces o conectar MusicKit: PHP 8.4 con cURL, DOM, mbstring y OpenSSL, y Composer 2. Las dependencias exactas están en `package-lock.json` y `backend/composer.lock`.

Abre una terminal en la carpeta de este README:

```powershell
npm.cmd ci
Copy-Item .env.example .env.local
npm.cmd run dev
```

En macOS/Linux usa `npm` en lugar de `npm.cmd` y `cp` en lugar de `Copy-Item`. Abre **http://127.0.0.1:5173**. No necesitas cuentas ni backend para explorar la parte local. En Inicio, “Explorar con playlists de ejemplo” carga datos ficticios identificados como ejemplo. También puedes importar un respaldo propio compatible.

Prueba: abre una playlist, exporta JSON/CSV, importa la copia y consulta su orden y fecha. Las acciones de borrado e importación solicitan confirmación. Conectar un proveedor no transfiere ni borra automáticamente nada.

## Pegar un enlace y descargar JSON, sin Apple Developer Program

En **Copias → De enlace a JSON**, pega la URL de una playlist compartida de Apple Music y escribe el total de canciones que ves dentro de Apple Music. Pulsa **Obtener playlist**, revisa nombre, cantidad, primera y última canción y después **Descargar JSON**. También puedes pulsar **Guardar en Mis playlists**, que pide confirmación y conserva la copia en IndexedDB para usarla sin conexión o preparar Spotify. Descargar el JSON no guarda automáticamente la playlist en la biblioteca local.

Esta función necesita el servidor Laravel para consultar la página pública. El navegador no puede leer libremente páginas de otro dominio sin permiso [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). El servidor devuelve solo metadatos, sin guardar playlists, HTML, cookies ni tokens. No necesita claves de Apple, contraseñas, MySQL ni una membresía de desarrollador.

En una primera terminal, desde la carpeta del proyecto:

```powershell
cd backend
composer.bat install
# Solo la primera vez, si todavía no existe .env:
Copy-Item .env.example .env
php artisan key:generate
php artisan serve --host=127.0.0.1 --port=8000
```

En otra terminal, desde la carpeta del proyecto:

```powershell
npm.cmd ci
npm.cmd run dev
```

Abre **http://127.0.0.1:5173/#copias**. Los valores predeterminados ya permiten esta dirección. Mantén `VITE_APPLE_ENABLED=false`; las variables `APPLE_TEAM_ID`, `APPLE_KEY_ID` y `APPLE_PRIVATE_KEY_PATH` pueden quedar vacías. Si ya tienes `.env`, consérvalo. Para un servidor en otra dirección usa `VITE_PUBLIC_PLAYLIST_URL=https://tu-servidor/api/public-playlist` y configura `PUBLIC_PLAYLIST_ALLOWED_ORIGINS` en Laravel con el origen exacto del frontend; reinicia Vite al cambiar variables.

**Alcance:** lectura de páginas públicas, no acceso oficial a tu biblioteca privada ni sincronización de tu cuenta. El formato web no tiene la estabilidad de la API oficial. Apple puede recortar el listado o cambiar la página. Se comparan el total que indicas, el anunciado por Apple y las posiciones recibidas; si no coinciden, no se ofrece una copia incompleta. No se garantiza que cualquier playlist grande sea accesible por esta vía: una lista de 205 canciones puede procesarse si la página entrega las 205. No se eluden límites ni se usan tokens internos de Apple para conseguir páginas adicionales. Para privadas o páginas incompletas usa un archivo compatible o la integración oficial de MusicKit.

Se mantienen orden y repeticiones; faltas de artista/álbum se advierten y nunca se inventan. Los enlaces públicos normalmente no aportan ISRC, por lo que Spotify requiere revisión de coincidencias. Se limita la consulta a 20 segundos, 12 MiB de HTML y 6 solicitudes/minuto/IP. Las respuestas no se cachean; ante límites de Apple se muestra el error sin reintentos automáticos. La conexión es necesaria para leer el enlace, no para consultar una copia ya guardada.

## Arquitectura y flujo de datos

```mermaid
flowchart LR
    K[Clave Apple .p8 solo en servidor] --> L[Laravel: JWT ES256]
    L --> P[PWA React en tu navegador]
    E[Enlace público Apple Music] --> RL[Laravel: leer página y validar cantidad]
    RL --> P
    A[Autorización oficial Apple / MusicKit] --> P
    A --> M[Apple Music API: biblioteca y catálogo]
    M --> P
    P <--> D[IndexedDB: playlists y progreso]
    D <--> B[Archivos JSON / CSV]
    X[XML exportado desde iTunes] --> P
    P --> R[Buscar y revisar coincidencias]
    S[OAuth Spotify PKCE] --> R
    R --> C[Tu confirmación]
    C --> T[Spotify: lotes ordenados de hasta 100]
```

- **Frontend:** seis pantallas, navegación adaptable a móvil, estados de conexión, búsqueda local, revisión, progreso e instalación.
- **IndexedDB:** playlists completas con fecha de copia; tracks mantienen posición y duplicados. También guarda decisiones y checkpoints de transferencias. Es almacenamiento del navegador, no una base de datos en nuestro servidor.
- **Laravel:** `/api/public-playlist` convierte una página pública a JSON sin persistirla. `/api/apple-token` genera un JWT corto para la integración oficial opcional. Nunca recibe contraseñas ni el token de usuario de Apple.
- **Service worker:** almacena únicamente los archivos de la aplicación. No almacena APIs, autorizaciones, MusicKit, portadas, previews ni audio.
- **Spotify:** tokens y verificador PKCE en `sessionStorage` de la pestaña; no en respaldos ni IndexedDB. MusicKit administra su propia autorización. Una sesión nueva puede requerir reconectar.

Elegimos IndexedDB porque tus copias deben permanecer en el dispositivo y funcionar offline. MySQL agregaría un servidor de datos que esta versión no necesita. Laravel está aislado para que tu clave de firma nunca se incluya en JavaScript. Una variable `VITE_` siempre es pública.

## Etapa 1: guardar, consultar y respaldar

Implementada sin depender de Apple o Spotify:

- Importación JSON/CSV y XML de iTunes, biblioteca, detalle y búsqueda de canciones.
- Exportación de toda la biblioteca o JSON de una playlist.
- Fecha de copia, duración y enlace cuando existen.
- Importación validada y atómica: si falla, no queda media copia aplicada.
- Exportación con campos permitidos; propiedades extra, tokens y respuestas de API se excluyen.
- Confirmación antes de reemplazar IDs coincidentes o borrar datos.

El JSON es el respaldo completo recomendado. Esquema: `{format:"mi-musica",version:1,exportedAt,playlists:[...]}`. Cada playlist contiene `id`, `source`, `sourceId?`, `name`, `description?`, `snapshotAt` y `tracks`. Una canción contiene `id`, `title`, `artist`, `album`, y opcionalmente `durationMs`, `isrc`, `url`, `catalogId`, `explicit`, `kind`.

El CSV es UTF-8 con BOM, comillas y filas `playlist`/`track`; retiene playlists vacías, orden desde cero y campos opcionales mediante `present`. Las celdas que parecen fórmulas se protegen con apóstrofo reversible. No quites esa protección al abrirlo en una hoja de cálculo. El importador acepta el CSV de **esta aplicación**, no formatos arbitrarios de otros servicios. Para adaptar otro CSV, exporta primero uno de ejemplo y respeta sus columnas.

Por archivo: máximo 50 MB, 2.000 playlists y 100.000 canciones. El historial de transferencias no se incluye en el respaldo exportado; permanece en el navegador. No importes una copia antigua sobre datos nuevos sin revisar la confirmación.

## Importar desde Windows sin Apple Developer Program

La importación de archivos funciona sin membresía de desarrollador, sin Laravel y sin conectar una cuenta. Conserva los datos disponibles en el archivo, no el audio. No sincroniza automáticamente Apple Music.

1. Si tus playlists aparecen en **iTunes para Windows**, selecciónalas y usa **Archivo → Biblioteca → Exportar playlist**, eligiendo XML. También puedes usar **Exportar biblioteca**. [Instrucciones oficiales de iTunes](https://support.apple.com/en-euro/guide/itunes/itns2998/windows).
2. En Mi Música abre **Copias → Seleccionar archivo** y elige el `.xml`. Revisa la cantidad de playlists, canciones y avisos antes de confirmar.
3. Consulta las listas en **Mis playlists** y exporta un JSON como respaldo completo. Para llevarlas al Samsung, importa ese JSON desde el teléfono; los datos del computador no se sincronizan solos.

**La app moderna Apple Music para Windows es distinta de iTunes.** En la instalada en tu equipo no encontramos la opción de exportar XML en su menú Biblioteca. Los pasos anteriores solo sirven si tus playlists ya están disponibles en iTunes; no hace falta desinstalar Apple Music. Otra posibilidad es solicitar una copia de datos en [Privacidad de Apple](https://privacy.apple.com/), pero todavía no se admite su formato: debemos comprobar primero si el archivo recibido contiene playlists y canciones. No se garantiza que incluya toda la biblioteca ni su orden.

El importador admite XML plist de iTunes con `Tracks` y `Playlists`. Mantiene nombres, orden, repeticiones, playlists vacías y duración disponible; omite carpetas y el índice general con aviso. Si faltan canciones referenciadas, rechaza el archivo completo para evitar una copia incompleta. No conserva rutas de archivos ni datos de cuenta. Un XML suele carecer de ISRC: Spotify podrá buscar por título y artista, sujeto a revisión. Los archivos JSON y CSV de otros servicios no se aceptan automáticamente.

Puedes probarlo con [ejemplo-itunes.xml](public/ejemplo-itunes.xml), que contiene únicamente datos ficticios.

## Etapa 2: conexión automática con Apple Music — configuración que haces tú

1. Mantén tu suscripción activa mientras lees la biblioteca. Crea o usa una membresía del **Apple Developer Program**.
2. En Certificates, Identifiers & Profiles crea un **Media ID**, habilita MusicKit, crea y asocia una **Media Services private key**. Anota Team ID y Key ID. Descarga la `.p8` y guárdala fuera del proyecto y de cualquier directorio público. [Guía oficial](https://developer.apple.com/help/account/capabilities/create-a-media-identifier-and-private-key/).
3. Configura el servidor siguiendo [backend/README.md](backend/README.md). Resumen:

```powershell
cd backend
composer.bat install
Copy-Item .env.example .env
php artisan key:generate
```

Edita `backend/.env` **en tu equipo**:

```dotenv
APPLE_TEAM_ID=TU_TEAM_ID
APPLE_KEY_ID=TU_KEY_ID
APPLE_PRIVATE_KEY_PATH=C:/ruta-privada/AuthKey.p8
APPLE_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://127.0.0.1:4173
APPLE_TOKEN_TTL=3600
```

Ejecuta `php artisan serve --host=127.0.0.1 --port=8000` en esa carpeta. En otra terminal ejecuta Vite. En `.env.local` de la raíz:

```dotenv
VITE_APPLE_ENABLED=true
VITE_APPLE_TOKEN_URL=/api/apple-token
```

Vite redirige `/api` al backend durante desarrollo. Reinicia Vite al cambiar las variables. En Ajustes pulsa **Preparar Apple Music** y después **Autorizar Apple Music**. Son dos pulsaciones para abrir la ventana oficial desde un gesto real. Pulsa **Sincronizar** para guardar la biblioteca.

La API no ofrece scopes granulares de solo lectura como Spotify. MusicKit solicita acceso oficial; esta aplicación únicamente realiza GET contra Apple. La PWA usa MusicKit **web**, también en Chrome Android; no el SDK nativo Android. [Autorización web](https://developer.apple.com/documentation/applemusicapi/user-authentication-for-musickit).

La sincronización recorre todas las páginas `next` de playlists y canciones. Enriquecemos ISRC desde catálogo en lotes de 100 IDs (el máximo documentado es 300). Se guarda cada playlist solo al completar sus páginas; si falla una lectura se conserva la copia anterior. Si solo falla el catálogo, se guardan los datos de biblioteca con una advertencia. No borramos copias porque una playlist desaparezca de Apple. [Playlists](https://developer.apple.com/documentation/applemusicapi/get-all-library-playlists), [catálogo](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-id).

Una canción subida o retirada puede no tener catálogo ni ISRC. Se mantiene en la copia y requiere revisión al transferir. El JWT se firma ES256 y dura una hora por defecto, con claim de origen; Apple documenta un máximo de 15.777.000 segundos. Nunca copies la `.p8` al frontend. [Tokens Apple](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens).

## Etapa 3: Spotify — configuración que haces tú

1. El propietario debe tener **Spotify Premium** para usar una app del nivel **Personal** (antes llamado Development Mode). Una cuenta gratuita puede seguir usando las copias locales de Mi Música, pero no cumple ese requisito para conectar su propia app a la Web API. [Requisitos oficiales](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers).
2. Cuando tengas Premium, entra al [Dashboard de Spotify](https://developer.spotify.com/dashboard) con la misma cuenta de destino y crea una app. Nombre sugerido: `Mi Música personal`; descripción: `Respaldo de metadatos y transferencia personal de playlists`. El propietario ya tiene acceso y no necesita añadirse a User Management; solo se añaden otras cuentas (hasta cinco). [Crear app](https://developer.spotify.com/personal/documentation/web-api/concepts/apps), [usuarios permitidos](https://developer.spotify.com/personal/documentation/web-api/concepts/user-management).
3. Registra exactamente `http://127.0.0.1:5173/callback` como Redirect URI para desarrollo. Para producción registra `https://TU-DOMINIO/callback`. Spotify no admite `localhost`; HTTP solo se admite en loopback literal. [Redirect URIs](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri).
4. Copia únicamente el **Client ID público** a `.env.local`:

```dotenv
VITE_SPOTIFY_CLIENT_ID=TU_CLIENT_ID
VITE_SPOTIFY_REDIRECT_URI=http://127.0.0.1:5173/callback
```

No necesitas Client Secret. Reinicia Vite y pulsa **Conectar Spotify**. La app usa Authorization Code con PKCE S256 y `state`, valida la sesión y renueva el acceso. Si la autorización se revoca, vuelve a conectar. [PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow).

Para la primera transferencia:

1. Comprueba que la playlist esté en **Mis playlists**. Si solo descargaste el JSON, impórtalo en **Copias**, o usa **Guardar en Mis playlists** después de leer su enlace.
2. En **Ajustes → Conectar Spotify**, inicia sesión y concede los permisos en la página oficial.
3. Abre **Transferir a Spotify**, selecciona primero una playlist pequeña, por ejemplo 7 PALABRAS, y pulsa **Buscar coincidencias**.
4. Revisa los candidatos. Para una canción pendiente puedes **Reintentar** o **Dejar fuera**. Las importadas desde páginas públicas suelen requerir más revisión porque faltan ISRC y algunos indicadores de versión.
5. Pulsa **Crear playlist en Spotify**, revisa el resumen y confirma **Crear playlist**. Después usa **Abrir playlist en Spotify** para comprobar el resultado.

La cuenta gratuita del usuario aún no se ha autorizado ni se ha realizado una transferencia real. La prueba con APIs simuladas no sustituye la comprobación con la cuenta cuando cumpla los requisitos.

Permisos:

| Permiso                   | Motivo                                                        |
| ------------------------- | ------------------------------------------------------------- |
| `playlist-modify-private` | Crear y completar playlists ocultas del perfil                |
| `playlist-read-private`   | Leer el destino y comprobar lotes después de una interrupción |
| `playlist-modify-public`  | Solo al elegir playlists visibles en tu perfil                |

No solicitamos email, biblioteca, perfil privado ni reproducción. Al elegir públicas puede ser necesario volver a autorizar antes de buscar; vuelve a seleccionar las playlists tras el retorno.

### Transferencia y decisiones

Selecciona playlists → busca → revisa → confirma la creación. Primero buscamos por ISRC. Si no aparece, buscamos título y artista; el álbum aporta evidencia adicional. Se consultan hasta tres páginas de 10 candidatos por consulta para contener consumo de cuota. “No encontrada” significa que no hubo resultado en las páginas consultadas, no que la canción sea inexistente en todo Spotify. Puedes reintentar o excluirla.

Solo se elige automáticamente una coincidencia única respaldada por título, artista, álbum, duración cercana (hasta 2 segundos), indicador de versión explícita y, cuando existe, ISRC. Ausencia de información o múltiples resultados requiere tu elección. No se usa IA ni puntuación aproximada para decidir versiones. Las versiones live, remaster o clean no se sustituyen silenciosamente.

Los nombres originales, el orden y los duplicados intencionales se conservan. Las canciones excluidas se retiran del destino manteniendo el orden relativo restante. La lista elegida queda congelada al crear el destino.

- Creación actual: `POST /v1/me/playlists`.
- Escritura: `POST /v1/playlists/{id}/items`, hasta **100 URIs** por lote. 251 canciones se envían como 100 + 100 + 51.
- Comprobación: `GET /v1/playlists/{id}/items`, páginas de 50.
- Búsqueda: `GET /v1/search`, 10 resultados por página. ISRC es opcional; `external_ids` fue restaurado en marzo de 2026.
- Peticiones secuenciales, reintentos acotados, renovación de token y respeto de `Retry-After`. Si se agota cuota (`QUOTA_EXCEEDED`), se conserva el progreso y se pausa.
- Antes de cada escritura se guarda un checkpoint. Una respuesta incierta no se reenvía a ciegas. Al reanudar se compara el prefijo completo del destino, incluido orden y repetidos.
- Si Spotify creó la playlist pero se perdió su ID, el historial queda bloqueado para evitar otra creación. Verifica manualmente en Spotify antes de descartar ese historial. Si un lote incierto no puede confirmarse, se mantiene bloqueado: puede requerir recuperación manual. No hay garantía de “exactamente una vez” frente a cualquier fallo de red.
- Web Locks evita ejecutar el mismo historial simultáneamente en dos pestañas compatibles; se relee el checkpoint antes de iniciar.

[Crear](https://developer.spotify.com/documentation/web-api/reference/create-playlist), [añadir](https://developer.spotify.com/documentation/web-api/reference/add-items-to-playlist), [búsqueda](https://developer.spotify.com/documentation/web-api/reference/search), [marzo 2026](https://developer.spotify.com/documentation/web-api/references/changes/march-2026), [rate limits](https://developer.spotify.com/documentation/web-api/concepts/rate-limits).

**Privacidad:** usamos `public:false` por defecto. Según la documentación vigente, esto oculta la playlist del perfil y de búsquedas, pero no controla el acceso mediante enlace. La Web API no proporciona ese control estricto: abre Spotify y elige **Hacer privada**. La aplicación explica esta limitación antes de crear. [Semántica oficial](https://developer.spotify.com/documentation/web-api/concepts/playlists).

## YouTube Music: configurar y transferir desde tus copias

La pantalla **Transferir** permite elegir **YouTube Music** o **Spotify**. YouTube usa Google Identity Services y la **YouTube Data API v3 oficial**. No utiliza cookies copiadas del navegador ni APIs privadas de YouTube Music. La conexión no requiere YouTube Music Premium; necesitas una cuenta Google con un canal YouTube y un proyecto propio en Google Cloud.

### Configuración que haces en Google, una vez

1. En [Google Cloud Console](https://console.cloud.google.com/), crea o selecciona un proyecto personal y habilita **YouTube Data API v3** en la biblioteca de APIs.
2. Configura **Google Auth Platform** (pantalla de consentimiento OAuth): nombre de la app, correo de soporte y audiencia **Externa**. Para uso personal déjala en **Pruebas / Testing** y añade tu propia cuenta Google como usuario de prueba. Si tu organización restringe OAuth, usa una cuenta permitida por su administrador.
3. En acceso a datos añade `https://www.googleapis.com/auth/youtube.force-ssl`. Google presenta un permiso amplio para gestionar contenido de YouTube: no ofrece uno limitado a crear playlists. Esta app solo busca vídeos, consulta tu canal y el destino, crea playlists privadas y añade los vídeos que tú eliges. No sube audio ni borra vídeos o playlists del proveedor. [Scopes admitidos para crear playlists](https://developers.google.com/youtube/data/reference/rest/v3/playlists/insert).
4. Crea un **ID de cliente OAuth**, tipo **Aplicación web**. En **Orígenes JavaScript autorizados** registra `http://127.0.0.1:5173`; si usas preview, añade `http://127.0.0.1:4173`. En producción añade el origen HTTPS exacto de tu PWA. Este flujo usa una ventana de Google y un token en memoria: no requiere una ruta `/callback` para YouTube ni un Client Secret en Laravel. [Configuración oficial de Google Identity Services](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid), [modelo de tokens](https://developers.google.com/identity/oauth2/web/guides/use-token-model).
5. Copia únicamente el **Client ID** a `.env.local`, en la raíz del frontend:

```dotenv
VITE_YOUTUBE_CLIENT_ID=TU_CLIENT_ID.apps.googleusercontent.com
```

No copies Client Secret, contraseñas ni cookies. Conserva las otras variables del archivo. Reinicia `npm.cmd run dev` después del cambio. Para una versión publicada, recompila con `npm.cmd run build`.

### Primera prueba

1. Guarda o importa tu JSON en **Mis playlists**. Empieza con una lista pequeña para revisar las versiones con calma.
2. Abre **Transferir → YouTube Music**, pulsa **Preparar Google** y luego **Conectar YouTube**. Autoriza en la ventana oficial y comprueba el canal que muestra la app. Si Google informa que falta un canal, créalo en YouTube con esa cuenta y vuelve a conectar.
3. Selecciona una playlist local y crea el borrador. Esto todavía no crea ninguna playlist en Google.
4. Busca las coincidencias pendientes. **Todas requieren tu elección**, incluso cuando solo aparece un resultado. Compara título, canal y duración con los datos originales; el canal no equivale necesariamente al artista. Puedes ajustar la búsqueda, cargar más resultados, reintentar o excluir una canción. La búsqueda pública de YouTube no ofrece el filtro ISRC de Spotify.
5. Revisa el nombre de destino (máximo 150 caracteres), las selecciones y las exclusiones. Cuando todo esté resuelto, confirma la creación de la **playlist privada**. Se conserva el orden de las posiciones elegidas, incluidos los duplicados intencionales.
6. Abre el resultado tanto en YouTube como en YouTube Music y comprueba las versiones. YouTube Music solo muestra los elementos que reconoce como musicales; la categoría musical de la búsqueda no garantiza que todos aparezcan allí. [Limitación oficial](https://support.google.com/youtubemusic/answer/7205933?hl=es).

### Cuotas, sesiones y recuperación

El token de Google permanece solo en memoria: al recargar, caducar o revocar el permiso debes conectar de nuevo. El historial, las elecciones y el avance se guardan en IndexedDB, asociados al canal que elegiste. Si conectas otro canal, el envío se bloquea para evitar escribir en otra cuenta. Desconectar elimina la sesión local e intenta revocar su autorización con Google; también puedes revisar los permisos en tu cuenta Google.

La cuota predeterminada documentada es **100 llamadas de búsqueda al día** y **10.000 unidades diarias para los demás métodos**; cada creación de playlist y cada inserción de una canción cuestan 50 unidades. Google admite **una canción por petición de inserción**, no un lote de 100 como Spotify. Una lista grande puede requerir varios días. Cada página adicional de búsqueda consume otra llamada. Comprueba tu cuota real en Google Cloud: puede variar y compartirse con otros usos del mismo proyecto. [Cuotas oficiales](https://developers.google.com/youtube/data/determine_quota_cost).

El envío se detiene ante cuotas, errores de autorización o interrupciones. Para continuar, conecta Google si hace falta y abre el mismo historial. Antes de seguir se lee el destino completo, con paginación de 50 elementos, y se compara su orden con el avance guardado. Una respuesta perdida no provoca un reenvío automático: si no puede confirmarse una inserción, queda pendiente de verificación. Si la creación pudo completarse pero se perdió su ID, el historial queda bloqueado; verifica tu biblioteca antes de descartarlo o crear otra copia. Evita modificar el destino durante una transferencia.

Mantén la aplicación abierta: Android puede suspender tareas en segundo plano. Las elecciones de YouTube permanecen en el historial local y no se incluyen en el JSON/CSV de playlists. La migración de la base de datos conserva tus copias e historiales anteriores de Spotify. **Borrar datos locales** borra también el historial de YouTube, pero no las playlists creadas en Google.

## Instalar y usar sin conexión en tu Samsung

Para comprobar la PWA en el computador:

```powershell
npm.cmd run build
npm.cmd run preview
```

Abre `http://127.0.0.1:4173`. El service worker se genera en producción, no durante `npm run dev`. Si pruebas Spotify en preview debes registrar y configurar también ese puerto exacto. Apple en preview puede usar `VITE_APPLE_TOKEN_URL=http://127.0.0.1:8000/api/apple-token` y ese origen en la lista permitida.

Para tu teléfono necesitas una **dirección HTTPS estable**. La dirección 127.0.0.1 del computador no abre ese computador desde el Samsung. Una IP de red local por HTTP no basta para instalar esta PWA y usar OAuth como en producción.

1. Sirve el contenido de `dist/` en tu dominio HTTPS. Configura fallback a `index.html` para `/callback` y rutas que no sean archivos. No publiques `.env`, fuentes privadas ni `backend/` completo.
2. Si conviertes enlaces o utilizas la conexión automática con Apple, sirve Laravel con raíz `backend/public/`, por HTTPS, o enruta `/api/*` al backend en el mismo dominio. Configura `APP_ENV=production`, `APP_DEBUG=false` y `PUBLIC_PLAYLIST_ALLOWED_ORIGINS` con el origen de la PWA. Solo MusicKit requiere además `APPLE_ALLOWED_ORIGINS` y la clave privada. Usa PHP-FPM/Apache/Nginx, no `artisan serve` en producción. Si únicamente importas archivos, no necesitas desplegar Laravel.
3. Ajusta las variables `VITE_` para esa dirección y ejecuta nuevamente `npm run build`. En Spotify registra la URL de retorno HTTPS exacta. Nunca cambies de dominio sin exportar primero tus copias.
4. En Samsung abre el sitio con **Chrome actualizado**, sin modo incógnito. Menú ⋮ → **Instalar aplicación** o **Añadir a pantalla de inicio**. También puede aparecer el botón Instalar app dentro de la aplicación.
5. Abre la PWA con internet, guarda o importa playlists y solicita persistencia en Ajustes. Después activa modo avión y abre una playlist para comprobar tu copia. La instalación no importa datos del navegador del computador: usa JSON para trasladarlos.

Las copias viven por **origen + navegador + dispositivo**. Borrar datos del sitio, cambiar de navegador, origen o dispositivo puede perderlas. La persistencia depende de la decisión del navegador y no sustituye un respaldo externo. Cancelar Apple Music no borra los registros que ya están en IndexedDB; no garantiza que Apple mantenga o permita volver a descargar tu biblioteca. Esta aplicación guarda solo campos necesarios para la gestión personal, sin portadas ni audio. El acceso y uso de las API siguen sujetos a los términos que aceptes en cada servicio.

Mantén la app abierta durante sincronizaciones y transferencias. Android puede suspender una PWA en segundo plano: no se promete ejecución continua al cerrar o bloquear el teléfono. Al volver, consulta el historial y usa **Verificar y reanudar**. Spotify guarda checkpoints de búsqueda cada diez canciones y antes de cada lote de escritura; YouTube guarda cada resultado de búsqueda y antes y después de cada inserción. Para YouTube usa Chrome actualizado en un origen seguro: se exige Web Locks para coordinar el historial entre pestañas. Mientras una pestaña busca o envía, las demás no pueden editar o borrar ese historial ni la biblioteca local.

## Organización y pruebas

```text
src/App.tsx                 Pantallas y confirmaciones
src/styles.css              Diseño adaptable
src/types.ts                Modelo común de playlists y canciones
src/lib/storage.ts          IndexedDB y transacciones
src/lib/backup.ts            Validación y JSON/CSV
src/lib/demo.ts              Datos ficticios opcionales
src/services/apple.ts       Autorización y lectura completa
src/components/PublicPlaylistImport.tsx  Enlace, revisión, descarga y guardado
src/services/public-playlist.ts          Consulta y validación del lector público
src/services/spotify.ts     PKCE, renovación y Web API
src/services/transfer.ts    Coincidencias y checkpoints
src/services/youtube.ts     Autorización Google y YouTube Data API
src/services/youtube-transfer.ts  Revisión, envío y recuperación de YouTube
src/components/YouTubeTransfer.tsx  Pantalla de YouTube Music
src/lib/youtube-lock.ts      Coordinación de historial entre pestañas
src/test/                   Pruebas con APIs simuladas
backend/                    Lector de enlaces públicos y firmador opcional Laravel
public/                     Iconos PWA
vite.config.ts              Manifest, service worker y proxy de desarrollo
```

```powershell
npm.cmd test
npm.cmd run build
cd backend
composer.bat test
php artisan route:list
```

Las pruebas cubren respaldos con Unicode, fórmulas, comillas y playlists vacías; transacciones atómicas; paginación Apple con 205 canciones; fallos intermedios; PKCE/state y renovación; matching conservador; lotes, duplicados e interrupciones; firma y protección del token Apple. YouTube incluye 205 posiciones, revisión manual, cuotas, cambio de cuenta, respuestas perdidas y fallos al guardar progreso. La migración de IndexedDB conserva la biblioteca y el historial anterior de Spotify. Todas las pruebas automatizadas usan datos ficticios.

**Validación pendiente de tus cuentas:** inicio de sesión real MusicKit en Chrome Android, datos de tu biblioteca, permisos reales Spotify y transferencia final a tu cuenta. No se incluyen credenciales ni se afirma que estas pruebas reales se hayan ejecutado. Revisa primero con una playlist pequeña. El estado de las API puede cambiar: los límites de esta versión se verificaron en documentación oficial el 3 de diciembre de 2026.
