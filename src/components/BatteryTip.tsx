// Android phones (Xiaomi, Samsung, Huawei…) may stop a background app to save battery, and then the hike is
// no longer recorded. The app cannot change that setting itself: it explains it and opens the app's settings
// page, where the hiker picks Battery → "Unrestricted". Shown only in the real Android app.
import { Linking, Platform } from 'react-native';
import { api } from '../data/index.ts';
import { mockApi } from '../data/mockApi.ts';
import { useI18n } from '../i18n/index.ts';
import { Body, Button, Card } from './ui.tsx';

export const batteryTipApplies = () => Platform.OS === 'android' && api !== mockApi;

export function BatteryTip({ lost = false }: { lost?: boolean }) {
  const { t } = useI18n();
  if (!batteryTipApplies()) return null;
  return (
    <Card tone="warn">
      <Body>{lost ? t.tracking.batteryLost : t.tracking.batteryTitle}</Body>
      <Body muted>{t.tracking.batteryText}</Body>
      <Button title={t.tracking.batteryButton} variant="secondary" onPress={() => { Linking.openSettings().catch(() => {}); }} />
    </Card>
  );
}
