// One lock also protects deleting the source library while another tab sends a playlist.
let active = false;
export async function withYouTubePlanLock<T>(
  _id: string,
  action: () => Promise<T>,
  maintenance = false,
): Promise<T> {
  const conflict = () =>
    new Error(
      'Otra pestaña está usando el historial de YouTube. Espera a que termine o pausa esa tarea.',
    );
  if (active) throw conflict();
  const locks = globalThis.navigator?.locks;
  if (!locks && typeof window !== 'undefined' && !maintenance)
    throw new Error(
      'Para trabajar con YouTube usa Chrome en HTTPS o en http://127.0.0.1. El navegador debe permitir bloqueos entre pestañas.',
    );
  active = true;
  try {
    if (locks)
      return await locks.request(
        'mi-musica.youtube-work',
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (!lock) throw conflict();
          return action();
        },
      );
    // Sending is forbidden in browsers without locks; local cleanup can still work there.
    return await action();
  } finally {
    active = false;
  }
}
