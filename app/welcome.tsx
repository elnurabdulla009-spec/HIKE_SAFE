import { router, Stack } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { LanguagePicker } from '../src/components/LanguagePicker.tsx';
import { PilotEntrance } from '../src/components/PilotEntrance.tsx';
import { Button, colors } from '../src/components/ui.tsx';
import { useI18n } from '../src/i18n/index.ts';

// First screen for someone who is not signed in: what the app does, in three steps, then sign in.
export default function Welcome() {
  const { t } = useI18n();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ flexGrow: 1 }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.hero}>
        <View style={styles.heroText}>
          <PilotEntrance><Text style={styles.brand}>HIKE SAFE</Text></PilotEntrance>
          <Text style={styles.tagline}>{t.welcome.tagline}</Text>
          <Text style={styles.intro}>{t.welcome.intro}</Text>
        </View>
        <Ridges />
      </View>

      <View style={styles.body}>
        {t.welcome.steps.map((s, i) => (
          <View key={s.title} style={styles.step}>
            <View style={styles.stepRail}>
              <View style={styles.stepDot}><Text style={styles.stepNo}>{i + 1}</Text></View>
              {i < t.welcome.steps.length - 1 && <View style={styles.stepLine} />}
            </View>
            <View style={{ flex: 1, paddingBottom: 18 }}>
              <Text style={styles.stepTitle}>{s.title}</Text>
              <Text style={styles.stepText}>{s.text}</Text>
            </View>
          </View>
        ))}

        <Button title={t.welcome.start} onPress={() => router.push('/sign-in')} />
        <LanguagePicker />
        <Text style={styles.note}>{t.welcome.note}</Text>
      </View>
    </ScrollView>
  );
}

/** Three layers of mountains fading into the page. */
function Ridges() {
  return (
    <Svg width="100%" height={86} viewBox="0 0 400 86" preserveAspectRatio="none" style={styles.ridges}>
      <Path d="M0 60 L48 30 L82 48 L130 12 L176 44 L214 26 L262 52 L306 20 L352 46 L400 30 L400 86 L0 86 Z" fill="#2c5039" />
      <Path d="M0 70 L40 52 L92 66 L140 40 L196 64 L240 50 L290 68 L338 46 L400 62 L400 86 L0 86 Z" fill="#3b6248" />
      <Path d="M0 80 L60 68 L120 78 L190 64 L250 78 L320 66 L400 76 L400 86 L0 86 Z" fill={colors.cream} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: colors.forest, paddingTop: 56 },
  heroText: { paddingHorizontal: 24, gap: 14 },
  brand: { color: colors.cream, opacity: 0.75, fontSize: 13, fontWeight: '800', letterSpacing: 3 },
  tagline: { color: colors.cream, fontSize: 38, lineHeight: 44, fontWeight: '800' },
  intro: { color: colors.cream, opacity: 0.85, fontSize: 16, lineHeight: 23 },
  ridges: { marginTop: 18 },
  body: { padding: 24, paddingTop: 12, gap: 18 },
  step: { flexDirection: 'row', gap: 14 },
  stepRail: { alignItems: 'center', width: 32 },
  stepDot: { width: 32, height: 32, borderRadius: 16, borderWidth: 2, borderColor: colors.forest, alignItems: 'center', justifyContent: 'center' },
  stepNo: { color: colors.forest, fontWeight: '800', fontSize: 14 },
  stepLine: { flex: 1, width: 2, backgroundColor: colors.border, marginTop: 4 },
  stepTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  stepText: { fontSize: 15, lineHeight: 21, color: colors.muted, marginTop: 2 },
  note: { fontSize: 13, lineHeight: 18, color: colors.muted },
});
