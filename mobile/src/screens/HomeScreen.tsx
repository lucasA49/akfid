// Accueil : bouton Scanner, recherche d'un client, état de la file hors ligne.
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { OfflineError, searchClients, type Client, type Me } from '../api';
import type { RefusedOperation } from '../queue';
import { radius, useTheme } from '../theme';
import { Banner, Button, Card } from '../ui';

export function HomeScreen(props: {
  me: Me;
  online: boolean;
  pendingCount: number;
  refusedOps: RefusedOperation[];
  onScan: () => void;
  onOpen: (text: string) => void;
  onSync: () => void;
  onDismissRefused: () => void;
  onLogout: () => void;
}) {
  const t = useTheme();
  const { me } = props;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Client[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    setError(null);
    try {
      setResults((await searchClients(query.trim())).clients);
    } catch (e) {
      setError(e instanceof OfflineError ? 'La recherche demande du réseau. Le scan, lui, marche hors ligne.' : (e as Error).message);
    }
  }

  const header = (
    <View style={styles.gap}>
      <View style={styles.top}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.shop, { color: t.fg }]} numberOfLines={1}>
            {me.commerce.nom}
          </Text>
          <Text style={{ color: t.muted }}>
            {me.personne.nom} · {me.personne.role === 'gerant' ? 'Gérant' : 'Vendeur'}
          </Text>
        </View>
        <View style={[styles.dot, { backgroundColor: props.online ? t.ok : t.err }]} accessibilityLabel={props.online ? 'En ligne' : 'Hors ligne'} />
        <Text style={{ color: t.muted }}>{props.online ? 'En ligne' : 'Hors ligne'}</Text>
      </View>

      {me.commerce.paiement_en_echec && me.personne.role === 'gerant' ? (
        <Banner tone="err" text="Le dernier paiement de l’abonnement a échoué : mettez à jour votre moyen de paiement sur le site." />
      ) : null}
      {props.pendingCount > 0 ? (
        <Card style={{ backgroundColor: t.warnSoft }}>
          <Text style={{ color: t.fg, fontWeight: '700' }}>
            {props.pendingCount} opération{props.pendingCount > 1 ? 's' : ''} en attente d’envoi
          </Text>
          <Button label="Envoyer maintenant" onPress={props.onSync} />
        </Card>
      ) : null}
      {props.refusedOps.length > 0 ? (
        <Card style={{ backgroundColor: t.errSoft }}>
          <Text style={{ color: t.err, fontWeight: '700' }}>Opérations refusées par le serveur</Text>
          {props.refusedOps.map((op) => (
            <Text key={op.id} style={{ color: t.fg }}>
              • {op.prenom ?? `Carte ${op.client.slice(0, 6)}`} ({op.type === 'ajout' ? `+${op.points}` : 'récompense'}) : {op.message}
            </Text>
          ))}
          <Button label="J’ai vu" onPress={props.onDismissRefused} />
        </Card>
      ) : null}

      <Button label="Scanner une carte" kind="primary" big onPress={props.onScan} style={{ minHeight: 72 }} />

      <View style={styles.searchRow}>
        <TextInput
          style={[styles.input, { backgroundColor: t.surface, color: t.fg, borderColor: t.line }]}
          placeholder="Prénom, code, téléphone complet…"
          placeholderTextColor={t.muted}
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={search}
          returnKeyType="search"
          accessibilityLabel="Rechercher un client"
        />
        <Button label="Chercher" onPress={search} />
      </View>
      {error ? <Banner tone="warn" text={error} /> : null}
      {results && results.length === 0 ? <Text style={{ color: t.muted }}>Aucun client trouvé.</Text> : null}
    </View>
  );

  return (
    <FlatList
      style={{ backgroundColor: t.bg }}
      contentContainerStyle={styles.page}
      data={results ?? []}
      keyExtractor={(c) => c.id}
      ListHeaderComponent={header}
      ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
      renderItem={({ item }) => (
        <Pressable
          onPress={() => props.onOpen(item.code)}
          style={({ pressed }) => [styles.row, { backgroundColor: t.surface, borderColor: t.line, opacity: pressed ? 0.7 : 1 }]}
          accessibilityRole="button"
        >
          <View style={[styles.avatar, { backgroundColor: t.surface2 }]}>
            <Text style={{ color: t.fg, fontWeight: '800' }}>{item.prenom.slice(0, 1).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.fg, fontWeight: '700', fontSize: 16 }}>{item.prenom}</Text>
            <Text style={{ color: t.muted }}>{item.code}</Text>
          </View>
          <Text style={{ color: item.recompense_disponible ? t.ok : t.fg, fontWeight: '800' }}>
            {item.recompense_disponible ? 'Prêt' : `${item.points} pts`}
          </Text>
        </Pressable>
      )}
      ListFooterComponent={<Button label="Déconnexion" kind="danger" onPress={props.onLogout} style={{ marginTop: 24 }} />}
    />
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, paddingTop: 64, paddingBottom: 48 },
  gap: { gap: 14, marginBottom: 14 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  shop: { fontSize: 24, fontWeight: '800' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  searchRow: { flexDirection: 'row', gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 14, fontSize: 16, minHeight: 48 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
