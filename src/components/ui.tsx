// Shared building blocks for HIKE SAFE screens: colors, buttons, inputs.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { logPilot } from '../pilot/pilotLog.ts';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type ScrollViewProps, type TextInputProps,
} from 'react-native';

export const colors = {
  cream: '#f5f0e6',
  card: '#fbf8f1',
  border: '#d8cfbc',
  forest: '#1f3d2b',
  text: '#1f3d2b',
  muted: '#5c6157',
  orange: '#b3591c',
  red: '#a3261b',
  amber: '#8a5a00',
  green: '#2e6b3f',
};

/**
 * A map inside a scrolling screen: while a finger is on the map, the screen must not scroll, or every
 * vertical drag moves the page instead of the map (Android). The map calls `lock(true)` on touch
 * and `lock(false)` when the finger lifts; a timer unlocks anyway if the "lift" never arrives.
 */
const ScrollLock = createContext<(locked: boolean) => void>(() => {});
export const useScrollLock = () => useContext(ScrollLock);

export function LockableScrollView({ children, ...props }: ScrollViewProps & { children: ReactNode }) {
  const [locked, setLocked] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lock = useCallback((on: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setLocked(on);
    if (on) timer.current = setTimeout(() => setLocked(false), 2500);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <ScrollLock.Provider value={lock}>
      {/* "handled": a tap on a button while the keyboard is open presses the button (not only hides the keyboard). */}
      <ScrollView keyboardShouldPersistTaps="handled" {...props} scrollEnabled={!locked}>
        {children}
      </ScrollView>
    </ScrollLock.Provider>
  );
}

export function Screen({ children }: { children: ReactNode }) {
  return (
    <LockableScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={styles.screen}>
      {children}
    </LockableScrollView>
  );
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && { color: colors.muted }]}>{children}</Text>;
}

export function Card({ children, tone }: { children: ReactNode; tone?: 'warn' | 'danger' | 'ok' }) {
  const border = tone === 'danger' ? colors.red : tone === 'warn' ? colors.amber : tone === 'ok' ? colors.green : colors.border;
  return <View style={[styles.card, { borderColor: border }]}>{children}</View>;
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, ...rest } = props;
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor="#9a9a8e" style={styles.input} {...rest} />
    </View>
  );
}

type Variant = 'primary' | 'secondary' | 'danger';

export function Button({ title, onPress, variant = 'primary', busy, disabled }: {
  title: string;
  onPress: () => void;
  variant?: Variant;
  busy?: boolean;
  disabled?: boolean;
}) {
  const bg = variant === 'primary' ? colors.forest : variant === 'danger' ? colors.red : 'transparent';
  const fg = variant === 'secondary' ? colors.forest : colors.cream;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
        variant === 'secondary' && { borderWidth: 2, borderColor: colors.forest },
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

/** A row of small instrument-like tiles: LABEL / big value / note. */
export function FactTiles({ items }: { items: { label: string; value: string; note?: string }[] }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {items.map((x) => (
        <View key={x.label} style={styles.tile}>
          <Text style={styles.tileLabel}>{x.label.toUpperCase()}</Text>
          <Text style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>{x.value}</Text>
          {x.note ? <Text style={styles.tileNote} numberOfLines={1}>{x.note}</Text> : null}
        </View>
      ))}
    </View>
  );
}

const DIFFICULTY_COLOR = { EASY: '#2e6b3f', MODERATE: '#8a5a00', HARD: '#a3261b' } as const;

export function DifficultyBadge({ level, text }: { level: keyof typeof DIFFICULTY_COLOR; text: string }) {
  return (
    <View style={{ backgroundColor: DIFFICULTY_COLOR[level], borderRadius: 12, paddingVertical: 4, paddingHorizontal: 10 }}>
      <Text style={{ color: colors.cream, fontSize: 12, fontWeight: '800', letterSpacing: 0.6 }}>{text.toUpperCase()}</Text>
    </View>
  );
}

/** One status line with a coloured mark: ✓ green when fine, ! amber when something is missing. */
export function StatusLine({ ok, text }: { ok: boolean; text: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
      <View style={{
        width: 20, height: 20, borderRadius: 10, marginTop: 1, alignItems: 'center', justifyContent: 'center',
        backgroundColor: ok ? colors.green : colors.amber,
      }}>
        <Text style={{ color: colors.cream, fontSize: 12, fontWeight: '900' }}>{ok ? '✓' : '!'}</Text>
      </View>
      <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: ok ? colors.green : colors.amber, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  // Pilot: every error a participant SEES is logged (scrubbed, only while a session runs).
  useEffect(() => { if (message) logPilot('ERROR', { detail: message }); }, [message]);
  if (!message) return null;
  return <Text style={styles.error}>{message}</Text>;
}

export function Chip({ label, selected, onPress, accessibilityLabel, disabled }: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  /** When the same label appears in several rows (e.g. "1 h"), say which row. */
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      style={[styles.chip, selected && { backgroundColor: colors.forest, borderColor: colors.forest }, disabled && { opacity: 0.4 }]}
    >
      <Text style={{ color: selected ? colors.cream : colors.forest, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 20, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', color: colors.text },
  body: { fontSize: 16, lineHeight: 22, color: colors.text },
  card: { backgroundColor: colors.card, borderWidth: 2, borderRadius: 14, padding: 16, gap: 8 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text },
  input: {
    borderWidth: 2, borderColor: colors.border, borderRadius: 10, padding: 12,
    fontSize: 16, color: colors.text, backgroundColor: colors.card,
  },
  button: { borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonText: { fontSize: 16, fontWeight: '700' },
  error: { color: colors.red, fontSize: 15, fontWeight: '600' },
  tile: {
    flexGrow: 1, flexBasis: '46%', backgroundColor: colors.cream, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12,
    borderWidth: 1, borderColor: colors.border, gap: 2,
  },
  tileLabel: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.9, color: colors.muted },
  tileValue: { fontSize: 20, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  tileNote: { fontSize: 12, color: colors.muted },
  chip: { borderWidth: 2, borderColor: colors.border, borderRadius: 20, paddingVertical: 8, paddingHorizontal: 14 },
});
