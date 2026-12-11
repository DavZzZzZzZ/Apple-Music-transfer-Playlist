import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, Link2, Save } from 'lucide-react';
import { downloadFile, exportJson } from '../lib/backup';
import { extractPublicPlaylist, type PublicPlaylistResult } from '../services/public-playlist';
import type { Playlist } from '../types';

export default function PublicPlaylistImport({
  online,
  disabled,
  onSave,
}: {
  online: boolean;
  disabled: boolean;
  onSave: (playlist: Playlist) => void;
}) {
  const [url, setUrl] = useState('');
  const [count, setCount] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<PublicPlaylistResult>();
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const reset = () => {
    setResult(undefined);
    setError('');
    setDownloaded(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (request.current || disabled) return;
    reset();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      if (!/^\d+$/.test(count))
        throw new Error('Indica el total de canciones que ves en Apple Music.');
      const next = await extractPublicPlaylist(url, Number(count), controller.signal);
      if (!controller.signal.aborted) setResult(next);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'No se pudo leer la playlist.');
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setLoading(false);
      }
    }
  };
  const download = () => {
    if (!result) return;
    try {
      const name =
        result.playlist.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 80) || 'playlist';
      downloadFile(`${name}.json`, exportJson([result.playlist]), 'application/json');
      setDownloaded(true);
    } catch {
      setError('No se pudo preparar la descarga. Inténtalo de nuevo.');
    }
  };
  return (
    <section className="panel public-import" aria-labelledby="public-import-title">
      <span className="feature-icon">
        <Link2 />
      </span>
      <h2 id="public-import-title">De enlace a JSON</h2>
      <p>
        Pega el enlace compartido de una playlist de Apple Music. Solo leemos sus datos públicos; no
        necesitas Apple Developer Program.
      </p>
      <form onSubmit={submit} className="public-import-form">
        <label htmlFor="public-playlist-url">
          Enlace de la playlist
          <input
            id="public-playlist-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            required
            placeholder="https://music.apple.com/co/playlist/…"
            maxLength={2048}
            value={url}
            disabled={loading || disabled}
            onChange={(e) => {
              setUrl(e.target.value);
              reset();
            }}
          />
        </label>
        <label htmlFor="public-playlist-count">
          Total de canciones en Apple Music
          <input
            id="public-playlist-count"
            type="number"
            inputMode="numeric"
            min="0"
            max="100000"
            step="1"
            required
            placeholder="Por ejemplo, 100"
            aria-describedby="public-count-help"
            value={count}
            disabled={loading || disabled}
            onChange={(e) => {
              setCount(e.target.value);
              reset();
            }}
          />
        </label>
        <p id="public-count-help" className="help">
          Compruébalo en tu app de Apple Music. Si la página entrega menos canciones, detendremos la
          conversión para evitar un respaldo incompleto.
        </p>
        <div className="button-row">
          <button className="primary" type="submit" disabled={loading || disabled || !online}>
            <Link2 size={17} />
            {loading ? 'Leyendo playlist…' : 'Obtener playlist'}
          </button>
          {loading && (
            <button
              type="button"
              onClick={() => {
                request.current?.abort();
                request.current = undefined;
                setLoading(false);
              }}
            >
              Cancelar
            </button>
          )}
        </div>
      </form>
      {!online && (
        <p className="help">
          Conéctate a internet para leer un enlace. Tus copias guardadas siguen disponibles.
        </p>
      )}
      {error && (
        <p className="public-import-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="public-import-result" aria-live="polite">
          <h3>{result.playlist.name}</h3>
          <p>
            <strong>{result.retrievedCount} canciones</strong> · Coincide con el total que
            indicaste.
          </p>
          {result.warnings.length > 0 && (
            <ul>
              {result.warnings.map((warning, i) => (
                <li key={i}>{warning}</li>
              ))}
            </ul>
          )}
          <p className="help">
            Primera: {result.playlist.tracks[0]?.title || 'Playlist vacía'}
            <br />
            Última: {result.playlist.tracks.at(-1)?.title || 'Playlist vacía'}
          </p>
          <div className="button-row">
            <button className="primary" type="button" onClick={download}>
              <Download size={17} />
              Descargar JSON
            </button>
            <button type="button" disabled={disabled} onClick={() => onSave(result.playlist)}>
              <Save size={17} />
              Guardar en Mis playlists
            </button>
            <a href={result.sourceUrl} target="_blank" rel="noreferrer">
              Ver en Apple Music
            </a>
          </div>
          {downloaded && (
            <p role="status">
              JSON preparado. Guárdalo para conservar una copia fuera del navegador.
            </p>
          )}
        </div>
      )}
      <p className="help">
        Funciona con playlists accesibles sin iniciar sesión. Apple puede cambiar o limitar la
        página pública. No se descarga audio y esta lectura no conecta tu cuenta.
      </p>
    </section>
  );
}
