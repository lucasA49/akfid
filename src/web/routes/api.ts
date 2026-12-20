// API de l'application mobile des commerçants (JSON). Connexion par jeton (« Bearer ») au lieu
// du cookie : pas de risque CSRF. Le jeton est une session comme celle du site (révocable, 30 jours),
// et chaque requête reste enfermée dans le commerce de la personne connectée (withTenant).
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { withTenant } from '../../db/index.js';
import { customerHistory, getCustomerByCode, getCustomerByToken, InsufficientPointsError, listCustomers } from '../../repo/customers.js';
import { getMerchant, pointsGivenToday } from '../../repo/merchants.js';
import { audit, checkCredentials, createSession, deleteSession, findSession, staffSecurity, useTotpStep } from '../../repo/staff.js';
import type { Customer, Merchant, Role } from '../../repo/types.js';
import type { Tx } from '../../db/index.js';
import { isExpoToken, notifyManagers } from '../../lib/push.js';
import { reset, tooMany } from '../../lib/rate-limit.js';
import { verifyTotp } from '../../lib/totp.js';
import { access, hasPro } from '../../services/billing.js';
import { changePointsInTx, DailyCapError, propagate } from '../../services/points.js';
import { hasConnection, waitForTicket } from '../../services/pos.js';

export const apiRoutes = express.Router();
apiRoutes.use(express.json({ limit: '32kb' }));
apiRoutes.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

interface ApiUser {
  merchantId: string;
  staffId: string;
  role: Role;
  name: string;
  tokenHash: string;
  merchant: Merchant;
}

declare module 'express-serve-static-core' {
  interface Request {
    api?: ApiUser;
  }
}

const fail = (res: Response, status: number, erreur: string, message: string, extra: Record<string, unknown> = {}) =>
  void res.status(status).json({ erreur, message, ...extra });

// ---------- Connexion ----------

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().max(120),
  password: z.string().max(200),
  code: z
    .string()
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6}$/))
    .optional(),
});

apiRoutes.post('/connexion', async (req, res) => {
  const body = loginSchema.safeParse(req.body ?? {});
  if (!body.success) return fail(res, 400, 'invalide', 'E-mail ou mot de passe manquant.');
  const { email, password, code } = body.data;
  const key = `api-login|${req.ip}|${email}`;
  if (tooMany(key, 10, 15 * 60_000) || tooMany(`login-ip|${req.ip}`, 50, 15 * 60_000)) {
    return fail(res, 429, 'trop_d_essais', 'Trop d’essais. Réessayez dans 15 minutes.');
  }
  const account = await checkCredentials(email, password);
  if (!account) return fail(res, 401, 'identifiants', 'E-mail ou mot de passe incorrect.');

  const { merchant, me } = await withTenant(account.merchantId, async (tx) => ({
    merchant: await getMerchant(tx),
    me: await staffSecurity(tx, account.staffId),
  }));
  if (merchant.status === 'suspendu') return fail(res, 403, 'suspendu', 'L’espace de ce commerce est suspendu.');
  if (!me?.totp_enabled && config.gerantTwoFactorRequired && account.role === 'gerant') {
    return fail(res, 403, 'double_verification', 'Activez d’abord la double vérification sur le site, dans « Mon compte ».');
  }
  if (me?.totp_enabled) {
    // Mot de passe correct : il faut aussi le code à 6 chiffres.
    if (!code) return fail(res, 401, 'code_requis', 'Tapez le code à 6 chiffres de votre application d’authentification.');
    if (tooMany(`api-code|${account.staffId}`, 5, 10 * 60_000)) {
      return fail(res, 429, 'trop_d_essais', 'Trop de codes incorrects. Réessayez dans 10 minutes.');
    }
    const ok = await withTenant(account.merchantId, async (tx) => {
      const step = me.totp_secret ? verifyTotp(me.totp_secret, code, me.totp_last_step) : null;
      return step !== null && (await useTotpStep(tx, account.staffId, step));
    });
    if (!ok) return fail(res, 401, 'code_incorrect', 'Code incorrect. Vérifiez l’heure de votre téléphone.');
  }
  reset(key);
  const { token } = await withTenant(account.merchantId, async (tx) => {
    await tx.query('delete from sessions where expires_at < now()');
    const session = await createSession(tx, {
      ...account,
      userAgent: req.get('user-agent'),
      days: config.sessionDays,
      client: 'app',
    });
    await audit(tx, { ...account, action: 'connexion', details: { application: true }, ip: req.ip });
    return session;
  });
  res.json({ token, expire_dans_jours: config.sessionDays });
});

