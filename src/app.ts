// Assemblage du site : sécurité, fichiers statiques, Apple Wallet, pages.
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ROOT } from './config.js';
import { appleRouter } from './wallet/apple.js';
import { loadSession } from './web/auth.js';
import { securityHeaders } from './web/security.js';
import { adminRoutes } from './web/routes/admin.js';
import { apiRoutes } from './web/routes/api.js';
import { webhookRoutes } from './web/routes/webhooks.js';
import { merchantRoutes } from './web/routes/merchant.js';
import { publicRoutes } from './web/routes/public.js';
import { messagePage } from './web/views/layout.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // derrière Cloudflare / l'hébergeur : la vraie adresse IP est transmise
  app.use(securityHeaders);

  app.use(express.static(path.join(ROOT, 'public'), { maxAge: '7d' }));
  app.get('/vendor/html5-qrcode.min.js', (_req, res) => {
    res.sendFile(path.join(ROOT, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js'), { maxAge: '7d' });
  });

  // Service web appelé par les iPhone (JSON, sans cookie).
  app.use('/apple', appleRouter);
  // Application mobile des commerçants (JSON, jeton) et messages signés de Stripe et des caisses.
  app.use('/api/v1', apiRoutes);
  app.use(webhookRoutes);

  app.use(express.urlencoded({ extended: false, limit: '2mb' }));
  app.use(loadSession);
  app.use(publicRoutes);
  app.use('/espace', merchantRoutes);
  app.use('/admin', adminRoutes);

  app.use((_req: Request, res: Response) => {
    res.status(404).send(messagePage({ title: 'Page introuvable', text: 'Cette page n’existe pas.' }));
  });
  app.use((error: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') {
      return void res.status(413).send(messagePage({ title: 'Trop volumineux', text: 'Le fichier envoyé est trop lourd.' }));
    }
    console.error(error);
    res.status(500).send(messagePage({ title: 'Erreur', text: 'Une erreur est survenue. Réessayez dans un instant.' }));
  });
  return app;
}
