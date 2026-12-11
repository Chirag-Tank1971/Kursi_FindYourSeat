'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';

export type AccountMode = 'login' | 'signup';
export type AccountValues = { name: string; email: string; password: string };

const NAME_PATTERN = /^[A-Za-z0-9_.-]+( [A-Za-z0-9_.-]+)*$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 12;

const COPY = {
  login: {
    screen: 'Welcome back',
    title: 'Log in',
    lead: 'See your tickets and pick up any booking where you left it.',
    submit: 'Log in',
    busy: 'Logging in…',
    switchText: 'New to Kursi?',
    switchAction: 'Create an account',
  },
  signup: {
    screen: 'Your seat, under your name',
    title: 'Create your account',
    lead: 'Keep every booking in one place, and come back to seats you are holding.',
    submit: 'Create account',
    busy: 'Creating your account…',
    switchText: 'Already have an account?',
    switchAction: 'Log in',
  },
} as const;

type FieldErrors = Partial<Record<keyof AccountValues, string>>;

/**
 * A rough strength guide for new passwords: length first (the server's only
 * rule), then a bonus for mixing kinds of characters and for extra length.
 * 0 empty, 1 too short, 2 fair, 3 good, 4 strong.
 */
function strength(password: string): 0 | 1 | 2 | 3 | 4 {
  if (!password) return 0;
  if (password.length < MIN_PASSWORD) return 1;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((kind) => kind.test(password)).length;
  return Math.min(4, 2 + (kinds >= 3 ? 1 : 0) + (password.length >= 16 ? 1 : 0)) as 2 | 3 | 4;
}
const STRENGTH_LABEL = ['', 'Too short', 'Fair', 'Good', 'Strong'] as const;

function validate(mode: AccountMode, values: AccountValues): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === 'signup') {
    const name = values.name.trim();
    if (name.length < 2 || name.length > 40) errors.name = 'Use 2 to 40 characters.';
    else if (!NAME_PATTERN.test(name)) errors.name = 'Use letters, numbers, single spaces, or . _ - only.';
  }
  if (!values.email.trim()) errors.email = 'Enter your email address.';
  else if (!EMAIL_PATTERN.test(values.email.trim())) errors.email = 'Enter an email address like name@example.com.';
  if (!values.password) errors.password = 'Enter your password.';
  else if (mode === 'signup' && values.password.length < MIN_PASSWORD) errors.password = `Use at least ${MIN_PASSWORD} characters.`;
  return errors;
}

/**
 * Log in and sign up. One side is the dimmed cinema from the home page with
 * the screen greeting you; the other is the form. Switching between the two
 * modes replays the projector flicker on the screen and slides the form in:
 * motion that answers the click, nothing ambient.
 */
