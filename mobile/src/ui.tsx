// Petits composants réutilisés par les écrans.
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import * as Haptics from 'expo-haptics';
import { radius, useTheme } from './theme';

export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'plain' | 'success' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  big?: boolean;
  style?: ViewStyle;
  color?: string;
  textColor?: string;
}) {
  const t = useTheme();
  const kind = props.kind ?? 'plain';
  const bg =
    props.color ?? (kind === 'primary' ? t.brand : kind === 'success' ? t.ok : kind === 'danger' ? t.errSoft : t.surface2);
  const fg = props.textColor ?? (kind === 'primary' || kind === 'success' ? t.brandFg : kind === 'danger' ? t.err : t.fg);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled || props.busy }}
      disabled={props.disabled || props.busy}
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        props.onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, minHeight: props.big ? 60 : 48, opacity: props.disabled ? 0.45 : pressed ? 0.8 : 1 },
        props.style,
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.buttonText, { color: fg, fontSize: props.big ? 18 : 16 }]}>{props.label}</Text>
      )}
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.line }, style]}>{children}</View>;
}

export function Banner({ text, tone }: { text: string; tone: 'ok' | 'err' | 'warn' | 'info' }) {
  const t = useTheme();
  const bg = tone === 'ok' ? t.okSoft : tone === 'err' ? t.errSoft : tone === 'warn' ? t.warnSoft : t.surface2;
  const fg = tone === 'ok' ? t.ok : tone === 'err' ? t.err : t.fg;
  return (
    <View style={[styles.banner, { backgroundColor: bg }]} accessibilityLiveRegion="polite">
      <Text style={{ color: fg, fontSize: 15, lineHeight: 21 }}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  buttonText: { fontWeight: '700' },
  card: { borderRadius: radius.lg, padding: 16, borderWidth: StyleSheet.hairlineWidth, gap: 12 },
  banner: { borderRadius: radius.md, padding: 14 },
});
