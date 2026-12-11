# Verificación de esta entrega

Fecha: 3 de diciembre de 2026.

- `npm run build`: compilación TypeScript y Vite correcta; manifest, iconos y service worker generados. Precache de 11 archivos, aproximadamente 356 KiB.
- `npm test`: 43 pruebas aprobadas en 5 archivos. Incluye respaldos JSON/CSV, Unicode, fórmulas protegidas, playlists vacías, importación atómica, PKCE/state, renovación, cuota agotada, paginación Apple de 205 canciones, lotes Spotify de más de 200 canciones, versiones dudosas, duplicados intencionales, checkpoints y respuestas inciertas.
- `php vendor/bin/phpunit --no-progress`: 4 pruebas y 18 assertions aprobadas. Firma ES256, origen permitido, expiración y protección de rutas/claves. Se utilizó configuración OpenSSL temporal de pruebas; ninguna clave real de Apple.
- `php artisan route:list`: solo las rutas `api/apple-token` y `up`.
- Navegador: carga de ejemplos ficticios, detalle, búsqueda de canciones, diálogo de borrado cancelado y exportación JSON descargada y leída correctamente.
- Diseño revisado en vista de escritorio y ancho móvil de 390 px; navegación inferior y detalle legibles.
- Persistencia: los ejemplos permanecieron después de recargar.
- Apertura sin servidor: se detuvo la vista previa, se confirmó el fallo de conexión HTTP directa, se recargó la PWA y se abrió una playlist con sus tres canciones desde la copia local.

## Ampliación del 7 de diciembre de 2026: importación XML

- Se integró el importador XML de iTunes en Copias, con avisos y confirmación antes de guardar. Se incluyó un archivo ficticio para probarlo.
- `npm test`: 60 pruebas aprobadas en 6 archivos. Las 17 nuevas comprueban XML, orden de más de 200 canciones, duplicados, playlists vacías, exportación posterior a JSON/CSV, referencias ausentes y rechazo de entidades externas.
- `npm run build`: compilación correcta de TypeScript, Vite y service worker; precache de 12 archivos (363,22 KiB), incluido el XML ficticio.
- Las pruebas XML usan `@xmldom/xmldom`; no verifican el DOMParser real del navegador. La prueba visual de esta ampliación sigue pendiente. La revisión automática bloqueó la apertura del navegador al alcanzar un límite de uso.
- No se importaron datos reales del usuario. La app moderna Apple Music instalada no mostró exportación XML en el menú Biblioteca inspeccionado; la guía de iTunes solo aplica cuando las playlists están disponibles allí.
- El backend no cambió; su resultado anterior sigue documentado arriba y no se repitió en esta etapa.

## Ampliación del 9 de diciembre de 2026: enlace a JSON

- Añadida la sección **Copias → De enlace a JSON**, con total esperado, avisos, descarga y guardado local con confirmación. El formulario exige el número visto en Apple Music para comprobar integridad.
- `npm test`: 66 pruebas aprobadas en 7 archivos. Las nuevas comprueban enlaces válidos/ajenos, identidad, cantidad, repeticiones, ausencia de credenciales, servidor ausente y límites de peticiones.
- `php vendor/bin/phpunit --no-progress`: 20 pruebas y 93 assertions aprobadas. Incluye lectura de 205 canciones sintéticas, repeticiones, origen, URL restringida, redirecciones bloqueadas, límite de cuerpo, errores de red, `Retry-After` y rechazo de copias incompletas. Las fixtures son ficticias.
- `npm run build`: TypeScript y producción correctos; PWA con 12 entradas precache, aproximadamente 372 KiB. `/api/*` permanece fuera de la caché.
- Prueba real del controlador Laravel y su HTTP cliente: **7 PALABRAS**, respuesta de 30 canciones; **Favoritos**, respuesta actual de 300 canciones. Los JSON resultantes fueron aceptados por `parseBackup` y conservaron sus datos al exportar/importar CSV. Se ejecutó sin claves de Apple ni autorización de cuenta.
- Al consultar Favoritos con el total anterior de 100, el servidor recibió 300 y devolvió 422 sin respaldo. Después se comprobó la conversión de esas 300 posiciones. Esto verifica el comportamiento del lector, no confirma por sí solo el total actual en la biblioteca del usuario. Los archivos anteriores de 100 canciones no se sobrescribieron.
- Esta ampliación no tiene prueba visual interactiva del formulario en navegador ni en el Samsung. Las comprobaciones anteriores de navegación/offline corresponden a la versión previa. Instalar, leer enlaces desde Android y guardar desde el nuevo formulario siguen pendientes de prueba manual.

## Preparación de Spotify del 10 de diciembre de 2026

- El usuario confirmó que la conversión de enlace a JSON funciona en su equipo Windows.
- Revisado el flujo existente de Spotify: Client ID pendiente, PKCE sin Client Secret, retorno `http://127.0.0.1:5173/callback`, selección de playlists guardadas, revisión y confirmación antes de crear.
- Actualizadas las instrucciones con la documentación vigente de Spotify: nivel Personal, Premium requerido para el propietario y acceso automático del propietario sin añadirlo a User Management.
- El usuario tiene Spotify gratuito y planea activar Premium. No se inició OAuth ni se crearon playlists en su cuenta. No se modificó el código ni se repitieron pruebas: los cambios de esta etapa son de documentación.

## Integración de YouTube Music del 11 de diciembre de 2026

- Implementados autorización con Google Identity Services, búsqueda mediante YouTube Data API, revisión manual de todas las coincidencias, creación privada y envío de una posición por petición. No se usan APIs privadas, cookies copiadas ni archivos de audio.
- `npm test`: **94 pruebas aprobadas en 10 archivos**. Incluyen 11 del servicio YouTube, 13 del motor de transferencia, 3 de bloqueo entre pestañas y migración de IndexedDB de versión 1 a 2. Se conservan las pruebas de Apple, Spotify y respaldos.
- La prueba de 205 posiciones conserva el orden y duplicados. Se comprueban pausa por cuota, canal distinto, respuestas perdidas, destino modificado y fallo de escritura local. La recuperación no recrea playlists ni repite inserciones inciertas a ciegas.
- `npm run build`: TypeScript y Vite correctos; service worker generado con 12 entradas precache (406 KiB). APIs y SDK de Google no se cachean.
- No se modificó Laravel en esta etapa ni se repitieron sus pruebas. Sus 20 pruebas aprobadas corresponden a la entrega anterior.
- Pendiente: configurar un Client ID real, autorizar Google y realizar una transferencia con la cuenta del usuario. No se han creado playlists en Google. No se realizó una prueba visual interactiva de la pantalla nueva ni una prueba física en Android.

## Pendiente con tus cuentas y teléfono

- Autorización real de Apple Music/MusicKit en Chrome Android.
- Lectura de tu biblioteca real y comprobación de tu clave de desarrollador.
- Autorización real de Spotify, disponibilidad del catálogo en tu país y transferencia a tu cuenta.
- Autorización real de Google, revisión de versiones y comprobación de qué elementos aparecen en YouTube Music.
- Instalación real en el Samsung desde un dominio HTTPS estable.
- Prueba en modo avión en el dispositivo final. La prueba local sin servidor confirma el funcionamiento del shell cacheado y de IndexedDB, pero no sustituye la prueba física en Android.

Los servicios se probaron con APIs simuladas. La entrega no contiene credenciales reales ni ha creado playlists en tus cuentas. La vista previa usa datos ficticios identificados como tales. Las limitaciones de privacidad y cuotas están explicadas en el README.
