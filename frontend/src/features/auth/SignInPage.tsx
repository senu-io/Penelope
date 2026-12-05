import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useTheme } from '../../components/ThemeContext';
import { ApiError } from '../../lib/api';
import { useAuth } from './AuthContext';

interface LocationState {
  from?: {
    pathname?: string;
    search?: string;
  };
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function resolveSafeRedirect(state: LocationState | null): string {
  const pathname = state?.from?.pathname;
  if (
    typeof pathname !== 'string' ||
    !pathname.startsWith('/') ||
    pathname.startsWith('//') ||
    pathname.includes('\\') ||
    hasControlChar(pathname) ||
    pathname === '/sign-in' ||
    pathname.startsWith('/sign-in/')
  ) {
    return '/';
  }

  const rawSearch = state?.from?.search;
  const safeSearch =
    typeof rawSearch === 'string' &&
    rawSearch.startsWith('?') &&
    !rawSearch.includes('\\') &&
    !hasControlChar(rawSearch)
      ? rawSearch
      : '';

  return `${pathname}${safeSearch}`;
}

function validateEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Enter your email address.';
  }
  const at = trimmed.indexOf('@');
  if (at <= 0 || at === trimmed.length - 1 || trimmed.includes(' ')) {
    return 'Enter a valid email address.';
  }
  return null;
}

function validatePassword(raw: string): string | null {
  if (!raw) {
    return 'Enter your password.';
  }
  return null;
}

function mapSignInError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return 'Incorrect email or password.';
    }
    if (err.status === 429) {
      if (err.retryAfterSecs) {
        return `Too many sign-in attempts. Try again in ${err.retryAfterSecs} seconds.`;
      }
      return 'Too many sign-in attempts. Wait a moment and try again.';
    }
    if (err.status === 0) {
      return err.message;
    }
    return 'Sign-in failed. Check your credentials and try again.';
  }
  return 'Sign-in failed. Try again in a moment.';
}

export function SignInPage() {
  const { isAuthenticated, isLoading, signIn } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const state = location.state as LocationState | null;
  const redirectTo = resolveSafeRedirect(state);

  if (!isLoading && isAuthenticated) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleEmailBlur = () => {
    setEmailError(validateEmail(email));
  };

  const handlePasswordBlur = () => {
    setPasswordError(validatePassword(password));
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const nextEmailErr = validateEmail(email);
    const nextPasswordErr = validatePassword(password);
    setEmailError(nextEmailErr);
    setPasswordError(nextPasswordErr);
    setFormError(null);

    if (nextEmailErr || nextPasswordErr) {
      return;
    }

    setSubmitting(true);
    try {
      await signIn(email.trim(), password);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setFormError(mapSignInError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-page text-primary flex flex-col">
      <div className="flex justify-end p-4 sm:p-6">
        <button
          type="button"
          onClick={toggleTheme}
          className="rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
        >
          {theme === 'light' ? 'Dark mode' : 'Light mode'}
        </button>
      </div>

      <main className="flex-1 flex items-center justify-center px-4 pb-12">
        <section className="w-full max-w-sm rounded-panel border border-line bg-surface p-6">
          <div className="flex items-center gap-2.5 pb-5 border-b border-line">
            <img
              src="/assets/logo/logo_64.png"
              alt="Penelope"
              className="h-6 w-6 object-contain"
            />
            <span className="font-brand text-lg font-bold tracking-tight">Penelope</span>
          </div>

          <h1 className="mt-6 text-[22px] font-semibold leading-tight">Sign in</h1>
          <p className="mt-1.5 text-quiet">Use your warehouse account credentials.</p>

          {formError && (
            <div
              role="alert"
              className="mt-4 rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
            <div>
              <label htmlFor="signin-email" className="block text-xs font-medium text-primary mb-1">
                Email
              </label>
              <input
                id="signin-email"
                name="email"
                type="email"
                autoComplete="username"
                placeholder="operator@penelope.local"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                onBlur={handleEmailBlur}
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? 'signin-email-error' : undefined}
                className="w-full rounded-control border border-line bg-page px-3 py-2 text-base sm:text-sm text-primary placeholder:text-quiet"
              />
              {emailError && (
                <p id="signin-email-error" className="mt-1 text-xs text-state-critical">
                  {emailError}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="signin-password"
                className="block text-xs font-medium text-primary mb-1"
              >
                Password
              </label>
              <input
                id="signin-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordError) setPasswordError(null);
                }}
                onBlur={handlePasswordBlur}
                aria-invalid={Boolean(passwordError)}
                aria-describedby={passwordError ? 'signin-password-error' : undefined}
                className="w-full rounded-control border border-line bg-page px-3 py-2 text-base sm:text-sm text-primary"
              />
              {passwordError && (
                <p id="signin-password-error" className="mt-1 text-xs text-state-critical">
                  {passwordError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              aria-busy={submitting}
              className="w-full min-h-[44px] sm:min-h-[36px] rounded-control bg-primary px-4 py-2 text-sm font-medium text-page hover:opacity-90 disabled:opacity-60 transition-opacity duration-150 motion-reduce:transition-none"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
