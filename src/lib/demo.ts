import type { Playlist } from '../types';

/** Fictional examples only: these are never presented as Apple account data. */
export function demoPlaylists(): Playlist[] {
  const snapshotAt = new Date().toISOString();
  return [
    {
      id: 'demo-calma',
      source: 'demo',
      name: 'Un poco de calma',
      description: 'Ejemplo ficticio · sonidos para bajar el ritmo.',
      snapshotAt,
      tracks: [
        {
          id: 'demo-c1',
          title: 'Luz en la ventana',
          artist: 'Casa del Sol',
          album: 'Mañanas',
          durationMs: 218000,
          kind: 'song',
        },
        {
          id: 'demo-c2',
          title: 'Antes del café',
          artist: 'Clara Brisa',
          album: 'Pasos lentos',
          durationMs: 194000,
          kind: 'song',
        },
        {
          id: 'demo-c3',
          title: 'La última nube',
          artist: 'Río Adentro',
          album: 'Pausa',
          durationMs: 247000,
          kind: 'song',
        },
      ],
    },
    {
      id: 'demo-ruta',
      source: 'demo',
      name: 'Kilómetros de música',
      description: 'Ejemplo ficticio · energía para el camino.',
      snapshotAt,
      tracks: [
        {
          id: 'demo-r1',
          title: 'Todo por descubrir',
          artist: 'Kilómetro Cero',
          album: 'Horizonte',
          durationMs: 231000,
          kind: 'song',
        },
        {
          id: 'demo-r2',
          title: 'Ciudad de noche',
          artist: 'Neón Azul',
          album: 'Luces',
          durationMs: 205000,
          kind: 'song',
        },
        {
          id: 'demo-r3',
          title: 'El mapa y el viento',
          artist: 'Las Rutas',
          album: 'Sin prisa',
          durationMs: 266000,
          kind: 'song',
        },
        {
          id: 'demo-r4',
          title: 'Volver a empezar',
          artist: 'Kilómetro Cero',
          album: 'Horizonte',
          durationMs: 201000,
          kind: 'song',
        },
      ],
    },
    {
      id: 'demo-domingo',
      source: 'demo',
      name: 'Domingo en casa',
      description: 'Ejemplo ficticio · jazz suave y encuentros.',
      snapshotAt,
      tracks: [
        {
          id: 'demo-d1',
          title: 'Mesa para dos',
          artist: 'Trío del Patio',
          album: 'Sobremesa',
          durationMs: 287000,
          kind: 'song',
        },
        {
          id: 'demo-d2',
          title: 'Tarde de lluvia',
          artist: 'Sofía del Río',
          album: 'Pequeños momentos',
          durationMs: 253000,
          kind: 'song',
        },
      ],
    },
  ];
}
