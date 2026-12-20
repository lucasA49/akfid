// Messages envoyés par Stripe (abonnements) et par les caisses (paiements).
// Ils arrivent sans session : chacun est vérifié par sa signature AVANT toute lecture,
// et seules les fonctions dédiées de la base retrouvent le commerce concerné.
import express from 'express';
import { config } from '../../config.js';
import { handleStripeEvent, verifyStripeSignature, type StripeEvent } from '../../services/billing.js';
import { handleSquareEvent, handleZettleMessage, verifySquareSignature } from '../../services/pos.js';

export const webhookRoutes = express.Router();
// Le message brut est indispensable pour vérifier la signature (seulement sur ces adresses).
const rawBody = express.raw({ type: '*/*', limit: '1mb' });

const raw = (body: unknown) => (Buffer.isBuffer(body) ? body : Buffer.alloc(0));

webhookRoutes.post('/stripe/webhook', rawBody, async (req, res) => {
  const body = raw(req.body);
  if (!config.stripe.enabled || !verifyStripeSignature(body, req.get('stripe-signature'), config.stripe.webhookSecret)) {
    return void res.status(400).json({ ok: false });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(body.toString('utf8')) as StripeEvent;
  } catch {
    return void res.status(400).json({ ok: false });
  }
  await handleStripeEvent(event);
  res.json({ ok: true });
});

webhookRoutes.post('/caisse/webhook/square', rawBody, async (req, res) => {
  const body = raw(req.body);
  if (!config.pos.square.enabled || !verifySquareSignature(body, req.get('x-square-hmacsha256-signature'))) {
    return void res.sendStatus(403);
  }
  try {
    await handleSquareEvent(JSON.parse(body.toString('utf8')));
  } catch (error) {
    console.error('[Square]', (error as Error).message);
  }
  res.sendStatus(200);
});

webhookRoutes.post('/caisse/webhook/zettle', rawBody, async (req, res) => {
  if (!config.pos.zettle.enabled) return void res.sendStatus(404);
  const result = await handleZettleMessage(raw(req.body), req.get('x-izettle-signature')).catch((error: Error) => {
    console.error('[Zettle]', error.message);
    return 'ok' as const;
  });
  res.sendStatus(result === 'ok' ? 200 : 403);
});
