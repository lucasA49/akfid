// AKFID Caisse : l'application des commerçants (gérants et vendeurs).
// Navigation simple par état : Connexion → Accueil → Scanner → Fiche client.
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { ApiError, clearSession, loadSession, logout, me as fetchMe, OfflineError, type Me } from './src/api';
import { enableNotifications } from './src/notifications';
import { clearAll, clearRefused, flush, pending, refused, type RefusedOperation } from './src/queue';
import { ClientScreen } from './src/screens/ClientScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { ScannerScreen } from './src/screens/ScannerScreen';
import { useTheme } from './src/theme';
import { Banner } from './src/ui';

type Screen = { name: 'chargement' } | { name: 'connexion' } | { name: 'accueil' } | { name: 'scanner' } | { name: 'client'; text: string };

const ME_KEY = 'akfid.moi';

export default function App() {
  const t = useTheme();
  const [screen, setScreen] = useState<Screen>({ name: 'chargement' });
  const [me, setMe] = useState<Me | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [refusedOps, setRefusedOps] = useState<RefusedOperation[]>([]);
  const network = Network.useNetworkState();
  const online = network.isConnected !== false && network.isInternetReachable !== false;

  const refreshQueue = useCallback(async () => {
    setPendingCount((await pending()).length);
    setRefusedOps(await refused());
  }, []);

  const signOut = useCallback(async () => {
    await logout();
    await clearAll();
    await AsyncStorage.removeItem(ME_KEY);
    setMe(null);
    setScreen({ name: 'connexion' });
  }, []);

  /** Charge le profil (ou celui gardé en mémoire si le réseau manque). */
  const loadMe = useCallback(async () => {
    try {
      const data = await fetchMe();
      setMe(data);
      setBlocked(null);
      await AsyncStorage.setItem(ME_KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      if (e instanceof OfflineError) {
        const cached = await AsyncStorage.getItem(ME_KEY);
        if (cached) {
          setMe(JSON.parse(cached) as Me);
          return true;
        }
        setBlocked('Pas de connexion internet. Réessayez dès que le réseau revient.');
        return false;
      }
      if (e instanceof ApiError && e.status === 401) {
        await clearSession();
        setScreen({ name: 'connexion' });
        return false;
      }
      setBlocked((e as Error).message);
      return false;
    }
  }, []);

  const sync = useCallback(async () => {
    await flush();
    await refreshQueue();
  }, [refreshQueue]);

  // Démarrage : session gardée dans le coffre du téléphone ?
  useEffect(() => {
    void (async () => {
      await refreshQueue();
      if (!(await loadSession())) return setScreen({ name: 'connexion' });
      if (await loadMe()) setScreen({ name: 'accueil' });
      else setScreen((s) => (s.name === 'connexion' ? s : { name: 'accueil' }));
    })();
  }, [loadMe, refreshQueue]);

  // Retour du réseau, retour dans l'application, ou toutes les 30 secondes : on vide la file.
  useEffect(() => {
    if (online && me) void sync();
  }, [online, me, sync]);
  useEffect(() => {
    const timer = setInterval(() => void sync(), 30_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [sync]);

  async function afterLogin() {
    if (await loadMe()) {
      setScreen({ name: 'accueil' });
      void enableNotifications();
    }
  }

  let content;
  if (screen.name === 'chargement' || (screen.name !== 'connexion' && !me && !blocked)) {
    content = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg }}>
        <ActivityIndicator size="large" color={t.brand} />
      </View>
    );
  } else if (screen.name === 'connexion') {
    content = <LoginScreen onLoggedIn={afterLogin} />;
  } else if (!me) {
    content = (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 12, backgroundColor: t.bg }}>
        <Banner tone="err" text={blocked ?? 'Erreur'} />
      </View>
    );
  } else if (screen.name === 'scanner') {
    content = <ScannerScreen onResult={(text) => setScreen({ name: 'client', text })} onClose={() => setScreen({ name: 'accueil' })} />;
  } else if (screen.name === 'client') {
    content = (
      <ClientScreen
        text={screen.text}
        me={me}
        onBack={() => {
          setScreen({ name: 'accueil' });
          void loadMe();
        }}
        onQueued={refreshQueue}
      />
    );
  } else {
    content = (
      <HomeScreen
        me={me}
        online={online}
        pendingCount={pendingCount}
        refusedOps={refusedOps}
        onScan={() => setScreen({ name: 'scanner' })}
        onOpen={(text) => setScreen({ name: 'client', text })}
        onSync={sync}
        onDismissRefused={async () => {
          await clearRefused();
          await refreshQueue();
        }}
        onLogout={signOut}
      />
    );
  }
  return (
    <>
      {content}
      <StatusBar style="auto" />
    </>
  );
}
