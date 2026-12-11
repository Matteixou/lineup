import { LoginBody, RegisterBody, type DemoAccounts } from '@lineup/protocol';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { client } from '../client/game-client';
import { t, type MessageKey } from '../i18n';
import { api } from '../net/api';
import { apiErrorText, apiFieldErrors, type AuthField } from './errors';
import { BoardArt, Icon, type IconName } from './icons';

const FEATURES: { icon: IconName; key: 'turns' | 'fog' | 'elo' }[] = [
  { icon: 'clock', key: 'turns' },
  { icon: 'eye', key: 'fog' },
  { icon: 'trophy', key: 'elo' },
];

type Mode = 'login' | 'register';
type Values = Record<AuthField, string>;
type Errors = Partial<Record<AuthField, string>>;

const ORDER: AuthField[] = ['username', 'email', 'password'];

/** Erreurs de saisie vérifiées avec les schémas partagés avec le serveur. */
function validate(mode: Mode, values: Values): Errors {
  const errors: Errors = {};
  const schema = mode === 'login' ? LoginBody : RegisterBody;
  const body = mode === 'login' ? { email: values.email, password: values.password } : values;
  const result = schema.safeParse(body);
  if (result.success) return errors;
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if (field !== 'username' && field !== 'email' && field !== 'password') continue;
    errors[field] ??=
      values[field] === '' ? t('auth.required') : t(`auth.${field}.invalid` as MessageKey);
  }
  return errors;
}

/** Connexion et inscription (F01, F02). */
export function AuthScreen() {
  const [mode, setMode] = useState<Mode>('login');
  const [values, setValues] = useState<Values>({ username: '', email: '', password: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputs = useRef<Partial<Record<AuthField, HTMLInputElement | null>>>({});
  const id = useId();
  const titleId = `${id}-title`;

  const [demo, setDemo] = useState<DemoAccounts | null>(null);

  const fields = mode === 'login' ? (['email', 'password'] as const) : ORDER;

  // Comptes de démo publics, s'il y en a sur ce serveur (404 sinon : rien à afficher).
  useEffect(() => {
    let active = true;
    api.request<DemoAccounts>('GET', '/demo').then(
      (found) => {
        if (active) setDemo(found);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);

  async function loginDemo(email: string, password: string) {
    setPending(true);
    setErrors({});
    setFormError(null);
    try {
      await client.login({ email, password });
    } catch (error) {
      setFormError(apiErrorText(error));
    } finally {
      setPending(false);
    }
  }

  function focusFirst(found: Errors) {
    const first = ORDER.find((f) => found[f]);
    if (first) inputs.current[first]?.focus();
  }

  async function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const found = validate(mode, values);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      focusFirst(found);
      return;
    }
    setPending(true);
    try {
      if (mode === 'login') await client.login({ email: values.email, password: values.password });
      else await client.register(values);
    } catch (error) {
      const fromServer = apiFieldErrors(error);
      setErrors(fromServer);
      setFormError(apiErrorText(error));
      focusFirst(fromServer);
    } finally {
      setPending(false);
    }
  }

  function switchMode() {
    setMode(mode === 'login' ? 'register' : 'login');
    setErrors({});
    setFormError(null);
  }

  return (
    <main id="main" className="auth" tabIndex={-1}>
      <section className="hero" aria-labelledby={`${id}-hero`}>
        <p className="eyebrow">{t('auth.hero.eyebrow')}</p>
        <h2 id={`${id}-hero`} className="hero-title">
          {t('auth.hero.title')}
        </h2>
        <p className="hero-lead">{t('auth.intro')}</p>
        <BoardArt />
        <ul className="features">
          {FEATURES.map(({ icon, key }) => (
            <li key={key}>
              <Icon name={icon} />
              <span>
                <strong>{t(`auth.feature.${key}.title`)}</strong>
                {t(`auth.feature.${key}.text`)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="panel auth-panel" aria-labelledby={titleId}>
        <h2 id={titleId}>{t(mode === 'login' ? 'auth.login.title' : 'auth.register.title')}</h2>
        <form noValidate onSubmit={(e) => void submit(e)}>
          {formError ? (
            <p className="form-error" role="alert">
              {formError}
            </p>
          ) : null}
          {fields.map((field) => {
            const inputId = `${id}-${field}`;
            const hint = field === 'email' ? null : t(`auth.${field}.hint` as MessageKey);
            const showHint = hint && (mode === 'register' || field !== 'password');
            const describedBy = [
              showHint ? `${inputId}-hint` : '',
              errors[field] ? `${inputId}-error` : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <div className="field" key={field}>
                <label htmlFor={inputId}>{t(`auth.${field}` as MessageKey)}</label>
                <input
                  id={inputId}
                  ref={(el) => {
                    inputs.current[field] = el;
                  }}
                  name={field}
                  type={field === 'password' ? 'password' : field === 'email' ? 'email' : 'text'}
                  autoComplete={
                    field === 'password'
                      ? mode === 'login'
                        ? 'current-password'
                        : 'new-password'
                      : field === 'email'
                        ? 'email'
                        : 'username'
                  }
                  required
                  value={values[field]}
                  aria-invalid={errors[field] ? true : undefined}
                  aria-describedby={describedBy || undefined}
                  onChange={(e) => {
                    setValues({ ...values, [field]: e.target.value });
                  }}
                />
                {showHint ? (
                  <p className="hint" id={`${inputId}-hint`}>
                    {hint}
                  </p>
                ) : null}
                {errors[field] ? (
                  <p className="field-error" id={`${inputId}-error`}>
                    {errors[field]}
                  </p>
                ) : null}
              </div>
            );
          })}
          <button className="button primary block" type="submit" disabled={pending}>
            {pending
              ? t('auth.pending')
              : t(mode === 'login' ? 'auth.login.submit' : 'auth.register.submit')}
          </button>
        </form>
        <button className="link-button" type="button" onClick={switchMode}>
          {t(mode === 'login' ? 'auth.toRegister' : 'auth.toLogin')}
        </button>
        <p className="tip">{t('auth.twoPlayers')}</p>
        {demo ? (
          <section className="demo" aria-labelledby={`${id}-demo`}>
            <h3 id={`${id}-demo`}>{t('auth.demo.title')}</h3>
            <p className="hint">{t('auth.demo.text')}</p>
            <div className="demo-buttons">
              {demo.accounts.map((account) => (
                <button
                  key={account.username}
                  className="button"
                  type="button"
                  disabled={pending}
                  onClick={() => void loginDemo(account.email, demo.password)}
                >
                  {t('auth.demo.button', { name: account.username })}
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </section>
    </main>
  );
}
