import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { health, readiness } from '@twiggy/contracts';

async function checkConnection() {
  const [server, database] = await Promise.allSettled([
    fetch('/healthz').then(async r => r.ok && health.parse(await r.json()).status === 'ok'),
    fetch('/readyz').then(async r => r.ok && readiness.parse(await r.json()).status === 'ready'),
  ]);
  return {
    server: server.status === 'fulfilled' && server.value,
    database: database.status === 'fulfilled' && database.value,
  };
}

export function Status() {
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, refetch, isFetching } = useQuery({
    queryKey: ['connection'], queryFn: checkConnection, refetchInterval: 30_000,
  });
  const online = data?.server && data.database;
  return (
    <>
      <button className="status" data-online={online} onClick={() => dialog.current?.showModal()}>
        <span className="dot" />
        {!data ? 'Checking' : online ? 'System online' : 'Check connection'}
        <span aria-hidden="true">⌄</span>
      </button>
      <dialog ref={dialog} aria-labelledby="connection-title">
        <button className="close" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
        <h2 id="connection-title">System status</h2>
        <div aria-live="polite">
          <p className="row">API server <strong>{data?.server ? 'Online' : 'Unavailable'}</strong></p>
          <p className="row">PostgreSQL <strong>{data?.database ? 'Connected' : 'Unavailable'}</strong></p>
        </div>
        <button className="primary" disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? 'Checking…' : 'Check again'}
        </button>
      </dialog>
    </>
  );
}
