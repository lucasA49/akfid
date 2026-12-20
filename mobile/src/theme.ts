// Couleurs et styles communs (clair et sombre automatiques, comme le site).
import { useColorScheme } from 'react-native';

export interface Theme {
  bg: string;
  surface: string;
  surface2: string;
  fg: string;
  muted: string;
  line: string;
  brand: string;
  brandFg: string;
  ok: string;
  okSoft: string;
  err: string;
  errSoft: string;
  warnSoft: string;
}

const light: Theme = {
  bg: '#f5f6fa',
  surface: '#ffffff',
  surface2: '#f0f1f6',
  fg: '#0f172a',
  muted: '#5b6474',
  line: 'rgba(15,23,42,0.08)',
  brand: '#4f46e5',
  brandFg: '#ffffff',
  ok: '#15803d',
  okSoft: '#e7f6ec',
  err: '#b91c1c',
  errSoft: '#fdecec',
  warnSoft: '#fff4e0',
};

const dark: Theme = {
  bg: '#0b0d12',
  surface: '#151821',
  surface2: '#1d212c',
  fg: '#f1f3f9',
  muted: '#9aa3b5',
  line: 'rgba(255,255,255,0.08)',
  brand: '#818cf8',
  brandFg: '#0b0d12',
  ok: '#4ade80',
  okSoft: '#11291b',
  err: '#f87171',
  errSoft: '#2d1515',
  warnSoft: '#2b2412',
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

export const radius = { md: 14, lg: 22 };
