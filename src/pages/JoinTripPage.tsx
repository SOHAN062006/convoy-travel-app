import { AlertCircle, ArrowLeft, ArrowRight } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, convoyApi } from '../lib/apiClient.ts';
import {
  normalizeJoinCodeInput,
  validateJoinTripForm,
} from '../lib/authValidation.ts';

interface JoinTripPageProps {
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export function JoinTripPage({ navigate }: JoinTripPageProps) {
  const [joinCode, setJoinCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateJoinTripForm({ joinCode });
    if (validation.joinCode) {
      setFieldError(validation.joinCode);
      return;
    }

    setFieldError(null);
    setSubmitting(true);
    try {
      const result = await convoyApi.joinTrip(joinCode.trim().toUpperCase());
      navigate(`/trips/${result.trip.id}`, { replace: true });
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError('Unable to join trip. Please check the code and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto max-w-lg px-5 py-12 sm:px-6 sm:py-16">
      <button
        type="button"
        onClick={() => navigate('/dashboard')}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-[#98A2B3] transition-colors hover:text-[#F2F4F7] cursor-pointer"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
        <span>Back to trips</span>
      </button>

      <div className="mt-6 rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 sm:p-9">
        <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#12151A] px-3.5 py-1 text-xs font-medium text-[#5B8DEF]">
          Join a group
        </span>
        <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#F2F4F7]">
          Join trip via code
        </h1>
        <p className="mt-2 text-sm text-[#98A2B3]">
          Enter the short shareable code from the trip owner to add your vehicle.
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
            <label htmlFor="join-code" className="block text-sm font-medium text-[#F2F4F7]">
              Join code
            </label>
            <input
              id="join-code"
              name="joinCode"
              type="text"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              value={joinCode}
              onChange={(e) => {
                setJoinCode(normalizeJoinCodeInput(e.target.value));
                if (fieldError) setFieldError(null);
                if (serverError) setServerError(null);
              }}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={fieldError ? 'join-code-error' : undefined}
              placeholder="e.g. K7M9P2X4"
              maxLength={16}
              className={`mt-2 h-14 w-full rounded-2xl border bg-[#12151A] px-4 text-center font-mono text-xl font-semibold tracking-[0.2em] text-[#F2F4F7] placeholder-[#6E7787] placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal transition-colors ${
                fieldError
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {fieldError && (
              <p id="join-code-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {fieldError}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            <span>{submitting ? 'Joining trip…' : 'Join trip'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" strokeWidth={2} />}
          </button>
        </form>
      </div>
    </main>
  );
}
