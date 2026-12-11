import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Pause, Search, Trash2, Youtube } from 'lucide-react';
import type { Playlist, Progress } from '../types';
import { listYouTubeTransfers, saveYouTubeTransfer, deleteYouTubeTransfer } from '../lib/storage';
import { withYouTubePlanLock } from '../lib/youtube-lock';
import {
  youtubeConfigured,
  youtubeConnected,
  youtubeAccount,
  prepareYouTube,
  connectYouTube,
  disconnectYouTube,
  type YouTubeAccount,
} from '../services/youtube';
import {
  newYouTubePlan,
  searchYouTubePlan,
  searchYouTubeRow,
  sendYouTubePlan,
  type YouTubePlan,
  type YouTubeRow,
} from '../services/youtube-transfer';
import '../youtube.css';

type Confirmation = { title: string; text: string; label: string; action: () => Promise<void> };
type Props = {
  playlists: Playlist[];
  initialPlaylistId?: string;
  online: boolean;
  busy: boolean;
  run: (label: string, action: () => Promise<void>) => Promise<void>;
  onProgress: (progress: Progress) => void;
  onConfirm: (confirmation: Confirmation) => void;
};
const PAGE_SIZE = 20;
const duration = (ms?: number) =>
  ms === undefined
    ? 'Duración no disponible'
    : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const labels: Record<YouTubeRow['status'], string> = {
  pending: 'Búsqueda pendiente',
  review: 'Revisar versión',
  missing: 'Sin coincidencias',
  selected: 'Versión elegida',
  excluded: 'Excluida',
  error: 'Búsqueda interrumpida',
};
const stateLabels: Record<YouTubePlan['state'], string> = {
  review: 'En revisión',
  creating: 'Creación por verificar',
  sending: 'Enviando',
  paused: 'Pausada',
  complete: 'Completada',
  uncertain: 'Respuesta por verificar',
};
const editable = (plan: YouTubePlan) =>
  !plan.targetId && !['creating', 'sending', 'complete', 'uncertain'].includes(plan.state);
const videoLink = (id: string) =>
  /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : undefined;
const targetLink = (id: string | undefined, music = false) =>
  id && /^[A-Za-z0-9_-]+$/.test(id)
    ? `https://${music ? 'music' : 'www'}.youtube.com/playlist?list=${id}`
    : undefined;

