import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { config, assertProductionConfig } from './config/index.js';
import frocRouter from './production/frocRouter.js';
import productionRouter, { buildRobotsTxt, buildSitemapTxt, buildSitemapXml } from './production/router.js';
import { renderPrivateAppPage, renderPublicPage } from './production/publicPages.js';
import { consumeRateLimit } from './production/store.js';
import { triggerOpportunisticRetryCheck } from './production/videoRetryDaemon.js';
import { registrarClique } from './production/linksRastreados.js';

assertProductionConfig();

type RateLimitPolicy = {
  group: string;
  limit: number;
  windowMs: number;
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

function normalizedRequestId(value: unknown): string {
  const candidate = typeof value === 'string' ? value.trim() : '';
  return REQUEST_ID_PATTERN.test(candidate) ? candidate : crypto.randomUUID();
}

function requestIp(req: Request): string {
  const value = String(req.ip || req.socket.remoteAddress || 'unknown').trim();
  return value.slice(0, 200) || 'unknown';
}

function rateLimitPolicy(req: Request): RateLimitPolicy | null {
  if (req.method === 'OPTIONS') return null;
  const path = req.path.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';

  // Métricas públicas são best-effort e não podem consumir uma gravação no
  // Firestore apenas para controlar o próprio rate limit.
  if (path === '/api/portal/blog/track') return null;

  if (path.startsWith('/api/cron/')) {
    return { group: 'cron', limit: 120, windowMs: 60_000 };
  }
  if (path === '/api/auth/bootstrap-admin') {
    return { group: 'auth-bootstrap-admin', limit: 5, windowMs: 15 * 60_000 };
  }
  if (
    path === '/api/auth/sync-profile' ||
    path === '/api/auth/accept-terms' ||
    path === '/api/auth/profile'
  ) {
    return { group: 'auth-mutation', limit: 30, windowMs: 10 * 60_000 };
  }
  if (req.method === 'POST' && path.startsWith('/api/ai/')) {
    return { group: 'ai-generation', limit: 120, windowMs: 10 * 60_000 };
  }
  if (req.method === 'POST' && path === '/api/seo/analyze') {
    return { group: 'seo-analysis', limit: 20, windowMs: 10 * 60_000 };
  }
  if (
    MUTATING_METHODS.has(req.method) &&
    (path.startsWith('/api/social/') || path.startsWith('/api/support/'))
  ) {
    return { group: 'social-support-mutation', limit: 100, windowMs: 10 * 60_000 };
  }
  if (MUTATING_METHODS.has(req.method) && path.startsWith('/api/admin/')) {
    return { group: 'admin-mutation', limit: 100, windowMs: 10 * 60_000 };
  }
  if (MUTATING_METHODS.has(req.method) && path.startsWith('/api/')) {
    return { group: 'api-mutation', limit: 240, windowMs: 10 * 60_000 };
  }
  return null;
}

function contentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' https://www.googletagmanager.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    "media-src 'self' blob: https:",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com wss://*.firebaseio.com wss://generativelanguage.googleapis.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    'upgrade-insecure-requests'
  ].join('; ');
}

