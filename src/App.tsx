import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import {
  Home,
  Library,
  ArrowRightLeft,
  Download,
  Settings,
  Music2,
  Plus,
  Search,
  CloudOff,
  Check,
  RefreshCw,
  ShieldCheck,
  X,
  ListMusic,
  Disc3,
  Upload,
  ExternalLink,
  Trash2,
  Smartphone,
  AlertCircle,
  CheckCircle2,
  Pause,
  HardDrive,
  ChevronLeft,
} from 'lucide-react';
import type { Playlist, Progress, Track } from './types';
import {
  listPlaylists,
  savePlaylist,
  savePlaylists,
  deletePlaylist,
  clearLocalData,
  listTransfers,
  saveTransfer,
  deleteTransfer,
  requestPersistence,
} from './lib/storage';
import { exportCsv, exportJson, parseBackup, downloadFile } from './lib/backup';
import { parseAppleXml } from './lib/apple-file';
import PublicPlaylistImport from './components/PublicPlaylistImport';
import YouTubeTransfer from './components/YouTubeTransfer';
import {
  youtubeConfigured,
  youtubeConnected,
  youtubeAccount,
  disconnectYouTube,
} from './services/youtube';
import { demoPlaylists } from './lib/demo';
import {
  appleConfigured,
  appleConnected,
  prepareApple,
  connectApple,
  disconnectApple,
  syncApple,
} from './services/apple';
import {
  spotifyConfigured,
  spotifyConnected,
  connectSpotify,
  finishSpotifyLogin,
  disconnectSpotify,
  hasPublicScope,
} from './services/spotify';
import {
  buildPlan,
  retryRow,
  transferPlan,
  type TransferPlan,
  type MatchRow,
} from './services/transfer';

type Page = 'inicio' | 'playlists' | 'transferir' | 'copias' | 'ajustes';
type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
const nav = [
  { id: 'inicio', label: 'Inicio', icon: Home },
  { id: 'playlists', label: 'Mis playlists', icon: Library },
  { id: 'transferir', label: 'Transferir', icon: ArrowRightLeft },
  { id: 'copias', label: 'Copias de seguridad', icon: Download },
  { id: 'ajustes', label: 'Ajustes', icon: Settings },
] as const;
const date = (v: string) =>
  new Date(v).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
