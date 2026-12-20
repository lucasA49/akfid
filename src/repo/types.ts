// Formes des données manipulées par l'application.
export type Role = 'gerant' | 'vendeur';
export type MerchantStatus = 'essai' | 'actif' | 'suspendu';
export type PointsKind = 'ajout' | 'recompense' | 'correction' | 'caisse';
export type Plan = 'starter' | 'pro';
export type BillingStatus = 'aucun' | 'actif' | 'impaye' | 'annule';
export type PosProvider = 'sumup' | 'zettle' | 'square';

export interface Merchant {
  id: string;
  slug: string;
  name: string;
  color: string;
  text_color: string;
  reward_points: number;
  reward_label: string;
  has_logo: boolean;
  status: MerchantStatus;
  /** Plafond de points par vendeur et par jour (null : pas de limite). */
  daily_cap: number | null;
  created_at: Date;
  /** Abonnement Stripe (modifié seulement par les messages signés de Stripe). */
  plan: Plan | null;
  billing_status: BillingStatus;
  paid_until: Date | null;
  stripe_customer_id: string | null;
  /** Points ajoutés à partir des paiements de la caisse reliée. */
  pos_mode: 'montant' | 'passage';
  pos_euros_per_point: number;
  pos_points_per_visit: number;
}

export interface Customer {
  id: string;
  merchant_id: string;
  token: string;
  code: string;
  auth_token: string;
  first_name: string;
  phone: string | null;
  email: string | null;
  marketing_optin: boolean;
  /** Offre en cours affichée sur la carte (null : aucune). */
  campaign_id: string | null;
  points: number;
  updated_at: Date;
  created_at: Date;
}

export interface Staff {
  id: string;
  merchant_id: string;
  name: string;
  email: string;
  role: Role;
  disabled_at: Date | null;
  created_at: Date;
}

export interface HistoryEntry {
  id: string;
  delta: number;
  kind: PointsKind;
  note: string | null;
  created_at: Date;
  staff_name: string | null;
}

/** Ce que le compte connecté sait de sa propre sécurité. */
export interface StaffSecurity {
  email: string;
  email_verified: boolean;
  totp_secret: string | null;
  totp_enabled: boolean;
  totp_last_step: number | null;
}

/** Points donnés aujourd'hui par un membre de l'équipe. */
export interface StaffToday {
  staff_id: string;
  points: number;
}

export interface MerchantStats {
  customers: number;
  points_today: number;
  rewards: number;
}
