// Formes des données manipulées par l'application.
export type Role = 'gerant' | 'vendeur';
export type MerchantStatus = 'essai' | 'actif' | 'suspendu';
export type PointsKind = 'ajout' | 'recompense' | 'correction';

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

export interface MerchantStats {
  customers: number;
  points_today: number;
  rewards: number;
}
