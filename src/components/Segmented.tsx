// Segmented control: one choice out of a few, shown as a single pill.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from './ui.tsx';

export function Segmented<T extends string>({ options, value, onChange, accessibilityLabel }: {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
  accessibilityLabel: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} style={styles.wrap}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="radio" accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)} style={[styles.item, on && styles.on]}>
            <Text numberOfLines={1} style={[styles.text, on && styles.textOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', backgroundColor: '#ebe4d4', borderRadius: 12, padding: 3, gap: 3 },
  item: { flex: 1, paddingVertical: 9, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center' },
  on: { backgroundColor: colors.card, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  text: { fontSize: 14, fontWeight: '600', color: colors.muted },
  textOn: { color: colors.text, fontWeight: '800' },
});
