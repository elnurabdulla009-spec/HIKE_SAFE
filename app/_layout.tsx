import { router, Stack, usePathname, type ErrorBoundaryProps } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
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

/**
 * A clearly labelled "‹ Back" in the header (the bare arrow was easy to miss). Shown only when there is a
 * screen to go back to; screens that must not go back (the live hike) hide it themselves.
 */
function BackButton() {
  const { t } = useI18n();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.common.back}
      onPress={() => router.back()}
      hitSlop={12}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: 10, paddingVertical: 6, paddingLeft: 4, paddingRight: 10,
        borderRadius: 16, backgroundColor: pressed ? 'rgba(245,240,230,0.2)' : 'rgba(245,240,230,0.1)',
      })}
    >
      <Text style={{ color: colors.cream, fontSize: 22, lineHeight: 24, fontWeight: '700', marginTop: -2 }}>‹</Text>
      <Text style={{ color: colors.cream, fontSize: 15, fontWeight: '700' }}>{t.common.back}</Text>
    </Pressable>
  );
}

/**
 * Any unexpected error on a screen shows this instead of a blank or red screen: what happened in plain
 * words, "Try again" and "Home". Data on the phone is not touched (an active hike keeps recording).
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const { t } = useI18n();
  useEffect(() => { console.warn('[screen error]', error?.message); }, [error]);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ padding: 24, paddingTop: 72, gap: 16 }}>
      <Text style={{ fontSize: 24, fontWeight: '800', color: colors.text }}>{t.common.crashTitle}</Text>
      <Text style={{ fontSize: 16, lineHeight: 22, color: colors.text }}>{t.common.crashText}</Text>
      <Pressable accessibilityRole="button" onPress={() => { void retry(); }}
        style={{ backgroundColor: colors.forest, borderRadius: 12, paddingVertical: 14, alignItems: 'center' }}>
        <Text style={{ color: colors.cream, fontSize: 16, fontWeight: '700' }}>{t.common.tryAgain}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => router.replace('/')}
        style={{ borderWidth: 2, borderColor: colors.forest, borderRadius: 12, paddingVertical: 14, alignItems: 'center' }}>
        <Text style={{ color: colors.forest, fontSize: 16, fontWeight: '700' }}>{t.common.toHome}</Text>
      </Pressable>
      <Text style={{ fontSize: 12, color: colors.muted }}>{String(error?.message ?? '').slice(0, 300)}</Text>
    </ScrollView>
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
            // Per screen: only screens with somewhere to go back to get the button.
            headerLeft: ({ canGoBack }) => (canGoBack ? <BackButton /> : null),
            headerBackVisible: false,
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