export default function YouTubeTransfer({
  playlists,
  initialPlaylistId,
  online,
  busy,
  run,
  onProgress,
  onConfirm,
}: Props) {
  const [plans, setPlans] = useState<YouTubePlan[]>([]);
  const [activeId, setActiveId] = useState('');
  const [playlistId, setPlaylistId] = useState(initialPlaylistId || '');
  const [account, setAccount] = useState<YouTubeAccount | undefined>(youtubeAccount());
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [working, setWorking] = useState(false);
  const [page, setPage] = useState(0);
  const [queries, setQueries] = useState<Record<number, string>>({});
  const [name, setName] = useState('');
  const controller = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const active = plans.find((plan) => plan.id === activeId);
  const connected = youtubeConnected();
  const updateList = (plan: YouTubePlan) => {
    if (mounted.current)
      setPlans((previous) => [plan, ...previous.filter((item) => item.id !== plan.id)]);
  };
  const checkpoint = async (plan: YouTubePlan) => {
    await saveYouTubeTransfer(plan);
    updateList(plan);
  };
  const loadLatest = async (id: string) =>
    (await listYouTubeTransfers()).find((plan) => plan.id === id);
  useEffect(() => {
    mounted.current = true;
    void listYouTubeTransfers()
      .then((items) => {
        if (mounted.current) setPlans(items);
      })
      .catch(() => {
        if (mounted.current) setLoadError('No se pudo abrir el historial local de YouTube.');
      });
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);
  const selectPlan = (plan: YouTubePlan) => {
    setActiveId(plan.id);
    setName(plan.name);
    setPage(0);
    setQueries({});
  };
  const task = (label: string, action: (signal: AbortSignal) => Promise<void>) =>
    run(label, async () => {
      const abort = new AbortController();
      controller.current = abort;
      setWorking(true);
      try {
        await action(abort.signal);
      } finally {
        if (controller.current === abort) controller.current = undefined;
        if (mounted.current) {
          setWorking(false);
          setAccount(youtubeAccount());
        }
      }
    });
  const readEditable = async (id: string) => {
    const plan = await loadLatest(id);
    if (!plan || !editable(plan))
      throw new Error(
        'Este borrador ya empezó a enviarse. Vuelve a abrir su historial para verificarlo.',
      );
    return plan;
  };
  const editRow = (index: number, change: (row: YouTubeRow) => YouTubeRow) => {
    if (!active) return;
    return run('Guardando revisión de YouTube', () =>
      withYouTubePlanLock(active.id, async () => {
        const current = await readEditable(active.id);
        await checkpoint({
          ...current,
          state: 'review',
          error: undefined,
          rows: current.rows.map((row) => (row.index === index ? change(row) : row)),
        });
      }),
    );
  };
  const searchRow = (row: YouTubeRow, more = false) => {
    if (!active) return;
    return task(more ? 'Buscando más versiones' : 'Buscando en YouTube', (signal) =>
      withYouTubePlanLock(active.id, async () => {
        const current = await readEditable(active.id);
        const original = current.rows.find((item) => item.index === row.index)!;
        const query = (queries[row.index] ?? original.query).trim();
        if (!query) throw new Error('Escribe un título y artista para buscar.');
        const next = await searchYouTubeRow(
          more
            ? original
            : {
                ...original,
                query,
                selected: undefined,
                candidates: [],
                nextPageToken: undefined,
                status: 'pending',
              },
          more,
          signal,
        );
        await checkpoint({
          ...current,
          error: undefined,
          state: 'review',
          rows: current.rows.map((item) => (item.index === row.index ? next : item)),
        });
      }),
    );
  };
  const selected = active?.rows.filter((row) => row.status === 'selected').length ?? 0;
  const excluded = active?.rows.filter((row) => row.status === 'excluded').length ?? 0;
  const missing = active?.rows.filter((row) => row.status === 'missing').length ?? 0;
  const unresolved = active ? active.rows.length - selected - excluded : 0;
  const canEdit = active ? editable(active) : false;
  const pageCount = Math.max(1, Math.ceil((active?.rows.length ?? 0) / PAGE_SIZE));
  const visiblePage = Math.min(page, pageCount - 1);
  const rows = active?.rows.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE) ?? [];
  const accountMismatch = Boolean(active && account && active.channelId !== account.id);
  const blockedCreation = Boolean(
    active && !active.targetId && ['creating', 'uncertain'].includes(active.state),
  );
  const send = (plan: YouTubePlan) =>
    task('Transfiriendo a YouTube', async (signal) => {
      const result = await sendYouTubePlan(plan, checkpoint, onProgress, signal, loadLatest);
      updateList(result);
    });

  return (
    <div className="youtube-transfer">
      <div className="page-heading">
        <div>
          <p className="eyebrow">TUS COPIAS, OTRO DESTINO</p>
          <h1>Transferir a YouTube Music</h1>
          <p>Elige las versiones antes de crear una playlist privada.</p>
        </div>
        <Youtube size={36} />
      </div>
      <section className="panel">
        <h2>Conectar YouTube</h2>
        <p>
          {connected && account
            ? `Canal conectado: ${account.title}`
            : 'Autoriza tu cuenta de Google para buscar y crear playlists. No necesitas YouTube Music Premium.'}
        </p>
        {!youtubeConfigured() && (
          <p className="yt-warning">
            Falta configurar el Client ID de Google en VITE_YOUTUBE_CLIENT_ID. Sigue las
            instrucciones de YouTube del proyecto y reinicia la aplicación.
          </p>
        )}
        <div className="button-row">
          {!connected && !ready && (
            <button
              className="primary"
              disabled={busy || !online || !youtubeConfigured()}
              onClick={() =>
                void run('Preparando autorización de Google', async () => {
                  await prepareYouTube();
                  setReady(true);
                })
              }
            >
              Preparar Google
            </button>
          )}
          {!connected && ready && (
            <button
              className="primary"
              disabled={busy || !online}
              onClick={() =>
                void run('Conectando YouTube', async () => {
                  await connectYouTube();
                  setAccount(youtubeAccount());
                })
              }
            >
              Conectar YouTube
            </button>
          )}
          {connected && (
            <button
              disabled={busy}
              onClick={() => {
                disconnectYouTube();
                setAccount(undefined);
              }}
            >
              Desconectar YouTube
            </button>
          )}
        </div>
        <p className="help">
          Google solicita un permiso amplio para gestionar contenido de YouTube. Esta app lo usa
          para consultar tu canal, buscar videos y crear tus playlists. La autorización ocurre en
          Google; no guardamos tu contraseña. Al recargar puede ser necesario conectar otra vez.
        </p>
        <p className="help">
          La playlist se crea en YouTube. YouTube Music mostrará los elementos que reconoce como
          música; no todos los videos tienen una versión musical equivalente.
        </p>
      </section>
      {!online && (
        <p className="yt-warning" role="status">
          Estás sin conexión. Puedes revisar el historial guardado; conecta internet para buscar o
          transferir.
        </p>
      )}
      {loadError && (
        <p className="yt-warning" role="alert">
          {loadError}
        </p>
      )}
      <section className="panel">
        <h2>Preparar una playlist</h2>
        <label className="yt-field" htmlFor="yt-local-playlist">
          Playlist guardada
          <select
            id="yt-local-playlist"
            value={playlistId}
            disabled={busy}
            onChange={(event) => setPlaylistId(event.target.value)}
          >
            <option value="">Selecciona una playlist</option>
            {playlists.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.tracks.length} canciones
              </option>
            ))}
          </select>
        </label>
        {!playlists.length && (
          <p className="help">
            Guarda una playlist desde su enlace o importa un JSON en Copias. Descargar el archivo no
            lo añade automáticamente a Mis playlists.
          </p>
        )}
        <button
          className="primary"
          disabled={busy || !connected || !playlistId || !online}
          onClick={() =>
            void run('Preparando revisión de YouTube', () =>
              withYouTubePlanLock('new', async () => {
                const playlist = playlists.find((item) => item.id === playlistId);
                const currentAccount = youtubeAccount();
                if (!playlist || !currentAccount || !youtubeConnected())
                  throw new Error('Conecta YouTube y selecciona una playlist guardada.');
                const plan = newYouTubePlan(playlist, currentAccount);
                await checkpoint(plan);
                selectPlan(plan);
              }),
            )
          }
        >
          Crear borrador de revisión
        </button>
        <p className="help">
          Este paso solo guarda un borrador en tu dispositivo. La playlist de destino se creará
          después de tu confirmación.
        </p>
      </section>
      {plans.length > 0 && (
        <section className="panel">
          <h2>Historial de YouTube</h2>
          <div className="yt-history">
            {plans.map((plan) => (
              <button
                key={plan.id}
                disabled={busy}
                className={plan.id === activeId ? 'yt-active' : ''}
                onClick={() => selectPlan(plan)}
              >
                <strong>{plan.name}</strong>
                <span>
                  {stateLabels[plan.state]} · {plan.sent} enviadas · {plan.channelTitle}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {active && (
        <section className="panel yt-review" aria-labelledby="yt-review-title">
          <h2 id="yt-review-title">Revisar: {active.name}</h2>
          <p>
            Canal de destino: <strong>{active.channelTitle}</strong>. Cada canción necesita tu
            elección o exclusión.
          </p>
          {accountMismatch && (
            <p className="yt-warning" role="alert">
              Este borrador pertenece a otro canal. Conecta el canal indicado antes de continuar.
            </p>
          )}
          <div className="review-stats" aria-live="polite">
            <span>
              <b>{selected}</b>Elegidas
            </span>
            <span>
              <b>{unresolved}</b>Pendientes de resolver
            </span>
            <span>
              <b>{missing}</b>Sin coincidencias
            </span>
            <span>
              <b>{excluded}</b>Excluidas
            </span>
            <span>
              <b>{active.sent}</b>Enviadas
            </span>
          </div>
          <p className="help">
            Las cuotas iniciales publicadas son 100 búsquedas al día y 10.000 unidades para otras
            operaciones. Añadir una canción consume 50 unidades. Una playlist grande puede requerir
            varios días; el progreso se conserva para continuar.
          </p>
          {active.error && (
            <p className="yt-warning" role="alert">
              {active.error}
            </p>
          )}
          {canEdit && (
            <>
              <label className="yt-field" htmlFor="yt-destination-name">
                Nombre en YouTube (máximo 150 caracteres)
                <input
                  id="yt-destination-name"
                  value={name}
                  maxLength={150}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <div className="button-row">
                <button
                  disabled={busy || !name.trim() || name.length > 150 || name === active.name}
                  onClick={() =>
                    void run('Guardando nombre', () =>
                      withYouTubePlanLock(active.id, async () => {
                        const current = await readEditable(active.id);
                        await checkpoint({ ...current, name: name.trim() });
                      }),
                    )
                  }
                >
                  Guardar nombre
                </button>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    !connected ||
                    !online ||
                    accountMismatch ||
                    !active.rows.some((row) => ['pending', 'error'].includes(row.status))
                  }
                  onClick={() =>
                    void task('Buscando canciones en YouTube', (signal) =>
                      withYouTubePlanLock(active.id, async () => {
                        const current = await readEditable(active.id);
                        updateList(
                          await searchYouTubePlan(current, checkpoint, onProgress, signal),
                        );
                      }),
                    )
                  }
                >
                  <Search size={17} />
                  Buscar pendientes
                </button>
              </div>
              {name !== active.name && (
                <p className="help">Pulsa Guardar nombre para aplicar el cambio al destino.</p>
              )}
            </>
          )}
          {working && (
            <button onClick={() => controller.current?.abort()}>
              <Pause size={16} />
              Pausar al terminar la operación actual
            </button>
          )}
          {blockedCreation && (
            <p className="yt-warning">
              Se perdió la confirmación de creación. Comprueba tu cuenta de YouTube antes de
              descartar este historial: no se creará otra playlist automáticamente.
            </p>
          )}
          <div className="yt-rows">
            {rows.map((row) => (
              <article key={row.index} className="yt-row">
                <div className="yt-row-heading">
                  <span className="yt-position">{row.index + 1}</span>
                  <div>
                    <h3>{row.track.title}</h3>
                    <p>
                      {row.track.artist || 'Artista no disponible'} ·{' '}
                      {row.track.album || 'Álbum no disponible'} · {duration(row.track.durationMs)}
                    </p>
                  </div>
                  <span className={`badge ${row.status === 'selected' ? 'good' : ''}`}>
                    {labels[row.status]}
                  </span>
                </div>
                {row.error && <p className="yt-warning">{row.error}</p>}
                {row.selected && (
                  <p className="yt-choice">
                    <Check size={15} /> Elegida: {row.selected.title} · {row.selected.channel}
                  </p>
                )}
                {canEdit && (
                  <>
                    <label className="yt-field" htmlFor={`yt-query-${row.index}`}>
                      Título y artista para buscar
                      <input
                        id={`yt-query-${row.index}`}
                        value={queries[row.index] ?? row.query}
                        maxLength={500}
                        disabled={busy}
                        onChange={(event) =>
                          setQueries((previous) => ({
                            ...previous,
                            [row.index]: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <div className="button-row">
                      <button
                        disabled={busy || !connected || !online || accountMismatch}
                        onClick={() => void searchRow(row)}
                      >
                        Buscar / reintentar
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void editRow(row.index, (current) =>
                            current.status === 'excluded'
                              ? {
                                  ...current,
                                  status: current.candidates.length ? 'review' : 'pending',
                                  selected: undefined,
                                }
                              : { ...current, status: 'excluded', selected: undefined },
                          )
                        }
                      >
                        {row.status === 'excluded' ? 'Volver a revisar' : 'Dejar fuera'}
                      </button>
                    </div>
                    {row.status !== 'excluded' && row.candidates.length > 0 && (
                      <fieldset className="yt-candidates">
                        <legend>Elige la versión correcta</legend>
                        {row.candidates.map((candidate) => (
                          <div className="yt-candidate" key={candidate.id}>
                            <label>
                              <input
                                type="radio"
                                name={`yt-candidate-${active.id}-${row.index}`}
                                disabled={busy}
                                checked={
                                  row.status === 'selected' && row.selected?.id === candidate.id
                                }
                                onChange={() =>
                                  void editRow(row.index, (current) => ({
                                    ...current,
                                    status: 'selected',
                                    selected: candidate,
                                    error: undefined,
                                  }))
                                }
                              />
                              <span>
                                <strong>{candidate.title}</strong>
                                <small>
                                  {candidate.channel} · {duration(candidate.durationMs)}
                                </small>
                              </span>
                            </label>
                            {videoLink(candidate.id) && (
                              <a
                                href={videoLink(candidate.id)}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`Revisar ${candidate.title} en YouTube`}
                              >
                                <ExternalLink size={16} />
                                Ver
                              </a>
                            )}
                          </div>
                        ))}
                      </fieldset>
                    )}
                    {row.nextPageToken && (
                      <button
                        disabled={busy || !connected || !online || accountMismatch}
                        onClick={() => void searchRow(row, true)}
                      >
                        Más resultados (consume una búsqueda)
                      </button>
                    )}
                  </>
                )}
              </article>
            ))}
          </div>
          {pageCount > 1 && (
            <nav className="yt-pagination" aria-label="Páginas de canciones de YouTube">
              <button disabled={busy || visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>
                Anterior
              </button>
              <span>
                Página {visiblePage + 1} de {pageCount}
              </span>
              <button
                disabled={busy || visiblePage + 1 >= pageCount}
                onClick={() => setPage(visiblePage + 1)}
              >
                Siguiente
              </button>
            </nav>
          )}
          <div className="button-row yt-final-actions">
            {active.state !== 'complete' && (
              <button
                className="primary"
                disabled={
                  busy ||
                  !online ||
                  !connected ||
                  accountMismatch ||
                  unresolved > 0 ||
                  blockedCreation ||
                  !active.name.trim() ||
                  active.name.length > 150 ||
                  name !== active.name
                }
                onClick={() => {
                  if (active.targetId) {
                    void send(active);
                    return;
                  }
                  onConfirm({
                    title: 'Crear playlist privada en YouTube',
                    text: `Se creará «${active.name}» en el canal «${active.channelTitle}» con ${selected} canciones elegidas. ${excluded} quedarán fuera. Se mantendrán el orden y las repeticiones. YouTube Music solo mostrará lo que reconozca como música.`,
                    label: 'Crear playlist privada',
                    action: () => send(active),
                  });
                }}
              >
                {active.targetId ? 'Verificar y reanudar' : 'Crear playlist privada'}
              </button>
            )}
            {targetLink(active.targetId, true) && (
              <a href={targetLink(active.targetId, true)} target="_blank" rel="noreferrer">
                Abrir en YouTube Music
              </a>
            )}
            {targetLink(active.targetId) && (
              <a href={targetLink(active.targetId)} target="_blank" rel="noreferrer">
                Ver playlist en YouTube
              </a>
            )}
            <button
              disabled={busy}
              onClick={() =>
                onConfirm({
                  title: 'Borrar historial local de YouTube',
                  text: `Se borrará el borrador y progreso de «${active.name}» en este dispositivo. La playlist que ya exista en YouTube permanecerá allí.`,
                  label: 'Borrar historial',
                  action: () =>
                    run('Borrando historial de YouTube', async () => {
                      await deleteYouTubeTransfer(active.id);
                      setPlans((previous) => previous.filter((plan) => plan.id !== active.id));
                      setActiveId('');
                    }),
                })
              }
            >
              <Trash2 size={16} />
              Borrar historial
            </button>
          </div>
          {active.state === 'complete' && (
            <p className="yt-choice" role="status">
              <Check size={18} />
              Transferencia completada: {active.sent} canciones. Abre YouTube Music para revisar su
              disponibilidad.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
