// Vérification des formulaires (tout ce qui vient du navigateur est contrôlé ici).
import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || null);

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const signupForm = z.object({
  name: text(60).min(1, { error: 'Indiquez le nom de votre commerce.' }),
  owner: text(40).min(1, { error: 'Indiquez votre prénom.' }),
  email: z.string().trim().toLowerCase().pipe(z.email({ error: 'Adresse e-mail invalide.' })),
  password: z
    .string()
    .min(10, { error: 'Le mot de passe doit faire au moins 10 caractères.' })
    .max(200, { error: 'Mot de passe trop long.' }),
});

export const loginForm = z.object({
  email: z.string().trim().toLowerCase().max(120),
  password: z.string().max(200),
});

export const staffForm = z.object({
  name: text(40).min(1, { error: 'Indiquez le prénom du vendeur.' }),
  email: z.string().trim().toLowerCase().pipe(z.email({ error: 'Adresse e-mail invalide.' })),
  password: z
    .string()
    .min(10, { error: 'Le mot de passe doit faire au moins 10 caractères.' })
    .max(200, { error: 'Mot de passe trop long.' }),
});

export const enrollForm = z
  .object({
    first_name: text(40).min(1, { error: 'Indiquez votre prénom.' }),
    phone: z
      .string()
      .trim()
      .max(25)
      .optional()
      .transform((v) => (v ?? '').replace(/[^\d+]/g, '') || null)
      .refine((v) => v === null || /^\+?\d{6,15}$/.test(v), { error: 'Numéro de téléphone invalide.' }),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(120)
      .optional()
      .transform((v) => v || null)
      .refine((v) => v === null || z.email().safeParse(v).success, { error: 'Adresse e-mail invalide.' }),
    marketing: z
      .string()
      .optional()
      .transform((v) => v === '1'),
  })
  .refine((v) => v.phone || v.email, { error: 'Indiquez votre téléphone ou votre e-mail.' });

export const pointsForm = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ajout'), delta: z.coerce.number().int().min(1).max(1000), note: optional(80) }),
  z.object({ kind: z.literal('recompense'), note: optional(80) }),
  z.object({
    kind: z.literal('correction'),
    delta: z.coerce
      .number()
      .int()
      .min(-10000)
      .max(10000)
      .refine((n) => n !== 0),
    note: optional(80),
  }),
]);

export const settingsForm = z.object({
  name: text(60).min(1),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .transform((v) => v.toLowerCase()),
  text_color: z.enum(['#ffffff', '#111827']),
  reward_points: z.coerce.number().int().min(1).max(1000),
  reward_label: text(60).min(1),
  logo_data: z.string().max(1_500_000).optional(),
  remove_logo: z.string().optional(),
  /** Vide : pas de plafond. */
  daily_cap: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? Number(v) : null))
    .refine((v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 100000)),
});

const newPassword = z
  .string()
  .min(10, { error: 'Le mot de passe doit faire au moins 10 caractères.' })
  .max(200, { error: 'Mot de passe trop long.' });

export const forgotForm = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email({ error: 'Adresse e-mail invalide.' })),
});

export const resetForm = z
  .object({ password: newPassword, confirmation: z.string().max(200) })
  .refine((v) => v.password === v.confirmation, { error: 'Les deux mots de passe ne sont pas identiques.' });

/** Code à 6 chiffres (espaces tolérés). */
export const codeForm = z.object({
  code: z
    .string()
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6}$/, { error: 'Le code fait 6 chiffres.' })),
});

/** Premier message d'erreur lisible, pour l'afficher au-dessus du formulaire. */
export const firstError = (error: z.ZodError) => error.issues[0]?.message ?? 'Formulaire invalide.';

/** Offre envoyée aux clients. */
export const campaignForm = z
  .object({
    title: text(40).min(1, { error: 'Donnez un titre à votre offre.' }),
    body: text(200).min(1, { error: 'Décrivez votre offre.' }),
    target: z.enum(['tous', 'inactifs'], { error: 'Choisissez à qui envoyer l’offre.' }),
    inactive_days: z.coerce.number().pipe(z.union([z.literal(30), z.literal(60), z.literal(90)])).optional(),
    days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(14), z.literal(30)], { error: 'Durée invalide.' })),
  })
  .transform((v) => ({ ...v, inactive_days: v.target === 'inactifs' ? (v.inactive_days ?? 60) : null }));

/** Case « je confirme » des actions définitives (suppression d'une carte). */
export const confirmForm = z.object({
  confirm: z.literal('1', { error: 'Cochez la case pour confirmer.' }),
});

/** Formule choisie sur la page Abonnement. */
export const planForm = z.object({ plan: z.enum(['starter', 'pro'], { error: 'Formule inconnue.' }) });

/** Règle de calcul des points venant de la caisse reliée. */
export const posRuleForm = z.object({
  pos_mode: z.enum(['montant', 'passage']),
  pos_euros_per_point: z.coerce.number().int().min(1).max(1000),
  pos_points_per_visit: z.coerce.number().int().min(1).max(100),
});
