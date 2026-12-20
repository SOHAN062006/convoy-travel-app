import { AlertCircle, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../lib/apiClient.ts';
import { useAuth } from '../lib/authContext.tsx';
import {
  resolvePostLoginRoute,
  validateLoginForm,
  type LoginFormValues,
} from '../lib/authValidation.ts';

interface LoginPageProps {
  search: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export function LoginPage({ search, navigate }: LoginPageProps) {
  const { login } = useAuth();
  const [values, setValues] = useState<LoginFormValues>({ email: '', password: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof LoginFormValues, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const nextParam = new URLSearchParams(search).get('next');
  const destination = resolvePostLoginRoute(nextParam);

  const updateField = (field: keyof LoginFormValues, val: string) => {
    const nextValues = { ...values, [field]: val };
    setValues(nextValues);
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    if (serverError) {
      setServerError(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateLoginForm(values);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      await login({
        email: values.email.trim(),
        password: values.password,
      });
      navigate(destination, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError('Unable to reach the server. Please check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md flex-col justify-center px-5 py-12 sm:px-6">
      <div className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 sm:p-9">
        <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#12151A] px-3.5 py-1 text-xs font-medium text-[#5B8DEF]">
          Welcome back
        </span>
        <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#F2F4F7]">
          Log in to Convoy
        </h1>
        <p className="mt-2 text-sm text-[#98A2B3]">
          Pick up where your trips left off. Your session is stored securely in an httpOnly cookie.
        </p>

        {serverError && (
          <div
            role="alert"
            className="mt-6 flex items-start gap-2.5 rounded-2xl border border-[#FF7A45]/40 bg-[#FF7A45]/10 px-4 py-3 text-sm text-[#FFB597]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF7A45]" strokeWidth={2} />
            <span>{serverError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-5">
          <div>
            <label htmlFor="login-email" className="block text-sm font-medium text-[#F2F4F7]">
              Email
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              value={values.email}
              onChange={(e) => updateField('email', e.target.value)}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'login-email-error' : undefined}
              placeholder="you@example.com"
              className={`mt-2 h-12 w-full rounded-2xl border bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.email
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.email && (
              <p id="login-email-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.email}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-[#F2F4F7]">
              Password
            </label>
            <div className="relative mt-2">
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={values.password}
                onChange={(e) => updateField('password', e.target.value)}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'login-password-error' : undefined}
                placeholder="Enter your password"
                className={`h-12 w-full rounded-2xl border bg-[#12151A] pl-4 pr-12 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                  errors.password
                    ? 'border-[#FF7A45]'
                    : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
                }`}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-[#98A2B3] hover:text-[#F2F4F7] cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" strokeWidth={1.75} />
                ) : (
                  <Eye className="h-4 w-4" strokeWidth={1.75} />
                )}
              </button>
            </div>
            {errors.password && (
              <p id="login-password-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.password}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            <span>{submitting ? 'Logging in…' : 'Log in'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" strokeWidth={2} />}
          </button>
        </form>

        <p className="mt-7 text-center text-sm text-[#98A2B3]">
          New to Convoy?{' '}
          <a
            href={nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : '/signup'}
            onClick={(e) => {
              e.preventDefault();
              navigate(nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : '/signup');
            }}
            className="font-medium text-[#5B8DEF] hover:underline"
          >
            Create an account
          </a>
        </p>
      </div>
    </main>
  );
}
