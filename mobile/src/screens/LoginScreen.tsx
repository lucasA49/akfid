// Connexion : e-mail et mot de passe du compte AKFID (gérant ou vendeur), puis le code à 6 chiffres
// si la double vérification est activée.
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, OfflineError, login, serverUrl, setServer } from '../api';
import { radius, useTheme } from '../theme';
import { Banner, Button } from '../ui';

export function LoginScreen({ onLoggedIn }: { onLoggedIn: () => void }) {
  const t = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [server, setServerField] = useState(serverUrl());

  const input = [styles.input, { backgroundColor: t.surface, color: t.fg, borderColor: t.line }];

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (advanced) await setServer(server);
      await login(email.trim(), password, needCode ? code : undefined);
      onLoggedIn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'code_requis') {
        setNeedCode(true);
        setError(null);
      } else {
        setError(e instanceof OfflineError ? 'Pas de connexion internet : la première connexion demande du réseau.' : (e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={[styles.logo, { backgroundColor: t.brand }]}>
          <Text style={{ color: t.brandFg, fontSize: 30, fontWeight: '800' }}>A</Text>
        </View>
        <Text style={[styles.title, { color: t.fg }]}>AKFID Caisse</Text>
        <Text style={[styles.sub, { color: t.muted }]}>Scannez les cartes de vos clients, même sans réseau.</Text>
        {error ? <Banner tone="err" text={error} /> : null}
        {needCode ? (
          <>
            <Text style={[styles.label, { color: t.fg }]}>Code à 6 chiffres de votre application d’authentification</Text>
            <TextInput
              style={[input, styles.code]}
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              maxLength={7}
              autoFocus
              textContentType="oneTimeCode"
              accessibilityLabel="Code à 6 chiffres"
            />
          </>
        ) : (
          <>
            <Text style={[styles.label, { color: t.fg }]}>E-mail</Text>
            <TextInput
              style={input}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="username"
              accessibilityLabel="E-mail"
            />
            <Text style={[styles.label, { color: t.fg }]}>Mot de passe</Text>
            <TextInput
              style={input}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              accessibilityLabel="Mot de passe"
            />
          </>
        )}
        <Button label={needCode ? 'Valider le code' : 'Se connecter'} kind="primary" big busy={busy} onPress={submit} />
        <Pressable onPress={() => setAdvanced(!advanced)} style={styles.link} accessibilityRole="button">
          <Text style={{ color: t.muted }}>{advanced ? 'Masquer les réglages' : 'Réglages avancés'}</Text>
        </Pressable>
        {advanced ? (
          <>
            <Text style={[styles.label, { color: t.fg }]}>Adresse du serveur</Text>
            <TextInput style={input} value={server} onChangeText={setServerField} autoCapitalize="none" keyboardType="url" />
          </>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 24, paddingTop: 80, gap: 10 },
  logo: { width: 64, height: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  title: { fontSize: 28, fontWeight: '800', textAlign: 'center', marginTop: 12 },
  sub: { fontSize: 16, textAlign: 'center', marginBottom: 16 },
  label: { fontSize: 15, fontWeight: '600', marginTop: 6 },
  input: { borderWidth: 1, borderRadius: radius.md, padding: 14, fontSize: 17 },
  code: { fontSize: 28, letterSpacing: 8, textAlign: 'center' },
  link: { alignSelf: 'center', padding: 12 },
});
