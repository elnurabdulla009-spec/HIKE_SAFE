import { router } from 'expo-router';
import { useState } from 'react';
import { api } from '../src/data/index.ts';
import { mockApi } from '../src/data/mockApi.ts';
import { Body, Button, Card, ErrorText, Field, Screen, Title } from '../src/components/ui.tsx';
import { apiErrorText, useI18n } from '../src/i18n/index.ts';

export default function SignIn() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(apiErrorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>{t.signIn.title}</Title>
      <Body muted>{t.signIn.intro}</Body>
      {api === mockApi && <Card><Body muted>{t.signIn.demoHint}</Body></Card>}

      {step === 'email' ? (
        <>
          <Field label={t.signIn.email} value={email} onChangeText={setEmail} placeholder="you@example.com"
            autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
          <ErrorText message={error} />
          <Button title={t.signIn.sendCode} busy={busy}
            onPress={() => run(async () => { await api.requestSignInCode(email.trim()); setStep('code'); })} />
        </>
      ) : (
        <>
          <Body>{t.signIn.codeSent(email.trim())}</Body>
          {api !== mockApi && <Body muted>{t.signIn.realHint}</Body>}
          <Field label={t.signIn.code} value={code} onChangeText={setCode} placeholder="123456"
            keyboardType="number-pad" maxLength={6} />
          <ErrorText message={error} />
          <Button title={t.signIn.signIn} busy={busy}
            onPress={() => run(async () => {
              await api.verifySignInCode(email.trim(), code.trim());
              // Start a fresh stack: "back" must not lead to the welcome or sign-in screens.
              if (router.canDismiss()) router.dismissAll();
              router.replace('/');
            })} />
          <Button title={t.signIn.otherEmail} variant="secondary" onPress={() => { setStep('email'); setCode(''); setError(null); }} />
        </>
      )}
    </Screen>
  );
}
