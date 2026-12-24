import express, { type RequestHandler, type Router } from 'express';
import { health, readiness } from '@twiggy/contracts';

export function createApp(ping: () => Promise<void>, api?: Router, webRoot?: string, mcp?: RequestHandler) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(health.parse({ status: 'ok' }));
  });

  app.get('/readyz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await ping();
    } catch {
      res.status(503).json(readiness.parse({ status: 'unavailable', database: 'unavailable' }));
      return;
    }
    res.json(readiness.parse({ status: 'ready', database: 'connected' }));
  });

  if (mcp) app.all('/mcp', mcp);
  if (api) app.use('/api', api);
  if (webRoot) app.use(express.static(webRoot));
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  return app;
}
