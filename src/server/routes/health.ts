import { Router } from 'express';

export function createHealthRouter(): Router {
  const router = Router();

  // Lightweight liveness probe — intentionally avoids hitting the database on every poll
  // and never exposes environment variables, SQL status, or host details.
  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  return router;
}
