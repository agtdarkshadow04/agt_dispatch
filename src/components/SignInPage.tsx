import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { MemberSession } from '../lib/api';
import { ApiError } from '../lib/client';
import { errorText, fieldErrorText } from '../lib/errors';
import { memberIamSignIn, memberSignIn } from '../lib/memberApi';
import { errorsOf, iamCredentialError } from '../lib/validation';
import type { FieldError } from '../lib/validation';
import type { Translations } from '../translations';
import { TextField } from './TextField';
import { UserIcon } from './Icons';

interface SignInPageProps {
  translations: Translations;
  /** AGT sign-in is available (IAM-1): offer the choice of account (IAM-10). */
  agtSignIn: boolean;
  /** AGT IAM's address, for the link to reset an AGT password (IAM-10). */
  iamUrl?: string;
  /** Remember me is on (MEM-11): offer Keep me signed in on this device. */
  rememberMe: boolean;
  onSignedIn: (member: MemberSession) => void;
}

type Errors = { form: string; fields: Record<string, string> };
const noErrors: Errors = { form: '', fields: {} };

/**
 * `?page=login` (MEM-8, IAM-10): a local account, or, while AGT sign-in is available, an AGT account. Local accounts
 * are created by the Admin, AGT members at their first sign-in; there is no other registration.
 */
export function SignInPage({ translations: t, agtSignIn, iamUrl, rememberMe, onSignedIn }: SignInPageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [method, setMethod] = useState<'local' | 'agt'>('local');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>(noErrors);
  const agt = agtSignIn && method === 'agt';
  const labels: Record<string, string> = { username: t.usernameLabel, password: t.passwordLabel, travellerName: t.travellerNameLabel };

  // A new view moves focus to its heading (A11Y-3).
  useEffect(() => headingRef.current?.focus(), []);

  const show = (problems: FieldError[] | unknown) => {
    if (Array.isArray(problems)) {
      setErrors({ form: '', fields: Object.fromEntries(problems.map((problem: FieldError) => [problem.field, fieldErrorText(problem, labels[problem.field] ?? problem.field, t)])) });
    } else if (problems instanceof ApiError && problems.fields?.length) {
      show(problems.fields);
    } else {
      setErrors({ form: errorText(problems, t), fields: {} });
    }
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '');
    const password = String(data.get('password') ?? '');
    // MEM-11: unchecked whenever the page opens, and never kept between visits.
    const remember = rememberMe && data.get('rememberMe') === 'on';
    // FE-6: the server's rules first. An AGT Traveller Name and password are sent unchanged (IAM-6).
    const problems = agt
      ? errorsOf(iamCredentialError(name, 'travellerName'), iamCredentialError(password, 'password'))
      : [
        ...(name.trim() ? [] : [{ field: 'username', code: 'required', message: '' } as FieldError]),
        ...(password ? [] : [{ field: 'password', code: 'required', message: '' } as FieldError]),
      ];
    if (problems.length > 0) { show(problems); return; }
    setErrors(noErrors);
    setBusy(true);
    try {
      onSignedIn(await (agt ? memberIamSignIn(name, password, remember) : memberSignIn(name, password, remember)));
    } catch (error) {
      show(error);
      setBusy(false);
    }
  }

  return (
    <section className="sign-in-page" aria-labelledby="sign-in-title">
      <p className="eyebrow">{t.signInEyebrow}</p>
      <h1 id="sign-in-title" ref={headingRef} tabIndex={-1}>{t.signIn}</h1>
      <p>{agt ? t.signInAgtText : t.signInText}</p>
      {agtSignIn && (
        <fieldset className="sign-in-methods">
          <legend>{t.signInMethods}</legend>
          {(['local', 'agt'] as const).map((value) => (
            <label key={value} className="check-field">
              <input type="radio" name="method" value={value} checked={method === value}
                onChange={() => { setMethod(value); setErrors(noErrors); }} />
              <span>{value === 'local' ? t.localAccount : t.agtAccount}</span>
            </label>
          ))}
        </fieldset>
      )}
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form key={method} className="sign-in-form" noValidate onSubmit={(event) => void submit(event)}>
        {agt
          ? <TextField label={t.travellerNameLabel} name="name" autoComplete="username" autoCapitalize="none" maxLength={42} required error={errors.fields.travellerName} />
          : <TextField label={t.usernameLabel} name="name" autoComplete="username" autoCapitalize="none" required error={errors.fields.username} />}
        <TextField label={t.passwordLabel} name="password" type="password" autoComplete="current-password" maxLength={agt ? 42 : 1024} required error={errors.fields.password} />
        {rememberMe && (
          <div className="remember-me">
            <label className="check-field">
              <input type="checkbox" name="rememberMe" aria-describedby="remember-me-help" />
              <span>{t.rememberMe}</span>
            </label>
            <p id="remember-me-help" className="field-help">{t.rememberMeHelp}</p>
          </div>
        )}
        <div className="form-actions">
          <button className="button button-primary" type="submit" disabled={busy}>
            <UserIcon />
            <span>{busy ? t.signingIn : t.signIn}</span>
          </button>
        </div>
      </form>
      {agt && iamUrl && (
        <p className="iam-link">
          <a href={iamUrl} target="_blank" rel="noopener noreferrer">{t.iamResetPassword}</a>
        </p>
      )}
    </section>
  );
}
