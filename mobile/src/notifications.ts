// Notifications du gérant (alerte quand un vendeur atteint son plafond de points).
// Elles demandent une version installée de l'application (pas Expo Go sur Android).
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { registerDevice } from './api';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

/** Demande l'autorisation et enregistre ce téléphone auprès du serveur. Ne bloque jamais l'application. */
export async function enableNotifications(): Promise<boolean> {
  try {
    if (!Device.isDevice) return false;
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('alertes', {
        name: 'Alertes',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return false;
    const projectId =
      (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ??
      Constants.easConfig?.projectId;
    if (!projectId) return false; // projet pas encore créé sur expo.dev (voir mobile/README.md)
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await registerDevice(data);
    return true;
  } catch {
    return false;
  }
}