const duration = (v?: number) =>
  v == null
    ? '—'
    : `${Math.floor(v / 60000)}:${String(Math.floor((v % 60000) / 1000)).padStart(2, '0')}`;
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : 'Ocurrió un error. Puedes volver a intentarlo.';
const getRoute = () => {
  const [p, id] = location.hash.slice(1).split('/');
  return {
    page: nav.some((n) => n.id === p) ? (p as Page) : ('inicio' as Page),
    detail: id ? decodeURIComponent(id) : null,
  };
};
const safeLink = (v?: string) => {
  try {
    return v && new URL(v).protocol === 'https:' ? v : undefined;
  } catch {
    return undefined;
  }
};
function Artwork({ index = 0, large = false }: { index?: number; large?: boolean }) {
  return (
    <div className={`artwork art-${index % 5} ${large ? 'large' : ''}`} aria-hidden="true">
      <div className="record">
        <div />
      </div>
      <Music2 size={large ? 42 : 27} />
    </div>
  );
}
function Badge({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export default function App() {
  const [route, setRoute] = useState(getRoute);
  const [transferTarget, setTransferTarget] = useState<'youtube' | 'spotify'>('youtube');
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [plans, setPlans] = useState<TransferPlan[]>([]);
  const [activePlanId, setActivePlanId] = useState<string>();
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [apple, setApple] = useState(false);
  const [spotify, setSpotify] = useState(spotifyConnected());
  const [appleReady, setAppleReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState<Progress>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [confirm, setConfirm] = useState<{
    title: string;
    text: string;
    label: string;
    action: () => Promise<void>;
  }>();
  const [install, setInstall] = useState<InstallEvent>();
  const [publicPlaylist, setPublicPlaylist] = useState(false);
  const [onlyPending, setOnlyPending] = useState(true);
  const [persistent, setPersistent] = useState<boolean>();
  const [storageInfo, setStorageInfo] = useState('');
  const abort = useRef<AbortController | undefined>(undefined);
  const busyRef = useRef(false);
  const started = useRef(false);
  const importRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDialogElement>(null);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const refresh = useCallback(async () => {
    const [p, t] = await Promise.all([listPlaylists(), listTransfers()]);
    setPlaylists(p);
    setPlans(t);
  }, []);
  const go = (page: Page, detail?: string) => {
    location.hash = page + (detail ? `/${encodeURIComponent(detail)}` : '');
    setSearch('');
  };
  const run = async (label: string, action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    setNotice(undefined);
    setProgress(undefined);
    try {
      await action();
    } catch (e) {
      setNotice({ text: errorText(e), error: true });
    } finally {
      busyRef.current = false;
      setBusy('');
      setProgress(undefined);
      abort.current = undefined;
      setApple(appleConnected());
      setSpotify(spotifyConnected());
    }
  };
  const persistPlan = async (p: TransferPlan) => {
    await saveTransfer(p);
    setPlans((prev) => [p, ...prev.filter((x) => x.id !== p.id)]);
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void refresh().catch((e) =>
      setNotice({ text: `No se pudo abrir la copia local: ${errorText(e)}`, error: true }),
    );
    void finishSpotifyLogin()
      .then((ok) => {
        setSpotify(spotifyConnected());
        if (ok) {
          setTransferTarget('spotify');
          setNotice({ text: 'Spotify conectado. Ya puedes preparar una transferencia.' });
          go('transferir');
        }
      })
      .catch((e) => setNotice({ text: errorText(e), error: true }));
    if (navigator.storage) {
      void navigator.storage.persisted?.().then(setPersistent);
      void navigator.storage
        .estimate?.()
        .then((s) =>
          setStorageInfo(`${((s.usage ?? 0) / 1048576).toFixed(1)} MB utilizados en este origen`),
        );
    }
  }, [refresh]);
  useEffect(() => {
    const routeChange = () => setRoute(getRoute());
    const net = () => setOnline(navigator.onLine);
    const prompt = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallEvent);
    };
    window.addEventListener('hashchange', routeChange);
    window.addEventListener('online', net);
    window.addEventListener('offline', net);
    window.addEventListener('beforeinstallprompt', prompt);
    return () => {
      window.removeEventListener('hashchange', routeChange);
      window.removeEventListener('online', net);
      window.removeEventListener('offline', net);
      window.removeEventListener('beforeinstallprompt', prompt);
    };
  }, []);
  useEffect(() => {
    if (confirm) modalRef.current?.showModal();
    else modalRef.current?.close();
  }, [confirm]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.page, route.detail]);
  const current = playlists.find((p) => p.id === route.detail);
  const activePlan = plans.find((p) => p.id === activePlanId);
  const totalTracks = playlists.reduce((sum, p) => sum + p.tracks.length, 0);
  const matched = (p: TransferPlan) =>
    p.rows.filter((r) => r.status === 'matched' && r.selected).length;
  const pending = (p: TransferPlan) =>
    p.rows.filter((r) => !['matched', 'excluded'].includes(r.status)).length;
  const startSync = () =>
    run('Sincronizando Apple Music', async () => {
      abort.current = new AbortController();
      const result = await syncApple(
        async (p) => {
          await savePlaylist(p);
          await refresh();
        },
        setProgress,
        abort.current.signal,
      );
      await refresh();
      setNotice({ text: `${result.saved} playlists guardadas. ${result.warnings.join(' ')}` });
    });
  const appleAction = () =>
    run(appleReady ? 'Conectando Apple Music' : 'Preparando Apple Music', async () => {
      if (!appleReady) {
        await prepareApple();
        setAppleReady(true);
        setApple(appleConnected());
        setNotice({
          text: 'Apple Music está listo. Pulsa Autorizar Apple Music para abrir la autorización oficial.',
        });
      } else {
        try {
          await connectApple();
        } catch (e) {
          setAppleReady(false);
          throw e;
        }
        setApple(appleConnected());
        setNotice({ text: 'Apple Music conectado. Sincroniza para guardar tu primera copia.' });
      }
    });
  const prepareTransfers = () =>
    run('Buscando canciones en Spotify', async () => {
      abort.current = new AbortController();
      for (const id of selected) {
        const p = playlists.find((p) => p.id === id);
        if (!p) continue;
        const plan = await buildPlan(p, setProgress, abort.current.signal, async (checkpoint) => {
          checkpoint.public = publicPlaylist;
          await persistPlan(checkpoint);
          setActivePlanId(checkpoint.id);
        });
        plan.public = publicPlaylist;
        await persistPlan(plan);
        setActivePlanId(plan.id);
        if (abort.current.signal.aborted) break;
      }
      setNotice({
        text: 'Búsqueda terminada. Revisa las versiones y decide qué canciones omitir.',
      });
    });
  const updateRow = async (plan: TransferPlan, row: MatchRow) => {
    await persistPlan({ ...plan, rows: plan.rows.map((r) => (r.index === row.index ? row : r)) });
  };
  const retryPending = (plan: TransferPlan) =>
    run('Reintentando canciones pendientes', async () => {
      abort.current = new AbortController();
      let next = structuredClone(plan);
      const unresolved = next.rows.filter((r) => r.status === 'missing' || r.status === 'error');
      for (const [i, row] of unresolved.entries()) {
        if (abort.current.signal.aborted) break;
        const result = await retryRow(row);
        next = { ...next, rows: next.rows.map((r) => (r.index === row.index ? result : r)) };
        await persistPlan(next);
        setProgress({
          done: i + 1,
          total: unresolved.length,
          message: `Reintentada ${i + 1} de ${unresolved.length}`,
        });
        if (result.status === 'error') break;
      }
    });
  const createTransfer = (plan: TransferPlan) =>
    setConfirm({
      title: plan.spotifyId ? 'Reanudar transferencia' : 'Crear playlist en Spotify',
      text: `“${plan.name}”: ${matched(plan)} canciones, ${
        plan.rows.filter((r) => r.status === 'excluded').length
      } omitidas. ${
        plan.public
          ? 'Visible en tu perfil.'
          : 'Se creará con public:false, oculta del perfil. Para restringir el acceso por enlace, usa “Hacer privada” en Spotify.'
      } Mantén la app abierta durante el proceso.`,
      label: plan.spotifyId ? 'Reanudar' : 'Crear playlist',
      action: async () => {
        await run('Transfiriendo a Spotify', async () => {
          if (!navigator.locks)
            throw new Error('Actualiza Chrome para usar transferencias protegidas entre pestañas.');
          await navigator.locks.request(
            `mi-musica-transfer-${plan.id}`,
            { ifAvailable: true },
            async (lock) => {
              if (!lock) throw new Error('Esta transferencia ya está abierta en otra pestaña.');
              const latest = (await listTransfers()).find((p) => p.id === plan.id);
              if (!latest)
                throw new Error('Este historial ya no existe. Abre de nuevo la transferencia.');
              const result = await transferPlan(latest, persistPlan, setProgress);
              await persistPlan(result);
              setNotice({
                text:
                  result.state === 'complete'
                    ? 'Transferencia completada. Tu copia local sigue disponible.'
                    : result.error || 'Transferencia pausada. El progreso quedó guardado.',
                error: result.state !== 'complete',
              });
            },
          );
        });
      },
    });
  const exportAll = (format: 'json' | 'csv', items = playlists) =>
    run('Exportando copia', async () => {
      downloadFile(
        `mi-musica-${new Date().toISOString().slice(0, 10)}.${format}`,
        format === 'json' ? exportJson(items) : exportCsv(items),
        format === 'json' ? 'application/json' : 'text/csv;charset=utf-8',
      );
      setNotice({
        text: 'Copia preparada. Guárdala fuera del navegador para conservarla si cambias de dispositivo.',
      });
    });
  const readImport = async (file?: File) => {
    if (!file) return;
    await run('Leyendo copia de seguridad', async () => {
      if (file.size > 50 * 1024 * 1024)
        throw new Error('El archivo supera 50 MB. Divide la copia antes de importarla.');
      const name = file.name.toLowerCase();
      const content = await file.text();
      const { playlists: items, warnings } = name.endsWith('.xml')
        ? parseAppleXml(content, file.name)
        : { playlists: parseBackup(content, name.endsWith('.csv') ? 'csv' : 'json'), warnings: [] };
      setConfirm({
        title: 'Importar copia de seguridad',
        text: `Se guardarán ${items.length} playlists y ${items.reduce(
          (s, p) => s + p.tracks.length,
          0,
        )} canciones. Las playlists con el mismo identificador serán reemplazadas; las demás se conservarán.${
          warnings.length ? ` Avisos del archivo: ${warnings.join(' ')}` : ''
        }`,
        label: 'Importar copia',
        action: async () => {
          await run('Guardando copia', async () => {
            await savePlaylists(items);
            await refresh();
            setNotice({ text: 'Copia importada. Puedes consultarla sin conexión.' });
            go('playlists');
          });
        },
      });
    });
    if (importRef.current) importRef.current.value = '';
  };
  const localCards = (items: Playlist[]) => (
    <div className="playlist-grid">
      {items.map((p, i) => (
        <button className="playlist-card" key={p.id} onClick={() => go('playlists', p.id)}>
          <Artwork index={i} />
          <div className="card-copy">
            <span className="eyebrow">
              {p.source === 'apple'
                ? 'APPLE MUSIC'
                : p.source === 'demo'
                ? 'EJEMPLO FICTICIO'
                : 'COPIA LOCAL'}
            </span>
            <h3>{p.name}</h3>
            <p>{p.tracks.length} canciones</p>
            <span className="tiny">
              <Check size={14} /> Guardada el {date(p.snapshotAt)}
            </span>
          </div>
        </button>
      ))}
    </div>
  );
  const empty = (
    <div className="empty">
      <div className="empty-icon">
        <Library size={32} />
      </div>
      <h3>Un lugar para tus playlists</h3>
      <p>
        Conecta Apple Music o importa una copia para empezar. Los datos quedarán guardados en este
        dispositivo.
      </p>
      <div className="button-row">
        <button className="primary" onClick={() => go('ajustes')}>
          Conectar mis cuentas
        </button>
        <button onClick={() => go('copias')}>Importar una copia</button>
      </div>
      <button
        className="text-button"
        disabled={!!busy}
        onClick={() =>
          run('Cargando ejemplos', async () => {
            await savePlaylists(demoPlaylists());
            await refresh();
            setNotice({ text: 'Ejemplos ficticios cargados. No provienen de tus cuentas.' });
          })
        }
      >
        Explorar con playlists de ejemplo
      </button>
    </div>
  );
  const connectionCards = (
    <div className="connection-grid">
      <div className="connection-card">
        <span className="service-icon apple">
          <Music2 />
        </span>
        <div>
          <strong>Apple Music</strong>
          <p>{apple ? 'Autorizada en esta sesión' : 'Conecta tu biblioteca'}</p>
        </div>
        <Badge tone={apple ? 'green' : ''}>{apple ? 'Conectado' : 'Sin conectar'}</Badge>
      </div>
      <div className="connection-card">
        <span className="service-icon spotify">
          <Disc3 />
        </span>
        <div>
          <strong>Spotify</strong>
          <p>{spotify ? 'Lista para transferir' : 'El destino de tus playlists'}</p>
        </div>
        <Badge tone={spotify ? 'green' : ''}>{spotify ? 'Conectado' : 'Sin conectar'}</Badge>
      </div>
    </div>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => go('inicio')}>
          <img src="/icon.svg" alt="" />
          <span>
            Mi Música<span>Tu biblioteca, contigo.</span>
          </span>
        </button>
        <div className="nav-label">TU ESPACIO</div>
        <nav aria-label="Navegación principal">
          {nav.map((n) => (
            <button
              className={route.page === n.id ? 'active' : ''}
              key={n.id}
              onClick={() => go(n.id)}
              aria-current={route.page === n.id ? 'page' : undefined}
            >
              <n.icon size={20} />
              <span>{n.label}</span>
              {n.id === 'playlists' && playlists.length > 0 && (
                <span className="nav-count">{playlists.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <ShieldCheck size={25} />
          <strong>Tu música. Tus datos.</strong>
          <p>
            Copias en este dispositivo.
            <br />
            Sin contraseñas ni audio.
          </p>
        </div>
        <div className="local-account">
          <div>M</div>
          <span>
            Mi espacio personal<small>Almacenamiento local</small>
          </span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="breadcrumb">
            Mi espacio <span>/</span> {nav.find((n) => n.id === route.page)?.label}
          </span>
          <div className="topbar-right">
            <span className={`network ${online ? '' : 'offline'}`}>
              {online ? <CheckCircle2 size={15} /> : <CloudOff size={15} />}
              {online ? 'En línea' : 'Sin conexión'}
            </span>
            {install && (
              <button
                className="small"
                onClick={() =>
                  run('Instalando aplicación', async () => {
                    await install.prompt();
                    await install.userChoice;
                    setInstall(undefined);
                  })
                }
              >
                <Smartphone size={16} /> Instalar app
              </button>
            )}
            <span className="avatar">M</span>
          </div>
        </header>
        <main>
          {notice && (
            <div
              role={notice.error ? 'alert' : 'status'}
              className={`notice ${notice.error ? 'error' : ''}`}
            >
              <AlertCircle size={19} />
              <span>{notice.text}</span>
              <button aria-label="Cerrar aviso" onClick={() => setNotice(undefined)}>
                <X size={18} />
              </button>
            </div>
          )}
          {!online && (
            <div className="notice">
              <CloudOff size={19} />
              <span>Tu copia local sigue disponible. Conéctate para sincronizar o transferir.</span>
            </div>
          )}
          {needRefresh && (
            <div className="notice">
              <RefreshCw size={18} />
              <span>Hay una nueva versión. Actualiza cuando termines tus transferencias.</span>
              <button disabled={!!busy} onClick={() => updateServiceWorker(true)}>
                Actualizar
              </button>
            </div>
          )}
          {busy && (
            <div className="progress-panel" role="status" aria-live="polite">
              <div>
                <RefreshCw className="spin" size={18} />
                <strong>{busy}</strong>
                {abort.current && (
                  <button className="small" onClick={() => abort.current?.abort()}>
                    <Pause size={14} /> Detener
                  </button>
                )}
              </div>
              {progress && (
                <>
                  <p>{progress.message}</p>
                  <progress max={Math.max(progress.total, 1)} value={progress.done} />
                  <span>
                    {progress.done} de {progress.total}
                  </span>
                </>
              )}
            </div>
          )}

          {route.page === 'inicio' && (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">TU BIBLIOTECA PERSONAL</p>
                  <h1>Tu música, siempre contigo.</h1>
                  <p>Guarda tus playlists hoy. Vuelve a ellas cuando quieras.</p>
                </div>
                <button
                  className="primary"
                  disabled={!!busy || !online || !apple}
                  onClick={startSync}
                >
                  <RefreshCw size={17} /> Sincronizar Apple Music
                </button>
              </div>
              <section className="hero">
                <div className="hero-copy">
                  <Badge>HECHA PARA QUEDARSE</Badge>
                  <h2>
                    Las canciones cambian.
                    <br />
                    Tus recuerdos se quedan.
                  </h2>
                  <p>
                    Conserva los nombres, los artistas y el orden de tus playlists. Después,
                    llévalas a YouTube Music o Spotify a tu ritmo.
                  </p>
                  <button
                    className="light"
                    onClick={() => go(playlists.length ? 'transferir' : 'ajustes')}
                  >
                    {playlists.length ? 'Preparar una transferencia' : 'Conectar mi biblioteca'}
                    <Music2 size={17} />
                  </button>
                </div>
                <div className="hero-art" aria-hidden="true">
                  <div className="floating-note note-one">♪</div>
                  <div className="vinyl">
                    <div className="vinyl-label">
                      <Music2 size={42} />
                    </div>
                  </div>
                  <div className="floating-note note-two">♫</div>
                  <div className="saved-label">
                    <CheckCircle2 size={17} /> Hecho para guardar recuerdos
                  </div>
                </div>
              </section>
              <div className="stats-grid">
                <div>
                  <span className="stat-icon">
                    <Library />
                  </span>
                  <span>
                    <strong>{playlists.length}</strong>
                    <small>Playlists guardadas</small>
                  </span>
                </div>
                <div>
                  <span className="stat-icon">
                    <Music2 />
                  </span>
                  <span>
                    <strong>{totalTracks.toLocaleString('es')}</strong>
                    <small>Canciones en tu copia</small>
                  </span>
                </div>
                <div>
                  <span className="stat-icon">
                    <HardDrive />
                  </span>
                  <span>
                    <strong>En tu dispositivo</strong>
                    <small>Disponible sin conexión</small>
                  </span>
                </div>
              </div>
              <div className="section-heading">
                <h2>Tus conexiones</h2>
                <button className="text-button" onClick={() => go('ajustes')}>
                  Administrar
                </button>
              </div>
              {connectionCards}
              <div className="section-heading">
                <h2>Guardadas para ti</h2>
                {playlists.length > 0 && (
                  <button className="text-button" onClick={() => go('playlists')}>
                    Ver todas ({playlists.length})
                  </button>
                )}
              </div>
              {playlists.length ? localCards(playlists.slice(0, 3)) : empty}
              <div className="footnote">
                <ShieldCheck size={17} /> Guardar una playlist conserva sus datos, nunca el audio.
              </div>
            </>
          )}

          {route.page === 'playlists' && !current && (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">AQUÍ SE QUEDAN</p>
                  <h1>Mis playlists</h1>
                  <p>{playlists.length} copias guardadas en este dispositivo.</p>
                </div>
                <button
                  disabled={!!busy || !online || !apple}
                  className="primary"
                  onClick={startSync}
                >
                  <RefreshCw size={17} /> Sincronizar
                </button>
              </div>
              <label className="search-box">
                <Search size={19} />
                <input
                  placeholder="Buscar una playlist…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Buscar playlist"
                />
              </label>
              {playlists.length
                ? localCards(
                    playlists.filter((p) => p.name.toLowerCase().includes(search.toLowerCase())),
                  )
                : empty}
            </>
          )}
          {route.page === 'playlists' && current && (
            <>
              <button className="text-button back" onClick={() => go('playlists')}>
                <ChevronLeft size={17} /> Mis playlists
              </button>
              <div className="detail-heading">
                <Artwork index={playlists.indexOf(current)} large />
                <div>
                  <p className="eyebrow">
                    {current.source === 'demo'
                      ? 'PLAYLIST DE EJEMPLO · DATOS FICTICIOS'
                      : 'COPIA LOCAL'}
                  </p>
                  <h1>{current.name}</h1>
                  <p>{current.description}</p>
                  <p>
                    {current.tracks.length} canciones · Guardada el {date(current.snapshotAt)}
                  </p>
                  <div className="button-row">
                    <button
                      className="primary"
                      onClick={() => {
                        setSelected([current.id]);
                        go('transferir');
                      }}
                    >
                      <ArrowRightLeft size={17} /> Transferir playlist
                    </button>
                    <button disabled={!!busy} onClick={() => exportAll('json', [current])}>
                      <Download size={17} /> Exportar
                    </button>
                    <button
                      aria-label="Eliminar playlist local"
                      disabled={!!busy}
                      onClick={() =>
                        setConfirm({
                          title: 'Eliminar copia local',
                          text: `Se eliminará “${current.name}” de este dispositivo. La playlist original de Apple o Spotify no se modifica. Exporta un respaldo antes si quieres conservarla.`,
                          label: 'Eliminar copia',
                          action: async () =>
                            run('Eliminando copia', async () => {
                              await deletePlaylist(current.id);
                              await refresh();
                              go('playlists');
                            }),
                        })
                      }
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                </div>
              </div>
              <label className="search-box">
                <Search size={19} />
                <input
                  aria-label="Buscar canción"
                  placeholder="Buscar canción, artista o álbum…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="track-table">
                <div className="track-table-header">
                  <span>#</span>
                  <span>Canción / artista</span>
                  <span>Álbum</span>
                  <span>Duración</span>
                </div>
                {current.tracks
                  .map((t, i) => ({ t, i }))
                  .filter(({ t }) =>
                    `${t.title} ${t.artist} ${t.album}`
                      .toLowerCase()
                      .includes(search.toLowerCase()),
                  )
                  .map(({ t, i }) => (
                    <div className="track-row" key={`${t.id}-${i}`}>
                      <span className="track-number">{i + 1}</span>
                      <div>
                        <strong>{t.title}</strong>
                        <small>
                          {t.artist}
                          {t.explicit ? ' · Explícita' : ''}
                        </small>
                        <span className="mobile-album">{t.album}</span>
                      </div>
                      <span className="album-col">{t.album || '—'}</span>
                      <span className="track-duration">
                        {duration(t.durationMs)}
                        {safeLink(t.url) && (
                          <a
                            href={safeLink(t.url)}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Abrir ${t.title} en el servicio original`}
                          >
                            <ExternalLink size={15} />
                          </a>
                        )}
                      </span>
                    </div>
                  ))}
              </div>
              {!current.tracks.length && (
                <div className="empty">
                  <p>Esta playlist no tiene canciones.</p>
                </div>
              )}
            </>
          )}

          {route.page === 'transferir' && (
            <div className="button-row transfer-destinations" aria-label="Destino de transferencia">
              <button
                className={transferTarget === 'youtube' ? 'primary' : ''}
                disabled={!!busy}
                aria-pressed={transferTarget === 'youtube'}
                onClick={() => setTransferTarget('youtube')}
              >
                YouTube Music
              </button>
              <button
                className={transferTarget === 'spotify' ? 'primary' : ''}
                disabled={!!busy}
                aria-pressed={transferTarget === 'spotify'}
                onClick={() => setTransferTarget('spotify')}
              >
                Spotify
              </button>
            </div>
          )}
          {route.page === 'transferir' && transferTarget === 'youtube' && (
            <YouTubeTransfer
              playlists={playlists}
              initialPlaylistId={selected[0]}
              online={online}
              busy={!!busy}
              run={run}
              onProgress={setProgress}
              onConfirm={setConfirm}
            />
          )}
          {route.page === 'transferir' && transferTarget === 'spotify' && (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">DALE UN NUEVO DESTINO</p>
                  <h1>Transferir a Spotify</h1>
                  <p>Primero buscamos. Tú revisas. Después transferimos.</p>
                </div>
                <span className="service-icon spotify">
                  <Disc3 />
                </span>
              </div>
              <div className="steps">
                <span className={!activePlan ? 'current' : ''}>
                  1 <b>Seleccionar</b>
                </span>
                <span className={activePlan?.state !== 'complete' && activePlan ? 'current' : ''}>
                  2 <b>Revisar</b>
                </span>
                <span className={activePlan?.state === 'complete' ? 'current' : ''}>
                  3 <b>Transferir</b>
                </span>
              </div>
              {!spotify && (
                <div className="notice">
                  <AlertCircle size={18} />
                  <span>
                    Conecta Spotify para buscar coincidencias. El propietario de la app necesita
                    Spotify Premium.
                  </span>
                  <button onClick={() => go('ajustes')}>Configurar</button>
                </div>
              )}
              {!activePlan && (
                <section className="panel">
                  <h2>¿Qué playlists te llevas?</h2>
                  <p>Conservaremos el nombre, el orden y las canciones repetidas.</p>
                  {playlists.length ? (
                    <div className="selection-list">
                      {playlists.map((p, i) => (
                        <label key={p.id}>
                          <input
                            type="checkbox"
                            checked={selected.includes(p.id)}
                            disabled={!!busy}
                            onChange={(e) =>
                              setSelected(
                                e.target.checked
                                  ? [...selected, p.id]
                                  : selected.filter((id) => id !== p.id),
                              )
                            }
                          />
                          <Artwork index={i} />
                          <span>
                            <strong>{p.name}</strong>
                            <small>
                              {p.tracks.length} canciones
                              {p.source === 'demo' ? ' · Ejemplo ficticio' : ''}
                            </small>
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p>Guarda o importa una playlist para empezar.</p>
                  )}
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={publicPlaylist}
                      disabled={!!busy}
                      onChange={(e) => setPublicPlaylist(e.target.checked)}
                    />{' '}
                    Mostrar las nuevas playlists en mi perfil de Spotify
                  </label>
                  <p className="help">
                    Por defecto se crearán con public:false. Para restringir el acceso por enlace,
                    usa “Hacer privada” dentro de Spotify.
                  </p>
                  {publicPlaylist && !hasPublicScope() && (
                    <button
                      disabled={!!busy || !online || !spotifyConfigured()}
                      onClick={() =>
                        run('Autorizando playlists públicas', async () => connectSpotify(true))
                      }
                    >
                      Autorizar permiso de playlists públicas
                    </button>
                  )}
                  <button
                    className="primary"
                    disabled={
                      !!busy ||
                      !online ||
                      !spotify ||
                      !selected.length ||
                      (publicPlaylist && !hasPublicScope())
                    }
                    onClick={prepareTransfers}
                  >
                    <Search size={17} /> Buscar coincidencias ({selected.length})
                  </button>
                </section>
              )}
              {activePlan && (
                <section className="panel review-panel">
                  <button
                    className="text-button back"
                    disabled={!!busy}
                    onClick={() => setActivePlanId(undefined)}
                  >
                    <ChevronLeft size={17} /> Volver a selección
                  </button>
                  <div className="section-heading">
                    <div>
                      <h2>{activePlan.name}</h2>
                      <p>
                        {activePlan.rows.length} canciones originales ·{' '}
                        {activePlan.public ? 'Visible en el perfil' : 'Oculta del perfil'}
                      </p>
                    </div>
                    <Badge tone={activePlan.state === 'complete' ? 'green' : 'amber'}>
                      {activePlan.state === 'complete'
                        ? 'Completada'
                        : activePlan.state === 'uncertain'
                        ? 'Resultado por verificar'
                        : 'Revisión y transferencia'}
                    </Badge>
                  </div>
                  <div className="review-stats">
                    <span>
                      <b>{matched(activePlan)}</b> elegidas
                    </span>
                    <span>
                      <b>{pending(activePlan)}</b> por resolver
                    </span>
                    <span>
                      <b>{activePlan.rows.filter((r) => r.status === 'missing').length}</b> no
                      encontradas
                    </span>
                    <span>
                      <b>{activePlan.rows.filter((r) => r.status === 'excluded').length}</b>{' '}
                      omitidas
                    </span>
                    <span>
                      <b>{activePlan.sent}</b> transferidas
                    </span>
                  </div>
                  {activePlan.error && (
                    <div className="notice error" role="alert">
                      {activePlan.error}
                    </div>
                  )}
                  {activePlan.spotifyUrl && safeLink(activePlan.spotifyUrl) && (
                    <a
                      className="external-button"
                      href={safeLink(activePlan.spotifyUrl)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Abrir playlist en Spotify <ExternalLink size={16} />
                    </a>
                  )}
                  {!activePlan.spotifyId &&
                    !['creating', 'uncertain', 'complete'].includes(activePlan.state) &&
                    activePlan.rows.some((r) => r.status === 'error' || r.status === 'missing') && (
                      <button
                        disabled={!!busy || !online || !spotify}
                        onClick={() => retryPending(activePlan)}
                      >
                        <RefreshCw size={16} /> Reintentar pendientes
                      </button>
                    )}
                  {activePlan.state !== 'complete' && (
                    <>
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={onlyPending}
                          onChange={(e) => setOnlyPending(e.target.checked)}
                        />{' '}
                        Mostrar solo canciones pendientes
                      </label>
                      {activePlan.rows
                        .filter((r) => !onlyPending || !['matched', 'excluded'].includes(r.status))
                        .map((row) => (
                          <div className="match-row" key={row.index}>
                            <div className="match-original">
                              <span className="track-number">{row.index + 1}</span>
                              <div>
                                <strong>{row.track.title}</strong>
                                <p>
                                  {row.track.artist} · {row.track.album} ·{' '}
                                  {duration(row.track.durationMs)}
                                </p>
                                <small>{row.reason}</small>
                              </div>
                              <Badge tone={row.status === 'matched' ? 'green' : 'amber'}>
                                {
                                  {
                                    matched: 'Elegida',
                                    review: 'Revisar versión',
                                    missing: 'No encontrada',
                                    excluded: 'Omitida',
                                    error: 'Error',
                                  }[row.status]
                                }
                              </Badge>
                            </div>
                            {row.candidates.map((c) => (
                              <label className="candidate" key={c.id}>
                                <input
                                  type="radio"
                                  name={`${activePlan.id}-${row.index}`}
                                  disabled={
                                    !!busy ||
                                    !!activePlan.spotifyId ||
                                    activePlan.state === 'uncertain' ||
                                    activePlan.state === 'creating'
                                  }
                                  checked={row.status === 'matched' && row.selected?.id === c.id}
                                  onChange={() =>
                                    run('Guardando elección', async () =>
                                      updateRow(activePlan, {
                                        ...row,
                                        status: 'matched',
                                        selected: c,
                                        reason: 'Versión elegida por ti.',
                                      }),
                                    )
                                  }
                                />
                                <span>
                                  <strong>{c.title}</strong>
                                  <small>
                                    {c.artist} · {c.album} · {duration(c.durationMs)}
                                    {c.explicit ? ' · Explícita' : ''}
                                  </small>
                                </span>
                                {safeLink(c.url) && (
                                  <a
                                    href={safeLink(c.url)}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={`Escuchar referencia de ${c.title} en Spotify`}
                                  >
                                    <ExternalLink size={16} />
                                  </a>
                                )}
                              </label>
                            ))}
                            <div className="button-row">
                              <button
                                className="small"
                                disabled={
                                  !!busy ||
                                  !online ||
                                  !spotify ||
                                  !!activePlan.spotifyId ||
                                  ['uncertain', 'creating'].includes(activePlan.state)
                                }
                                onClick={() =>
                                  run('Reintentando búsqueda', async () =>
                                    updateRow(activePlan, await retryRow(row)),
                                  )
                                }
                              >
                                <RefreshCw size={14} /> Reintentar
                              </button>
                              <button
                                className="small"
                                disabled={
                                  !!busy ||
                                  !!activePlan.spotifyId ||
                                  ['uncertain', 'creating'].includes(activePlan.state)
                                }
                                onClick={() =>
                                  run('Guardando decisión', async () =>
                                    updateRow(activePlan, {
                                      ...row,
                                      status: 'excluded',
                                      selected: undefined,
                                      reason: 'Omitida por decisión tuya.',
                                    }),
                                  )
                                }
                              >
                                Dejar fuera
                              </button>
                            </div>
                          </div>
                        ))}
                      {onlyPending && !pending(activePlan) && (
                        <div className="ready-state">
                          <CheckCircle2 />
                          <h3>Todo revisado</h3>
                          <p>Las canciones elegidas mantendrán su orden original.</p>
                        </div>
                      )}
                      <div className="transfer-footer">
                        <p>
                          {activePlan.sent
                            ? `${activePlan.sent} canciones ya enviadas. Se comprobará el destino antes de continuar.`
                            : 'No se creará nada en Spotify hasta que confirmes.'}
                        </p>
                        <button
                          className="primary"
                          disabled={
                            !!busy ||
                            !online ||
                            !spotify ||
                            pending(activePlan) > 0 ||
                            (!matched(activePlan) && !!activePlan.rows.length) ||
                            ((activePlan.state === 'uncertain' ||
                              activePlan.state === 'creating') &&
                              !activePlan.spotifyId)
                          }
                          onClick={() => createTransfer(activePlan)}
                        >
                          <ArrowRightLeft size={17} />
                          {activePlan.spotifyId
                            ? 'Verificar y reanudar'
                            : 'Crear playlist en Spotify'}
                        </button>
                      </div>
                    </>
                  )}
                  {activePlan.state === 'complete' && (
                    <div className="ready-state">
                      <CheckCircle2 />
                      <h3>Tu playlist ya tiene nuevo hogar</h3>
                      <p>
                        {activePlan.sent} canciones transferidas ·{' '}
                        {activePlan.rows.filter((r) => r.status === 'excluded').length} omitidas ·{' '}
                        {pending(activePlan)} pendientes.
                      </p>
                    </div>
                  )}
                </section>
              )}
              {plans.length > 0 && (
                <section className="panel">
                  <h2>Transferencias guardadas</h2>
                  <p>
                    Puedes cerrar la app entre etapas. Mantén la app abierta al enviar canciones.
                  </p>
                  {plans.map((p) => (
                    <div className="history-row" key={p.id}>
                      <button
                        onClick={() => {
                          setActivePlanId(p.id);
                          setOnlyPending(true);
                        }}
                      >
                        <ListMusic size={20} />
                        <span>
                          <strong>{p.name}</strong>
                          <small>
                            {p.sent} transferidas · {pending(p)} pendientes ·{' '}
                            {p.state === 'complete' ? 'Completada' : 'Abrir revisión'}
                          </small>
                        </span>
                      </button>
                      <button
                        aria-label={`Borrar historial de ${p.name}`}
                        disabled={!!busy}
                        onClick={() =>
                          setConfirm({
                            title: 'Borrar historial local',
                            text: 'Se borrarán las decisiones y el progreso local. La playlist de Spotify seguirá existiendo. Crear otra transferencia podría duplicarla.',
                            label: 'Borrar historial',
                            action: async () =>
                              run('Borrando historial', async () => {
                                await deleteTransfer(p.id);
                                if (activePlanId === p.id) setActivePlanId(undefined);
                                await refresh();
                              }),
                          })
                        }
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}

          {route.page === 'copias' && (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">UNA COPIA MÁS, TRANQUILIDAD EXTRA</p>
                  <h1>Copias de seguridad</h1>
                  <p>Un archivo tuyo, para guardar donde prefieras.</p>
                </div>
                <ShieldCheck size={36} />
              </div>
              <PublicPlaylistImport
                online={online}
                disabled={!!busy}
                onSave={(playlist) =>
                  setConfirm({
                    title: 'Guardar playlist del enlace',
                    text: `Se guardará «${playlist.name}» con ${playlist.tracks.length} canciones. Si ya tienes una copia de este enlace, será reemplazada. Las demás playlists se conservarán.`,
                    label: 'Guardar copia',
                    action: () =>
                      run('Guardando playlist', async () => {
                        await savePlaylist(playlist);
                        await refresh();
                        setNotice({
                          text: 'Playlist guardada. Ya puedes consultarla sin conexión y preparar su transferencia.',
                        });
                        go('playlists', playlist.id);
                      }),
                  })
                }
              />
              <div className="backup-grid">
                <section className="panel">
                  <span className="feature-icon">
                    <Download />
                  </span>
                  <h2>Exportar tu biblioteca</h2>
                  <p>
                    {playlists.length} playlists · {totalTracks} canciones. Sin tokens, contraseñas
                    ni audio.
                  </p>
                  <div className="format-card">
                    <span>
                      <strong>JSON</strong>
                      <small>Respaldo completo. Recomendado para restaurar.</small>
                    </span>
                    <button
                      className="primary"
                      disabled={!!busy || !playlists.length}
                      onClick={() => exportAll('json')}
                    >
                      Exportar JSON
                    </button>
                  </div>
                  <div className="format-card">
                    <span>
                      <strong>CSV</strong>
                      <small>Para hojas de cálculo o importar en esta app.</small>
                    </span>
                    <button disabled={!!busy || !playlists.length} onClick={() => exportAll('csv')}>
                      Exportar CSV
                    </button>
                  </div>
                  <p className="help">
                    La exportación conserva los datos originales de las playlists. El historial de
                    transferencias permanece en este navegador.
                  </p>
                </section>
                <section className="panel">
                  <span className="feature-icon">
                    <Upload />
                  </span>
                  <h2>Importar una copia</h2>
                  <p>
                    Restaura un JSON o CSV de Mi Música, o importa playlists desde un XML de iTunes.
                    Revisaremos el archivo antes de guardarlo. Solo se conservan datos, sin audio.
                  </p>
                  <button
                    className="upload-zone"
                    disabled={!!busy}
                    onClick={() => importRef.current?.click()}
                  >
                    <Upload size={29} />
                    <strong>Seleccionar archivo</strong>
                    <span>JSON, CSV o XML · máximo 50 MB</span>
                  </button>
                  <input
                    ref={importRef}
                    type="file"
                    accept=".json,.csv,.xml,application/json,text/csv,application/xml,text/xml"
                    hidden
                    onChange={(e) => void readImport(e.target.files?.[0])}
                  />
                  <p className="help">
                    Los CSV de otras aplicaciones deben adaptarse al esquema documentado en el
                    proyecto.
                  </p>
                  <p className="help">
                    El XML se exporta desde iTunes si tus playlists aparecen allí. La app moderna
                    Apple Music para Windows puede no ofrecer esa opción. Importar archivos no
                    requiere Apple Developer Program.
                  </p>
                  <a href="/ejemplo-itunes.xml" download>
                    Descargar XML de ejemplo (datos ficticios)
                  </a>
                </section>
              </div>
              <div className="notice">
                <HardDrive size={21} />
                <span>
                  IndexedDB vive en este navegador y en esta dirección web. Borrar datos del sitio,
                  cambiar de dominio o desinstalar puede hacer que pierdas la copia. Exporta antes
                  de hacer cambios.
                </span>
              </div>
            </>
          )}

          {route.page === 'ajustes' && (
            <>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">A TU MANERA</p>
                  <h1>Ajustes</h1>
                  <p>Conexiones oficiales y control de tus datos.</p>
                </div>
              </div>
              {connectionCards}
              <section className="panel">
                <h2>Cuentas conectadas</h2>
                <div className="setting-row">
                  <div>
                    <h3>Apple Music</h3>
                    <p>
                      {appleConfigured()
                        ? 'Primero prepara MusicKit; después autoriza en la ventana oficial de Apple.'
                        : 'La conexión automática necesita Apple Developer Program. Importar un archivo en Copias no necesita esa membresía.'}
                    </p>
                  </div>
                  <div className="button-row">
                    <button
                      disabled={!!busy || !online || !appleConfigured()}
                      onClick={appleAction}
                    >
                      {apple
                        ? 'Volver a autorizar'
                        : appleReady
                        ? 'Autorizar Apple Music'
                        : 'Preparar Apple Music'}
                    </button>
                    <button
                      disabled={!!busy || !apple}
                      onClick={() =>
                        run('Desconectando Apple Music', async () => {
                          await disconnectApple();
                          setApple(false);
                          setAppleReady(false);
                          setNotice({
                            text: 'Apple Music desconectado. Tus copias locales se conservan.',
                          });
                        })
                      }
                    >
                      Desconectar
                    </button>
                  </div>
                </div>
                <div className="setting-row">
                  <div>
                    <h3>Spotify</h3>
                    <p>
                      {spotifyConfigured()
                        ? 'Inicio de sesión oficial con PKCE. La sesión se conserva en esta pestaña.'
                        : 'Configura VITE_SPOTIFY_CLIENT_ID y la URL de retorno exacta en tu app de Spotify.'}{' '}
                      El propietario necesita Premium.
                    </p>
                  </div>
                  <div className="button-row">
                    <button
                      disabled={!!busy || !online || !spotifyConfigured()}
                      onClick={() => run('Conectando Spotify', async () => connectSpotify(false))}
                    >
                      {spotify ? 'Renovar autorización' : 'Conectar Spotify'}
                    </button>
                    <button
                      disabled={!!busy || !spotify}
                      onClick={() => {
                        disconnectSpotify();
                        setSpotify(false);
                        setNotice({
                          text: 'Sesión local de Spotify eliminada. Puedes revocar el permiso en tu cuenta de Spotify.',
                        });
                      }}
                    >
                      Desconectar
                    </button>
                  </div>
                </div>
                <div className="setting-row">
                  <div>
                    <h3>YouTube Music</h3>
                    <p>
                      {youtubeConnected()
                        ? `Conectado: ${youtubeAccount()?.title || 'tu canal'}.`
                        : youtubeConfigured()
                        ? 'Conecta Google desde Transferir → YouTube Music. Al recargar tendrás que autorizar de nuevo.'
                        : 'Configura el Client ID de Google para conectar tu canal. La guía del proyecto explica los pasos.'}
                    </p>
                  </div>
                  <div className="button-row">
                    <button
                      disabled={!!busy}
                      onClick={() => {
                        setTransferTarget('youtube');
                        go('transferir');
                      }}
                    >
                      Abrir YouTube Music
                    </button>
                    <button
                      disabled={!!busy || !youtubeConnected()}
                      onClick={() =>
                        run('Desconectando YouTube', async () => {
                          disconnectYouTube();
                          setNotice({
                            text: 'Sesión de YouTube desconectada. Tus copias y el progreso siguen guardados.',
                          });
                        })
                      }
                    >
                      Desconectar
                    </button>
                  </div>
                </div>
                <p className="help">
                  No pedimos tus contraseñas. Para revocar permisos también en el proveedor, usa la
                  gestión de apps autorizadas en tu cuenta.
                </p>
              </section>
              <section className="panel">
                <h2>Este dispositivo</h2>
                <div className="setting-row">
                  <div>
                    <h3>Conservar almacenamiento</h3>
                    <p>
                      {persistent
                        ? 'El navegador concedió almacenamiento persistente.'
                        : 'Solicita al navegador que proteja la copia frente a la limpieza automática.'}{' '}
                      {storageInfo}
                    </p>
                  </div>
                  <button
                    disabled={!!busy || persistent}
                    onClick={() =>
                      run('Solicitando almacenamiento persistente', async () => {
                        const ok = await requestPersistence();
                        setPersistent(ok);
                        setNotice({
                          text: ok
                            ? 'Almacenamiento persistente concedido. Conserva también un respaldo externo.'
                            : 'El navegador no concedió la persistencia. Puedes seguir usando y exportando tus copias.',
                        });
                      })
                    }
                  >
                    {persistent ? 'Concedido' : 'Solicitar persistencia'}
                  </button>
                </div>
                <div className="setting-row">
                  <div>
                    <h3>Instalar en tu Samsung</h3>
                    <p>
                      Abre la dirección HTTPS en Chrome. En el menú ⋮, elige “Instalar aplicación” o
                      “Añadir a pantalla de inicio”. Abre la app una vez con conexión antes de
                      usarla sin internet.
                    </p>
                  </div>
                  <Smartphone size={29} />
                </div>
              </section>
              <section className="panel danger-panel">
                <h2>Borrar datos locales</h2>
                <p>
                  Elimina las copias y el historial de transferencias de este dispositivo. No borra
                  playlists en Apple Music, Spotify ni YouTube.
                </p>
                <button
                  className="danger"
                  disabled={!!busy}
                  onClick={() =>
                    setConfirm({
                      title: '¿Borrar todas las copias locales?',
                      text: 'Se eliminarán todas las playlists y decisiones de transferencia guardadas aquí. Esta acción no se puede deshacer. Exporta primero un JSON si quieres conservarlas.',
                      label: 'Borrar todos los datos',
                      action: async () =>
                        run('Borrando datos locales', async () => {
                          await clearLocalData();
                          setActivePlanId(undefined);
                          setSelected([]);
                          await refresh();
                          setNotice({ text: 'Copias e historial locales eliminados.' });
                        }),
                    })
                  }
                >
                  <Trash2 size={17} /> Borrar datos locales
                </button>
              </section>
            </>
          )}
        </main>
        <footer>
          Mi Música <span>Solo datos de tus playlists. Sin archivos de audio.</span>
        </footer>
      </div>
      <nav className="mobile-nav" aria-label="Navegación móvil">
        {nav.map((n) => (
          <button
            key={n.id}
            className={route.page === n.id ? 'active' : ''}
            onClick={() => go(n.id)}
            aria-current={route.page === n.id ? 'page' : undefined}
          >
            <n.icon size={21} />
            <span>
              {n.id === 'copias' ? 'Copias' : n.id === 'playlists' ? 'Playlists' : n.label}
            </span>
          </button>
        ))}
      </nav>
      <dialog
        ref={modalRef}
        onCancel={() => setConfirm(undefined)}
        onClose={() => setConfirm(undefined)}
        aria-labelledby="confirm-title"
      >
        <div className="dialog-icon">
          <AlertCircle size={25} />
        </div>
        <h2 id="confirm-title">{confirm?.title}</h2>
        <p>{confirm?.text}</p>
        <div className="button-row">
          <button onClick={() => setConfirm(undefined)}>Cancelar</button>
          <button
            className="primary"
            onClick={() => {
              const action = confirm?.action;
              setConfirm(undefined);
              void action?.().catch((e) => setNotice({ text: errorText(e), error: true }));
            }}
          >
            {confirm?.label}
          </button>
        </div>
      </dialog>
    </div>
  );
}
