import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_CONFIG } from './server/config.ts';
import { ApiError, apiErrorHandler, attachRequestId } from './server/errors.ts';
import { apiV1Router } from './server/routes/apiV1.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(attachRequestId);
  app.use('/api/v1', (req: Request, res: Response, next: express.NextFunction) => {
    res.on('finish', () => {
      console.log(
        `[API_RES] request_id=${res.locals.requestId ?? '-'} ${req.method} ${req.originalUrl} -> ${res.statusCode}`
      );
    });
    next();
  });
  app.use(express.json({ limit: '128kb' }));

  // Handle malformed JSON payloads cleanly
  app.use((err: unknown, _req: Request, _res: Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      next(new ApiError(400, 'INVALID_JSON', 'Malformed JSON request body.'));
      return;
    }
    next(err);
  });

  // Mount API v1 routes
  app.use('/api/v1', apiV1Router);

  // Unknown API route handler
  app.use('/api', (_req: Request, _res: Response, next: express.NextFunction) => {
    next(new ApiError(404, 'ROUTE_NOT_FOUND', 'Requested API endpoint does not exist.'));
  });

  app.use(apiErrorHandler);

  const isProd = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(SERVER_CONFIG.port, '0.0.0.0', () => {
    console.log(
      `Campus Support server listening on http://0.0.0.0:${SERVER_CONFIG.port} (mode=${SERVER_CONFIG.assistiveMode}, env=${isProd ? 'production' : 'development'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
