import { Router, type RequestHandler } from 'express';
import { buildIceServers, type AppConfig } from '../config.ts';

export interface VoiceRouterDeps {
  config: AppConfig;
  requireAuth: RequestHandler;
}

export function createVoiceRouter({ config, requireAuth }: VoiceRouterDeps): Router {
  const router = Router();

  // Credentials are only returned to authenticated clients over HTTPS/API,
  // never hardcoded in frontend bundles or exposed publicly.
  router.get('/ice-servers', requireAuth, (_req, res) => {
    const { iceServers, turnConfigured } = buildIceServers(config);
    res.status(200).json({
      iceServers,
      turnConfigured,
      maxParticipants: config.voiceMaxParticipants,
    });
  });

  return router;
}
