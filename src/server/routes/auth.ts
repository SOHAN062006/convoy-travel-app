import { Router, type Request, type RequestHandler } from 'express';
import { serializeAuthCookie, serializeClearAuthCookie } from '../cookies.ts';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import type { AuthService } from '../services/authService.ts';
import { loginBodySchema, signupBodySchema } from '../validators.ts';
import { asyncHandler } from './asyncHandler.ts';

export interface AuthRouterDeps {
  authService: AuthService;
  requireAuth: RequestHandler;
  secureCookies?: boolean;
}

export function createAuthRouter({
  authService,
  requireAuth,
  secureCookies = false,
}: AuthRouterDeps): Router {
  const router = Router();

  function isSecureRequest(req: Request): boolean {
    if (secureCookies) return true;
    const proto = req.headers['x-forwarded-proto'];
    return Boolean(req.secure || (typeof proto === 'string' && proto.split(',')[0].trim() === 'https'));
  }

  router.post(
    '/signup',
    validate(signupBodySchema, 'body'),
    asyncHandler(async (req, res) => {
      const result = await authService.signup(req.body);
      res.setHeader('Set-Cookie', serializeAuthCookie(result.token, { secure: isSecureRequest(req) }));
      res.status(201).json(result);
    }),
  );

  router.post(
    '/login',
    validate(loginBodySchema, 'body'),
    asyncHandler(async (req, res) => {
      const result = await authService.login(req.body);
      res.setHeader('Set-Cookie', serializeAuthCookie(result.token, { secure: isSecureRequest(req) }));
      res.status(200).json(result);
    }),
  );

  router.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', serializeClearAuthCookie({ secure: isSecureRequest(req) }));
    res.status(200).json({ ok: true });
  });

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const user = await authService.getProfile(req.auth!.userId);
      res.status(200).json({ user });
    }),
  );

  return router;
}
