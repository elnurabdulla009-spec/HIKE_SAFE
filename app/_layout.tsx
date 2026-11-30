import { router, Stack, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors } from '../src/components/ui.tsx';
import { PilotEntrance } from '../src/components/PilotEntrance.tsx';
import { api } from '../src/data/index.ts';
import { mockApi } from '../src/data/mockApi.ts';
import { logPilot } from '../src/pilot/pilotLog.ts';
import { usePilot } from '../src/pilot/usePilot.ts';
import { useI18n } from '../src/i18n/index.ts';

/** Demo only: the single way into the Simulator. Hidden from pilot participants (demo panel off). */
function SimulatorButton() {
  const pathname = usePathname();
  const pilot = usePilot();
  const { t } = useI18n();
  if (api !== mockApi || !pilot.showDemoPanel) return null;
  if (['/simulator', '/pilot', '/sign-in', '/welcome'].includes(pathname)) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.sim.title}
      onPress={() => router.push('/simulator')}
      style={({ pressed }) => ({
        marginRight: 12, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1.5,
        borderColor: 'rgba(245,240,230,0.5)', opacity: pressed ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 7,
      })}
    >
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#7fd1a0' }} />
      <Text style={{ color: colors.cream, fontWeight: '700', fontSize: 13 }}>{t.sim.title}</Text>
    </Pressable>
  );
}

/** Hidden observer entrance: tap the "HIKE SAFE" title 3 times within 1.5 s → Pilot mode. */
function HeaderTitle() {
  return (
    <PilotEntrance>
      <Text style={{ color: colors.cream, fontWeight: '700', fontSize: 18 }}>HIKE SAFE</Text>
    </PilotEntrance>
  );
}

// On a laptop browser the app is shown in a phone-sized column, so the
// prototype looks like a phone app on the projector.
export default function RootLayout() {
  const pathname = usePathname();
  useEffect(() => {
    // Pilot: log which screen the participant sees (path only, never parameters).
    if (pathname !== '/pilot') logPilot('SCREEN', { detail: pathname });
  }, [pathname]);

  return (
    <View style={{ flex: 1, backgroundColor: '#20231f', alignItems: 'center' }}>
      <View style={{ flex: 1, width: '100%', maxWidth: 430 }}>
        <Stack
          screenOptions={{
            headerTitle: () => <HeaderTitle />,
            headerRight: () => <SimulatorButton />,
            title: 'HIKE SAFE',
            headerStyle: { backgroundColor: colors.forest },
            headerTintColor: colors.cream,
            contentStyle: { backgroundColor: colors.cream },
          }}
        />
      </View>
    </View>
  );
}
