// EN / РУ / ҚАЗ switch. The choice is saved on the device.
import { api } from '../data/index.ts';
import { LANGS, useI18n, type Lang } from '../i18n/index.ts';
import { Segmented } from './Segmented.tsx';

export function LanguagePicker() {
  const { lang, t, setLang } = useI18n();
  const change = (l: Lang) => {
    setLang(l);
    // Contacts get alerts in this language (server). Not signed in / offline: it is sent again when a hike starts.
    api.updateProfile({ lang: l }).catch(() => {});
  };
  return <Segmented accessibilityLabel={t.common.language} value={lang} onChange={change} options={LANGS} />;
}