// ---------- Toutes les autres adresses exigent un jeton valide ----------

async function requireToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const session = token && token.length < 100 ? await findSession(token) : null;
  if (!session) return fail(res, 401, 'session', 'Session expirée : reconnectez-vous.');
  const { merchant, me } = await withTenant(session.merchantId, async (tx) => ({
    merchant: await getMerchant(tx),
    me: await staffSecurity(tx, session.staffId),
  }));
  if (!me) return fail(res, 401, 'session', 'Session expirée : reconnectez-vous.');
  if (merchant.status === 'suspendu') return fail(res, 403, 'suspendu', 'L’espace de ce commerce est suspendu.');
  if (config.gerantTwoFactorRequired && session.role === 'gerant' && !me.totp_enabled) {
    return fail(res, 403, 'double_verification', 'Activez d’abord la double vérification sur le site.');
  }
  if (!access(merchant).ok) {
    return fail(res, 402, 'abonnement', session.role === 'gerant'
      ? 'Votre abonnement est à renouveler : rendez-vous sur le site, page Abonnement.'
      : 'L’abonnement du commerce est à renouveler : prévenez le gérant.');
  }
  req.api = { ...session, merchant };
  next();
}

apiRoutes.use(requireToken);
const user = (req: Request) => req.api!;

apiRoutes.post('/deconnexion', async (req, res) => {
  const { merchantId, tokenHash } = user(req);
  // Les notifications de ce téléphone disparaissent avec la session.
  await withTenant(merchantId, (tx) => deleteSession(tx, tokenHash));
  res.json({ ok: true });
});

// ---------- Moi et mon commerce ----------

async function remainingToday(tx: Tx, u: ApiUser): Promise<number | null> {
  if (u.role !== 'vendeur' || u.merchant.daily_cap === null) return null;
  return Math.max(0, u.merchant.daily_cap - (await pointsGivenToday(tx, u.staffId)));
}

apiRoutes.get('/moi', async (req, res) => {
  const u = user(req);
  const m = u.merchant;
  const data = await withTenant(u.merchantId, async (tx) => ({
    remaining: await remainingToday(tx, u),
    pos: hasPro(m) && (await hasConnection(tx)),
  }));
  const acc = access(m);
  res.json({
    personne: { nom: u.name, role: u.role },
    commerce: {
      nom: m.name,
      couleur: m.color,
      couleur_texte: m.text_color,
      logo: m.has_logo ? `${config.baseUrl}/logo/${m.slug}.png` : null,
      recompense: { points: m.reward_points, libelle: m.reward_label },
      plafond_du_jour: m.daily_cap,
      caisse: data.pos,
      essai_jours_restants: acc.trialDaysLeft,
      paiement_en_echec: acc.unpaid,
    },
    reste_aujourdhui: data.remaining,
  });
});

// ---------- Clients ----------

/** Ce que l'application reçoit d'un client : le strict nécessaire (ni téléphone, ni e-mail). */
const customerJson = (c: Customer, m: Merchant) => ({
  id: c.id,
  code: c.code,
  prenom: c.first_name,
  points: c.points,
  recompense_disponible: c.points >= m.reward_points,
});