function sanitizeLogText(value: unknown): string {
  return String(value ?? '')
    .replace(/(authorization|access[_-]?token|refresh[_-]?token|secret|password|private[_-]?key)(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function publicErrorStatus(error: any): number {
  if (error?.code === 'CORS_DENIED') return 403;
  if (error?.type === 'entity.too.large') return 413;
  if (error?.type === 'entity.parse.failed') return 400;
  const requested = Number(error?.statusCode || error?.status);
  return Number.isSafeInteger(requested) && requested >= 400 && requested <= 599
    ? requested
    : 500;
}

function publicErrorMessage(error: any, status: number): string {
  if (error?.code === 'CORS_DENIED') return 'Origem não autorizada.';
  if (error?.type === 'entity.too.large' || status === 413) return 'Corpo da requisição excede o limite permitido.';
  if (error?.type === 'entity.parse.failed' || status === 400) return 'Corpo JSON inválido.';
  if (status === 429) return 'Muitas requisições. Aguarde antes de tentar novamente.';
  if (status === 503) return 'Serviço temporariamente indisponível.';
  if (status >= 500) return 'Erro interno do servidor.';
  return 'Requisição rejeitada.';
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Identificação, cabeçalhos e política de cache são definidos antes de qualquer resposta.
  app.use((req, res, next) => {
    const requestId = normalizedRequestId(req.headers['x-request-id']);
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');

    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', contentSecurityPolicy());
    }
    next();
  });

  app.use(cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const normalized = origin.trim().replace(/\/$/, '');
      if (!config.isProduction || config.corsOrigins.includes(normalized)) {
        return callback(null, true);
      }
      const error: any = new Error('CORS denied');
      error.code = 'CORS_DENIED';
      error.statusCode = 403;
      return callback(error);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Signature', 'X-Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'],
    maxAge: 86_400
  }));

  // Rate limiting persistente é executado antes dos parsers e das operações onerosas.
  app.use(async (req, res, next) => {
    const policy = rateLimitPolicy(req);
    if (!policy) {
      next();
      return;
    }

    try {
      const result = await consumeRateLimit({
        key: `${policy.group}:${requestIp(req)}`,
        limit: policy.limit,
        windowMs: policy.windowMs
      });
      res.setHeader('RateLimit-Limit', String(result.limit));
      res.setHeader('RateLimit-Remaining', String(result.remaining));
      res.setHeader('RateLimit-Reset', String(Math.ceil(new Date(result.resetAt).getTime() / 1000)));

      if (!result.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({
          error: 'Muitas requisições. Aguarde antes de tentar novamente.',
          requestId: res.locals.requestId
        });
        return;
      }
      next();
    } catch (error) {
      const unavailable: any = new Error('Persistent rate limiter unavailable');
      unavailable.statusCode = 503;
      unavailable.code = 'RATE_LIMIT_STORE_UNAVAILABLE';
      unavailable.cause = error;
      next(unavailable);
    }
  });

  // Parsers JSON e URL-encoded com limites explícitos para a API privada.
  app.use(express.json({
    limit: '2mb',
    strict: true
  }));
  app.use(express.urlencoded({
    extended: false,
    limit: '256kb',
    parameterLimit: 100
  }));

  app.get(['/indexnow-key.txt', '/c7f938d2f14441b8a9668d4076bcbf43.txt', /^\/([a-f0-9]{32})\.txt$/], (req, res, next) => {
    const key = config.indexNowKey || 'c7f938d2f14441b8a9668d4076bcbf43';
    const requested = req.path.replace(/^\//, '').replace(/\.txt$/, '');
    if (requested === 'indexnow-key' || requested === key) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.type('text/plain; charset=utf-8').send(key);
    }
    next();
  });

  app.get(/^\/tiktok[A-Za-z0-9_-]+\.txt$/, (req, res, next) => {
    const filename = path.basename(req.path);
    const publicPath = path.join(process.cwd(), 'public', filename);
    const distPath = path.join(process.cwd(), 'dist', filename);
    const target = fs.existsSync(publicPath) ? publicPath : fs.existsSync(distPath) ? distPath : null;
    if (target) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.type('text/plain').sendFile(target);
    }
    next();
  });

  app.get('/sitemap.xml', async (_req, res, next) => {
    try {
      res.type('application/xml').send(await buildSitemapXml());
    } catch (error) {
      next(error);
    }
  });
  app.get('/sitemap.txt', async (_req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
      res.type('text/plain').send(await buildSitemapTxt());
    } catch (error) {
      next(error);
    }
  });
  app.get('/robots.txt', (_req, res) => res.type('text/plain').send(buildRobotsTxt()));

  // Links rastreados dos posts (monetização): conta o clique e redireciona na hora para o destino.
  app.get(/^\/ir\/([A-Za-z0-9]{6,24})\/?$/, async (req, res, next) => {
    try {
      const destino = await registrarClique(String((req.params as any)[0] || ''), req.get('user-agent'));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
      if (!destino) return res.status(404).type('text/plain').send('Link não encontrado.');
      return res.redirect(302, destino);
    } catch (error) {
      next(error);
    }
  });

  // Rotas públicas legadas foram descontinuadas. APIs internas continuam protegidas separadamente.
  app.get(/^\/alma(?:\/.*)?$/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.status(404).type('text/plain').send('Página não encontrada.');
  });

  app.get(/^\/(?:empresa|company|companies|planos|creditos)\/?$/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.status(404).type('text/plain').send('Página não encontrada.');
  });

  // Shell SEO dinâmico para páginas públicas.
  app.get(
    [
      '/',
      '/vitrine',
      '/vitrine/:slug',
      '/blog',
      '/blog/:slug',
      '/termos',
      '/privacidade',
      '/cookies',
      '/exclusao-de-dados',
      '/apps-compliance'
    ],
    async (req, res, next) => {
      if (!config.isProduction) return next();
      try {
        const page = await renderPublicPage(req.path);
        res.status(page.status).type('text/html').send(page.html);
      } catch (error) {
        next(error);
      }
    }
  );

  const privateAppRoutes = [
    '/dashboard',
    '/projetos',
    '/froc-ia',
    '/autopilot',
    '/criar-conteudo',
    '/criar-imagem',
    '/criar-video',
    '/criar-artigo',
    '/seo',
    '/campanhas',
    '/calendario',
    '/redes-sociais',
    '/conteudos',
    '/analytics',
    '/perfil',
    '/configuracoes',
    '/suporte',
    '/admin'
  ];
  app.get(privateAppRoutes, (req, res, next) => {
    if (!config.isProduction) return next();
    const page = renderPrivateAppPage(req.path);
    res.status(page.status).type('text/html').send(page.html);
  });

  // Froc: conversa da tela inicial (visitante com limite de gasto; dono com as ferramentas).
  app.use('/api', frocRouter);

  app.use('/api', (req, _res, next) => {
    // Auxílio oportunista secundário restrito exclusivamente à API privada (nunca em rotas públicas ou estáticas)
    triggerOpportunisticRetryCheck({ path: req.originalUrl || req.url, method: req.method });
    next();
  }, productionRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'Endpoint Portal Vip Brasil não encontrado.',
      requestId: res.locals.requestId
    });
  });

  app.use((error: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    const status = publicErrorStatus(error);
    const requestId = String(res.locals.requestId || '');
    console.error('[Portal Vip Brasil API Error]', {
      requestId,
      status,
      code: sanitizeLogText(error?.code || error?.type || 'INTERNAL_ERROR'),
      message: sanitizeLogText(error?.message || 'Falha desconhecida')
    });
    res.status(status).json({
      error: publicErrorMessage(error, status),
      requestId
    });
  });

  return app;
}

export default createApp();
