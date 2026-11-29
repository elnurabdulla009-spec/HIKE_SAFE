// Hidden observer entrance: tapping the "HIKE SAFE" name 3 times within 1.5 s opens Pilot mode.
// Used in the header and on the welcome screen (which has no header).
import { router } from 'expo-router';
import { useRef, type ReactNode } from 'react';
import { Pressable } from 'react-native';

export function PilotEntrance({ children }: { children: ReactNode }) {
  const taps = useRef<number[]>([]);
  function onPress() {
    const now = Date.now();
    taps.current = [...taps.current.filter((t) => now - t < 1500), now];
    if (taps.current.length >= 3) {
      taps.current = [];
      router.push('/pilot');
    }
  }
  return <Pressable onPress={onPress} accessibilityLabel="HIKE SAFE">{children}</Pressable>;
}