export function AccountPage({ mode, onModeChange, onSubmit, onBack }: {
  mode: AccountMode;
  onModeChange: (mode: AccountMode) => void;
  /** Rejects with an error carrying the API's `code` when the server refuses. */
  onSubmit: (mode: AccountMode, values: AccountValues) => Promise<void>;
  onBack: () => void;
}) {
  const copy = COPY[mode];
  const id = useId();
  const [values, setValues] = useState<AccountValues>({ name: '', email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<{ code?: string; message: string } | null>(null);
  const firstField = useRef<HTMLInputElement>(null);
  // Bumped on every failed attempt: the form flips between two identical
  // shake animations so each failure replays it.
  const [shakes, setShakes] = useState(0);
  const fail = () => setShakes((count) => count + 1);
  const errors = submitted ? validate(mode, values) : {};

  // A new mode is a fresh form: clear errors, keep what was typed.
  useEffect(() => { setSubmitted(false); setServerError(null); firstField.current?.focus({ preventScroll: true }); }, [mode]);

  const set = (field: keyof AccountValues) => (event: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [field]: event.target.value }));
    setServerError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    setServerError(null);
    const problems = validate(mode, values);
    if (Object.keys(problems).length) {
      fail();
      document.getElementById(`${id}-${Object.keys(problems)[0]}`)?.focus();
      return;
    }
    // Every real password is at least 12 characters, so a shorter one cannot
    // match: say so without a round trip.
    if (mode === 'login' && values.password.length < MIN_PASSWORD) {
      fail();
      setServerError({ code: 'INVALID_CREDENTIALS', message: '' });
      return;
    }
    setBusy(true);
    try {
      await onSubmit(mode, { ...values, name: values.name.trim(), email: values.email.trim() });
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      fail();
      setServerError({ code: failure.code, message: failure.message || 'Something went wrong. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  const describe = (field: keyof AccountValues, extra?: string) =>
    [errors[field] ? `${id}-${field}-error` : '', extra ?? ''].filter(Boolean).join(' ') || undefined;
  const passwordLongEnough = values.password.length >= MIN_PASSWORD;
  const score = strength(values.password);

  return (
    <section className="account" aria-labelledby={`${id}-title`}>
      <div className="account-cinema" aria-hidden="true">
        <div className="lobby-frame">
          <img className="lobby-photo" src="/cinema-hero.webp" alt="" />
          <div className="lobby-beam" />
          <div className="lobby-screen">
            {/* Keyed on the mode so the projector flicker plays on each switch. */}
            <p key={mode} className="account-screen-text">{copy.screen}</p>
          </div>
        </div>
      </div>

      <div className="account-panel">
        <button className="back" onClick={onBack}>Back to shows</button>
        <div className="account-form" key={mode}>
          <h1 id={`${id}-title`}>{copy.title}</h1>
          <p className="account-lead">{copy.lead}</p>

          <form onSubmit={submit} noValidate data-shake={shakes === 0 ? undefined : shakes % 2 ? 'a' : 'b'}>
            {mode === 'signup' && (
              <div className={`field${errors.name ? ' has-error' : ''}`}>
                <label htmlFor={`${id}-name`}>Your name</label>
                <input ref={firstField} id={`${id}-name`} value={values.name} onChange={set('name')} autoComplete="name" maxLength={40}
                  aria-invalid={!!errors.name} aria-describedby={describe('name', `${id}-name-hint`)} />
                <span className="field-hint" id={`${id}-name-hint`}>Shown on your tickets.</span>
                {errors.name && <span className="field-error" id={`${id}-name-error`}>{errors.name}</span>}
              </div>
            )}

            <div className={`field${errors.email ? ' has-error' : ''}`}>
              <label htmlFor={`${id}-email`}>Email address</label>
              <input ref={mode === 'login' ? firstField : undefined} id={`${id}-email`} type="email" inputMode="email" value={values.email} onChange={set('email')}
                autoComplete={mode === 'login' ? 'username' : 'email'} aria-invalid={!!errors.email} aria-describedby={describe('email')} />
              {errors.email && <span className="field-error" id={`${id}-email-error`}>{errors.email}</span>}
            </div>

            <div className={`field${errors.password ? ' has-error' : ''}`}>
              <label htmlFor={`${id}-password`}>Password</label>
              <div className="password-input" data-shown={showPassword}>
                <input id={`${id}-password`} type={showPassword ? 'text' : 'password'} value={values.password} onChange={set('password')} maxLength={128}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'} aria-invalid={!!errors.password}
                  aria-describedby={describe('password', mode === 'signup' ? `${id}-rule` : undefined)} />
                <button type="button" className="password-toggle" aria-pressed={showPassword} aria-controls={`${id}-password`}
                  onClick={() => setShowPassword((shown) => !shown)}>
                  {/* An eye; the lid line draws across it when the password is hidden. */}
                  <svg className="password-eye" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                    <path className="password-eye-lid" d="M4 4l16 16" pathLength={1} />
                  </svg>
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              {mode === 'signup' && (
                <span className={`password-rule${passwordLongEnough ? ' is-met' : ''}`} id={`${id}-rule`}>
                  <i aria-hidden="true" />At least {MIN_PASSWORD} characters{values.password && !passwordLongEnough ? ` (${MIN_PASSWORD - values.password.length} to go)` : ''}
                </span>
              )}
              {mode === 'signup' && score > 0 && (
                <span className={`password-meter is-${score}`}>
                  <span className="password-meter-bars" aria-hidden="true"><i /><i /><i /><i /></span>
                  <span className="password-meter-label">{STRENGTH_LABEL[score]}</span>
                </span>
              )}
              {errors.password && <span className="field-error" id={`${id}-password-error`}>{errors.password}</span>}
            </div>

            <div aria-live="polite">
              {serverError && (
                <div className="form-error" role="alert">
                  {serverError.code === 'INVALID_CREDENTIALS' ? (
                    <p>That email and password don&apos;t match. Check both and try again.</p>
                  ) : serverError.code === 'ACCOUNT_EXISTS' ? (
                    <p>There&apos;s already an account for this email. <button type="button" onClick={() => onModeChange('login')}>Log in instead</button></p>
                  ) : (
                    <p>{serverError.message}</p>
                  )}
                </div>
              )}
            </div>

            <button className="btn btn-brass wide account-submit" disabled={busy} aria-busy={busy}>{busy ? copy.busy : copy.submit}</button>
          </form>

          <p className="account-switch">{copy.switchText} <button type="button" onClick={() => onModeChange(mode === 'login' ? 'signup' : 'login')}>{copy.switchAction}</button></p>
          <p className="account-demo">Just trying Kursi out? <button type="button" onClick={onBack}>Pick a show</button> and book with only your name.</p>
        </div>
      </div>
    </section>
  );
}
