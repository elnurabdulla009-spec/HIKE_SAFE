// EN / РУ / ҚАЗ switch. The choice is saved on the device.
import { LANGS, useI18n } from '../i18n/index.ts';
import { Segmented } from './Segmented.tsx';

export function LanguagePicker() {
  const { lang, t, setLang } = useI18n();
  return <Segmented accessibilityLabel={t.common.language} value={lang} onChange={setLang} options={LANGS} />;
}
