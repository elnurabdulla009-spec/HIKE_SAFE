// "Hold to activate" button, used for SOS: an accidental tap in a pocket does nothing.
// Holding for `holdMs` fills the button; releasing early cancels. Completing the hold does NOT
// send anything by itself: the screen still asks for confirmation (safety rule 5).
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../i18n/index.ts';
import { colors } from './ui.tsx';

export function HoldButton({ label, holdMs = 3000, onComplete, accessibilityLabel, accessibilityHint }: {
  label: string;
  holdMs?: number;
  onComplete: () => void;
  accessibilityLabel: string;
  accessibilityHint: string;
}) {
  const { t } = useI18n();
  const progress = useRef(new Animated.Value(0)).current;
  const [holding, setHolding] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(Math.ceil(holdMs / 1000));
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTicker = () => {
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
  };
  useEffect(() => stopTicker, []);

  function pressIn() {
    setHolding(true);
    const startedAt = Date.now();
    setSecondsLeft(Math.ceil(holdMs / 1000));
    stopTicker();
    ticker.current = setInterval(() => {
      setSecondsLeft(Math.max(1, Math.ceil((holdMs - (Date.now() - startedAt)) / 1000)));
    }, 100);
    Animated.timing(progress, { toValue: 1, duration: holdMs, easing: Easing.linear, useNativeDriver: false })
      .start(({ finished }) => {
        stopTicker();
        setHolding(false);
        if (finished) {
          progress.setValue(0);
          onComplete();
        }
      });
  }

  function pressOut() {
    // Released early: stop the fill and let it drain back. Nothing is activated.
    progress.stopAnimation();
    stopTicker();
    setHolding(false);
    Animated.timing(progress, { toValue: 0, duration: 250, useNativeDriver: false }).start();
  }

  const width = progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      // Screen readers cannot "hold": their activate action skips the hold, the confirmation still follows.
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate') onComplete(); }}
      onPressIn={pressIn}
      onPressOut={pressOut}
      style={styles.button}
    >
      <Animated.View pointerEvents="none" style={[styles.fill, { width }]} />
      <View pointerEvents="none" style={styles.content}>
        <Text style={styles.title}>{holding ? t.live.sosKeep(secondsLeft) : label}</Text>
        <Text style={styles.hint}>{holding ? t.live.sosRelease : t.live.sosHold}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { borderRadius: 12, backgroundColor: colors.red, overflow: 'hidden', minHeight: 64, justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: '#6e140c' },
  content: { alignItems: 'center', paddingVertical: 10, gap: 2 },
  title: { color: colors.cream, fontSize: 18, fontWeight: '800', letterSpacing: 0.5 },
  hint: { color: colors.cream, fontSize: 13, opacity: 0.9 },
});