/** Texte lu par la caméra : le code de la carte Wallet (6 caractères) ou le lien de la carte web. */
async function resolveCustomer(tx: Tx, text: string): Promise<Customer | undefined> {
  const value = text.trim();
  if (/^[A-Za-z0-9]{6}$/.test(value)) return getCustomerByCode(tx, value);
  const token = /\/carte\/([A-Za-z0-9_-]{10,60})(?:[/?#]|$)/.exec(value)?.[1];
  return token ? getCustomerByToken(tx, token) : undefined;
}

apiRoutes.get('/clients', async (req, res) => {
  const u = user(req);
  const q = String(req.query.q ?? '').trim().slice(0, 80);
  const list = await withTenant(u.merchantId, (tx) => listCustomers(tx, q));
  res.json({ clients: list.map((c) => customerJson(c, u.merchant)) });
});

apiRoutes.get('/clients/scan', async (req, res) => {
  const u = user(req);
  const text = String(req.query.texte ?? '').slice(0, 300);
  const found = await withTenant(u.merchantId, async (tx) => {
    const customer = await resolveCustomer(tx, text);
    return customer ? { customer, history: await customerHistory(tx, customer.id, 5) } : null;
  });
  if (!found) return fail(res, 404, 'client_introuvable', 'Carte inconnue dans votre commerce.');
  res.json({
    client: customerJson(found.customer, u.merchant),
    historique: found.history.map((h) => ({ points: h.delta, type: h.kind, note: h.note, date: h.created_at, par: h.staff_name })),
  });
});

// ---------- Opérations (ajout de points, récompense), y compris celles faites hors ligne ----------

/** Une opération faite hors ligne plus vieille que ça est refusée (évite qu'une vieille file ressorte). */
const OFFLINE_MAX_HOURS = 72;

const operationSchema = z.object({
  id: z.uuid(),
  client: z.string().trim().min(1).max(300),
  type: z.enum(['ajout', 'recompense']),
  points: z.number().int().min(1).max(1000).optional(),
  note: z.string().trim().max(80).optional(),
  fait_le: z.iso.datetime({ offset: true }).optional(),
});

type OperationResult =
  | { statut: 'ok'; client: ReturnType<typeof customerJson>; points: number }
  | { statut: 'refuse'; raison: string; message: string; reste?: number };

apiRoutes.post('/operations', async (req, res) => {
  const u = user(req);
  const parsed = operationSchema.safeParse(req.body ?? {});
  if (!parsed.success || (parsed.data.type === 'ajout' && !parsed.data.points)) {
    return fail(res, 400, 'invalide', 'Opération invalide.');
  }
  if (tooMany(`api-op|${u.staffId}`, 120, 60_000)) return fail(res, 429, 'trop_d_essais', 'Trop d’opérations d’un coup.');
  const op = parsed.data;
  const now = Date.now();
  const doneAt = op.fait_le ? Math.min(new Date(op.fait_le).getTime(), now) : now;
  const offline = now - doneAt > 2 * 60_000;

  let toPropagate: Awaited<ReturnType<typeof changePointsInTx>> | null = null;
  let capHit = false;
  const result = await withTenant(u.merchantId, async (tx): Promise<OperationResult & { deja?: boolean }> => {
    // Déjà reçue (le téléphone renvoie sa file après une coupure) : même réponse, rien n'est refait.
    const claimed = await tx.query(
      `insert into app_operations (merchant_id, id, staff_id, scanned_at) values ($1, $2, $3, $4)
       on conflict do nothing returning id`,
      [u.merchantId, op.id, u.staffId, new Date(doneAt)],
    );
    if (claimed.length === 0) {
      const [stored] = await tx.query<{ result: OperationResult | null }>('select result from app_operations where id = $1', [op.id]);
      return { ...(stored?.result ?? { statut: 'refuse', raison: 'en_cours', message: 'Opération en cours.' }), deja: true };
    }
    const refuse = async (raison: string, message: string, extra: { reste?: number } = {}) => {
      const r: OperationResult = { statut: 'refuse', raison, message, ...extra };
      await tx.query('update app_operations set result = $2 where id = $1', [op.id, JSON.stringify(r)]);
      return r;
    };
    if (now - doneAt > OFFLINE_MAX_HOURS * 3_600_000) {
      return refuse('trop_ancien', `Opération de plus de ${OFFLINE_MAX_HOURS} heures : refaites-la.`);
    }
    const customer = await resolveCustomer(tx, op.client);
    if (!customer) return refuse('client_introuvable', 'Carte inconnue dans votre commerce.');
    const delta = op.type === 'recompense' ? -u.merchant.reward_points : op.points!;
    const note = [op.note, offline ? 'hors ligne' : null].filter(Boolean).join(' · ') || null;
    try {
      toPropagate = await changePointsInTx(tx, {
        merchantId: u.merchantId,
        staffId: u.staffId,
        role: u.role,
        customerId: customer.id,
        delta,
        kind: op.type,
        note,
      });
    } catch (error) {
      if (error instanceof InsufficientPointsError) {
        return refuse('solde', `${customer.first_name} n’a pas assez de points pour la récompense.`);
      }
      if (error instanceof DailyCapError) {
        capHit = true;
        await audit(tx, {
          merchantId: u.merchantId,
          staffId: u.staffId,
          action: 'points.plafond',
          details: { demande: delta, reste: error.remaining, application: true },
          ip: req.ip,
        });
        return refuse('plafond', 'Plafond de points du jour atteint. Demandez au gérant.', { reste: error.remaining });
      }
      throw error;
    }
    const r: OperationResult = { statut: 'ok', client: customerJson(toPropagate.customer, u.merchant), points: delta };
    await tx.query('update app_operations set result = $2 where id = $1', [op.id, JSON.stringify(r)]);
    return r;
  });

  if (toPropagate) {
    const done = toPropagate as Awaited<ReturnType<typeof changePointsInTx>>;
    propagate(done.merchant, done.customer, done.offer);
  }
  if (capHit) {
    void notifyManagers(u.merchantId, { title: 'Plafond atteint', body: `${u.name} a atteint son plafond de points du jour.` });
  }
  res.json(result);
});

// ---------- Caisse reliée : points selon le ticket ----------

apiRoutes.post('/caisse', async (req, res) => {
  const u = user(req);
  const text = String(req.body?.client ?? '').slice(0, 300);
  const customer = await withTenant(u.merchantId, async (tx) =>
    hasPro(u.merchant) && (await hasConnection(tx)) ? ((await resolveCustomer(tx, text)) ?? null) : undefined,
  );
  if (customer === undefined) return fail(res, 409, 'pas_de_caisse', 'Aucune caisse reliée à votre commerce.');
  if (customer === null) return fail(res, 404, 'client_introuvable', 'Carte inconnue dans votre commerce.');
  const result = await waitForTicket(u.merchantId, u.staffId, customer.id);
  res.json(result.matched ? { statut: 'ajoute', points: result.points, montant_centimes: result.amountCents } : { statut: 'en_attente', minutes: 10 });
});

// ---------- Notifications ----------

apiRoutes.post('/appareils', async (req, res) => {
  const u = user(req);
  const token = String(req.body?.jeton ?? '');
  if (!isExpoToken(token)) return fail(res, 400, 'invalide', 'Jeton de notification invalide.');
  await withTenant(u.merchantId, (tx) =>
    tx.query(
      `insert into push_devices (token, merchant_id, staff_id, session) values ($1, $2, $3, $4)
       on conflict (merchant_id, token) do update set staff_id = excluded.staff_id, session = excluded.session`,
      [token, u.merchantId, u.staffId, u.tokenHash],
    ),
  );
  res.json({ ok: true });
});

apiRoutes.use((_req, res) => fail(res, 404, 'introuvable', 'Adresse inconnue.'));

// Erreurs (JSON mal formé, panne) : toujours une réponse JSON lisible par l'application.
apiRoutes.use((error: Error & { type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return fail(res, 400, 'invalide', 'Requête invalide.');
  }
  console.error(error);
  fail(res, 500, 'erreur', 'Une erreur est survenue. Réessayez dans un instant.');
});
