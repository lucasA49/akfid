// Fiche du client scanné : ajouter des points, utiliser la récompense, ou attendre le ticket de caisse.
// Sans réseau, l'ajout est gardé sur le téléphone et envoyé plus tard.
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { ApiError, OfflineError, scan, waitForTicket, type Client, type HistoryLine, type Me } from '../api';
import { newOperation, submit } from '../queue';
import { radius, useTheme } from '../theme';
import { Banner, Button, Card } from '../ui';

type Status = { tone: 'ok' | 'err' | 'warn' | 'info'; text: string } | null;

const LABELS: Record<string, string> = {
  ajout: 'Points ajoutés',
  recompense: 'Récompense',
  correction: 'Correction',
  caisse: 'Ticket de caisse',
};

export function ClientScreen({ text, me, onBack, onQueued }: { text: string; me: Me; onBack: () => void; onQueued: () => void }) {
  const t = useTheme();
  const [client, setClient] = useState<Client | null>(null);
  const [history, setHistory] = useState<HistoryLine[]>([]);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const shop = me.commerce;
  const isCode = /^[A-Za-z0-9]{6}$/.test(text);

  async function load() {
    try {
      const data = await scan(text);
      setClient(data.client);
      setHistory(data.historique);
      setOffline(false);
    } catch (e) {
      if (e instanceof OfflineError) setOffline(true);
      else setStatus({ tone: 'err', text: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [text]);

  async function operate(type: 'ajout' | 'recompense', points?: number) {
    setBusy(true);
    setStatus(null);
    try {
      const op = newOperation({ client: client?.code ?? text, prenom: client?.prenom ?? null, type, points });
      const result = await submit(op);
      if (result.statut === 'en_file') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        setStatus({ tone: 'warn', text: 'Hors ligne : opération gardée sur le téléphone. Elle partira dès le retour du réseau.' });
        onQueued();
      } else if (result.statut === 'ok') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setClient(result.client);
        setStatus({
          tone: 'ok',
          text: type === 'recompense' ? 'Récompense utilisée. La carte du client est à jour.' : `+${points} point${points! > 1 ? 's' : ''}. La carte du client est à jour.`,
        });
        void load();
      } else {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        setStatus({ tone: 'err', text: result.message });
      }
    } catch (e) {
      setStatus({ tone: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function ticket() {
    setBusy(true);
    setStatus(null);
    try {
      const result = await waitForTicket(client?.code ?? text);
      if (result.statut === 'ajoute') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStatus({ tone: 'ok', text: `Ticket de ${(result.montant_centimes / 100).toFixed(2).replace('.', ',')} € : +${result.points} points.` });
        void load();
      } else {
        setStatus({ tone: 'info', text: 'Encaissez le client sur votre caisse : ses points arriveront tout seuls (10 minutes).' });
      }
    } catch (e) {
      setStatus({ tone: 'err', text: e instanceof OfflineError ? 'Le ticket de caisse demande du réseau.' : (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <ActivityIndicator size="large" color={t.brand} />
      </View>
    );
  }

  const unknownOffline = offline && !isCode;
  const name = client?.prenom ?? (offline ? `Carte ${text.toUpperCase()}` : '—');
  const ready = client?.recompense_disponible ?? false;

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.page}>
      <Button label="‹ Retour" onPress={onBack} style={{ alignSelf: 'flex-start' }} />
      {offline ? (
        <Banner
          tone="warn"
          text={
            unknownOffline
              ? 'Hors ligne : cette carte web ne peut pas être lue sans réseau. Utilisez la carte Wallet ou réessayez plus tard.'
              : 'Hors ligne : les points seront envoyés au retour du réseau (solde et récompense vérifiés à ce moment-là).'
          }
        />
      ) : null}
      {status ? <Banner tone={status.tone} text={status.text} /> : null}

      <View style={[styles.wallet, { backgroundColor: shop.couleur }]}>
        <Text style={[styles.walletShop, { color: shop.couleur_texte }]}>{shop.nom}</Text>
        <Text style={[styles.walletName, { color: shop.couleur_texte }]}>{name}</Text>
        <Text style={[styles.walletPoints, { color: shop.couleur_texte }]}>
          {client ? `${client.points} / ${shop.recompense.points} points` : 'Solde disponible au retour du réseau'}
        </Text>
      </View>

      {!client && !offline ? null : (
        <>
          {shop.caisse && !offline ? (
            <Card>
              <Text style={[styles.h2, { color: t.fg }]}>Ticket de caisse</Text>
              <Text style={{ color: t.muted }}>Les points sont calculés sur le montant payé à la caisse.</Text>
              <Button label="Points du ticket de caisse" kind="primary" big busy={busy} onPress={ticket} />
            </Card>
          ) : null}
          <Card>
            <Text style={[styles.h2, { color: t.fg }]}>{shop.caisse && !offline ? 'Ou ajouter à la main' : 'Ajouter des points'}</Text>
            <View style={styles.quick}>
              {[1, 2, 5, 10].map((n) => (
                <Button
                  key={n}
                  label={`+${n}`}
                  big
                  disabled={busy || unknownOffline}
                  onPress={() => void operate('ajout', n)}
                  style={{ flex: 1 }}
                  color={t.surface2}
                />
              ))}
            </View>
            {me.reste_aujourdhui !== null ? (
              <Text style={{ color: t.muted }}>Plafond du jour : encore {me.reste_aujourdhui} points (au chargement).</Text>
            ) : null}
          </Card>
          <Card>
            <Text style={[styles.h2, { color: t.fg }]}>Récompense</Text>
            <Text style={{ color: t.muted }}>
              {shop.recompense.libelle} · {shop.recompense.points} pts
            </Text>
            <Button
              label="Utiliser la récompense"
              kind={ready || offline ? 'success' : 'plain'}
              big
              disabled={busy || unknownOffline || (!offline && !ready)}
              onPress={() => void operate('recompense')}
            />
          </Card>
          {history.length > 0 ? (
            <Card>
              <Text style={[styles.h2, { color: t.fg }]}>Derniers mouvements</Text>
              {history.map((h, i) => (
                <View key={i} style={[styles.line, { borderColor: t.line }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: t.fg, fontWeight: '600' }}>{LABELS[h.type] ?? h.type}</Text>
                    <Text style={{ color: t.muted, fontSize: 13 }}>
                      {new Date(h.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                      {h.par ? ` · ${h.par}` : ''}
                      {h.note ? ` · ${h.note}` : ''}
                    </Text>
                  </View>
                  <Text style={{ color: h.points > 0 ? t.ok : t.err, fontWeight: '800', fontSize: 16 }}>
                    {h.points > 0 ? '+' : ''}
                    {h.points}
                  </Text>
                </View>
              ))}
            </Card>
          ) : null}
        </>
      )}
      {status?.tone === 'err' && !client && !offline ? <Button label="Scanner une autre carte" kind="primary" onPress={onBack} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  page: { padding: 20, paddingTop: 60, gap: 14, paddingBottom: 48 },
  wallet: { borderRadius: radius.lg, padding: 20, gap: 6 },
  walletShop: { fontSize: 14, fontWeight: '700', opacity: 0.85 },
  walletName: { fontSize: 28, fontWeight: '800' },
  walletPoints: { fontSize: 17, fontWeight: '600' },
  h2: { fontSize: 18, fontWeight: '800' },
  quick: { flexDirection: 'row', gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
});
