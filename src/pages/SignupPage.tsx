import { AlertCircle, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../lib/apiClient.ts';
import { useAuth } from '../lib/authContext.tsx';
import {
  resolvePostLoginRoute,
  validateSignupForm,
  type SignupFormValues,
} from '../lib/authValidation.ts';

interface SignupPageProps {
  search: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export function SignupPage({ search, navigate }: SignupPageProps) {
  const { signup } = useAuth();
  const [values, setValues] = useState<SignupFormValues>({
    displayName: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof SignupFormValues, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const nextParam = new URLSearchParams(search).get('next');
  const destination = resolvePostLoginRoute(nextParam);

  const updateField = (field: keyof SignupFormValues, val: string) => {
    setValues((prev) => ({ ...prev, [field]: val }));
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

    const validation = validateSignupForm(values);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const displayName = values.displayName.trim();
      await signup({
        email: values.email.trim(),
        password: values.password,
        ...(displayName ? { displayName } : {}),
      });
      navigate(destination, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.details.length > 0) {
          const nextErrors: Partial<Record<keyof SignupFormValues, string>> = {};
          for (const d of error.details) {
            if (d.field === 'email' || d.field === 'password' || d.field === 'displayName') {
              nextErrors[d.field] = d.message;
            }
          }
          setErrors(nextErrors);
        }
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
        <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#12151A] px-3.5 py-1 text-xs font-medium text-[#FF7A45]">
          Get started
        </span>
        <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#F2F4F7]">
          Create your account
        </h1>
        <p className="mt-2 text-sm text-[#98A2B3]">
          Start a trip or join other vehicles with a shareable code.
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

        <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
          <div>
            <label htmlFor="signup-name" className="block text-sm font-medium text-[#F2F4F7]">
              Display name <span className="font-normal text-[#6E7787]">(optional)</span>
            </label>
            <input
              id="signup-name"
              name="displayName"
              type="text"
              autoComplete="name"
              value={values.displayName}
              onChange={(e) => updateField('displayName', e.target.value)}
              aria-invalid={Boolean(errors.displayName)}
              aria-describedby={errors.displayName ? 'signup-name-error' : undefined}
              placeholder="How other vehicles see you"
              className={`mt-2 h-12 w-full rounded-2xl border bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.displayName
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.displayName && (
              <p id="signup-name-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.displayName}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="signup-email" className="block text-sm font-medium text-[#F2F4F7]">
              Email
            </label>
            <input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="email"
              value={values.email}
              onChange={(e) => updateField('email', e.target.value)}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'signup-email-error' : undefined}
              placeholder="you@example.com"
              className={`mt-2 h-12 w-full rounded-2xl border bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.email
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.email && (
              <p id="signup-email-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.email}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="signup-password" className="block text-sm font-medium text-[#F2F4F7]">
              Password
            </label>
            <div className="relative mt-2">
              <input
                id="signup-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={values.password}
                onChange={(e) => updateField('password', e.target.value)}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'signup-password-error' : undefined}
                placeholder="At least 8 characters"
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
              <p id="signup-password-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.password}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="signup-confirm" className="block text-sm font-medium text-[#F2F4F7]">
              Confirm password
            </label>
            <input
              id="signup-confirm"
              name="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              value={values.confirmPassword}
              onChange={(e) => updateField('confirmPassword', e.target.value)}
              aria-invalid={Boolean(errors.confirmPassword)}
              aria-describedby={errors.confirmPassword ? 'signup-confirm-error' : undefined}
              placeholder="Re-enter your password"
              className={`mt-2 h-12 w-full rounded-2xl border bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.confirmPassword
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.confirmPassword && (
              <p id="signup-confirm-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.confirmPassword}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-3 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            <span>{submitting ? 'Creating account…' : 'Create account'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" strokeWidth={2} />}
          </button>
        </form>

        <p className="mt-7 text-center text-sm text-[#98A2B3]">
          Already have an account?{' '}
          <a
            href={nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : '/login'}
            onClick={(e) => {
              e.preventDefault();
              navigate(nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : '/login');
            }}
            className="font-medium text-[#5B8DEF] hover:underline"
          >
            Log in
          </a>
        </p>
      </div>
    </main>
  );
}
