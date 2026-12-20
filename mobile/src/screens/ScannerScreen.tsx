// Scanner : la caméra lit le QR code de la carte Wallet (ou de la carte web) du client.
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { radius, useTheme } from '../theme';
import { Button } from '../ui';

export function ScannerScreen({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const t = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [done, setDone] = useState(false);
  const [code, setCode] = useState('');

  const manual = (
    <View style={styles.manual}>
      <Text style={{ color: t.fg, fontWeight: '600' }}>Ou tapez le code de la carte (6 caractères)</Text>
      <TextInput
        style={[styles.input, { backgroundColor: t.surface, color: t.fg, borderColor: t.line }]}
        value={code}
        onChangeText={(v) => setCode(v.toUpperCase())}
        autoCapitalize="characters"
        maxLength={6}
        accessibilityLabel="Code de la carte"
      />
      <Button label="Ouvrir" kind="primary" disabled={!/^[A-Z0-9]{6}$/.test(code)} onPress={() => onResult(code)} />
      <Button label="Retour" onPress={onClose} />
    </View>
  );

  if (!permission) return <View style={{ flex: 1, backgroundColor: t.bg }} />;
  if (!permission.granted) {
    return (
      <View style={[styles.page, { backgroundColor: t.bg }]}>
        <Text style={[styles.title, { color: t.fg }]}>Autoriser la caméra</Text>
        <Text style={{ color: t.muted, fontSize: 16 }}>Elle sert seulement à lire le QR code des cartes de fidélité.</Text>
        <Button label="Autoriser" kind="primary" big onPress={() => void requestPermission()} />
        {manual}
      </View>
    );
  }
  return (
    <View style={[styles.page, { backgroundColor: t.bg }]}>
      <View style={styles.cameraBox}>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={
            done
              ? undefined
              : ({ data }) => {
                  setDone(true);
                  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                  onResult(data.trim());
                }
          }
        />
        <View style={styles.frame} pointerEvents="none" />
      </View>
      <Text style={{ color: t.muted, textAlign: 'center' }}>Visez le QR code de la carte du client.</Text>
      {manual}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 20, paddingTop: 64, gap: 14 },
  title: { fontSize: 24, fontWeight: '800' },
  cameraBox: { aspectRatio: 1, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' },
  frame: { width: '64%', aspectRatio: 1, borderWidth: 3, borderColor: '#fff', borderRadius: 18 },
  manual: { gap: 10 },
  input: { borderWidth: 1, borderRadius: radius.md, padding: 14, fontSize: 22, letterSpacing: 6, textAlign: 'center' },
});
