// Forecast for the hours of the hike at the route's highest point, with plain-language warnings.
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { clockTime } from '../domain/contactMessage.ts';
import type { LatLng } from '../domain/types.ts';
import { summarizeForecast, type Forecast } from '../domain/weather.ts';
import { fetchForecast } from '../data/openMeteo.ts';
import { useI18n } from '../i18n/index.ts';
import { colors } from './ui.tsx';

const HOUR = 3_600_000;

export function WeatherCard({ point, elevationM, from, to }: { point: LatLng; elevationM: number; from: number; to: number }) {
  const { t } = useI18n();
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [failed, setFailed] = useState(false);
  // Re-fetch only when the place changes (to ~100 m), not on every render.
  const key = `${point.lat.toFixed(3)},${point.lng.toFixed(3)},${Math.round(elevationM / 50)}`;

  useEffect(() => {
    let alive = true;
    setForecast(null);
    setFailed(false);
    fetchForecast(point, elevationM).then((f) => alive && setForecast(f), () => alive && setFailed(true));
    return () => { alive = false; };
    // `key` stands for point + elevation
  }, [key]);

  const w = forecast ? summarizeForecast(forecast, from - HOUR / 2, to) : null;
  const warnings = w
    ? [
        w.stormFrom !== null ? t.weather.storm(clockTime(w.stormFrom)) : null,
        w.startsInDark && w.sunrise !== null ? t.weather.darkNow(clockTime(w.sunrise))
          : w.afterDark && w.sunset !== null ? t.weather.dark(clockTime(w.sunset)) : null,
        w.strongWind ? t.weather.strongWind : null,
        w.wet ? (w.precip === 'snow' ? t.weather.snowy : t.weather.wet) : null,
        w.freezing ? t.weather.freezing : null,
      ].filter((x): x is string => x !== null)
    : [];

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t.weather.title.toUpperCase()}</Text>
      {!forecast && !failed && <Text style={styles.muted}>{t.weather.loading}</Text>}
      {failed && <Text style={styles.muted}>{t.weather.unavailable}</Text>}
      {w && (
        <>
          <Text style={styles.temp}>{t.weather.summary(w.tMin, w.tMax, Math.round(elevationM / 10) * 10)}</Text>
          <Text style={styles.line}>
            {t.weather.wind(w.windMax)} · {w.precip === 'snow' ? t.weather.snow(w.rainMax) : t.weather.rain(w.rainMax)}
            {w.sunset !== null ? ` · ${t.weather.sunset(clockTime(w.sunset))}` : ''}
          </Text>
          {warnings.map((text) => (
            <View key={text} style={styles.warn}>
              <View style={styles.warnDot} />
              <Text style={styles.warnText}>{text}</Text>
            </View>
          ))}
          <Text style={styles.source}>{t.weather.source}</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 6 },
  title: { fontSize: 12, letterSpacing: 1.5, fontWeight: '800', color: colors.muted },
  temp: { fontSize: 20, fontWeight: '800', color: colors.text },
  line: { fontSize: 14, color: colors.text },
  muted: { fontSize: 14, color: colors.muted },
  warn: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  warnDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.orange, marginTop: 6 },
  warnText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.orange, fontWeight: '600' },
  source: { fontSize: 11, color: colors.muted, marginTop: 2 },
});
