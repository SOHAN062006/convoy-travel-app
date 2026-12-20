import { AlertCircle, ArrowLeft, ArrowRight, Check, Copy } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, convoyApi, type TripSummary } from '../lib/apiClient.ts';
import { validateCreateTripForm, type CreateTripFormValues } from '../lib/authValidation.ts';

interface CreateTripPageProps {
  navigate: (to: string) => void;
}

export function CreateTripPage({ navigate }: CreateTripPageProps) {
  const [values, setValues] = useState<CreateTripFormValues>({ name: '', description: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof CreateTripFormValues, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdTrip, setCreatedTrip] = useState<TripSummary | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateCreateTripForm(values);
    setErrors(validation);
    if (Object.keys(validation).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      const description = values.description.trim();
      const trip = await convoyApi.createTrip({
        name: values.name.trim(),
        ...(description ? { description } : {}),
      });
      setCreatedTrip(trip);
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError('Unable to create trip. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!createdTrip) return;
    try {
      await navigator.clipboard.writeText(createdTrip.joinCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be blocked in restricted iframes.
    }
  };

  if (createdTrip) {
    return (
      <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-lg flex-col justify-center px-5 py-12 sm:px-6">
        <div className="rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-7 text-center sm:p-9">
          <span className="inline-flex items-center rounded-full border border-[#5B8DEF]/40 bg-[#5B8DEF]/10 px-4 py-1 text-xs font-medium text-[#5B8DEF]">
            Trip created
          </span>
          <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#F2F4F7]">
            {createdTrip.name}
          </h1>
          <p className="mt-2 text-sm text-[#98A2B3]">
            Share this code with every vehicle joining your trip.
          </p>

          <div className="mt-7 rounded-[20px] border border-[#2A3038] bg-[#12151A] px-5 py-6">
            <p className="text-xs font-medium text-[#98A2B3]">Join code</p>
            <p className="mt-2 font-mono text-3xl font-bold tracking-[0.18em] text-[#FF7A45] tabular-nums">
              {createdTrip.joinCode}
            </p>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[#2A3038] bg-[#1B1F26] px-5 text-sm font-medium text-[#F2F4F7] hover:border-[#5B8DEF]/60 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4 text-[#5B8DEF]" strokeWidth={2} />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4 text-[#98A2B3]" strokeWidth={1.75} />
                  <span>Copy code</span>
                </>
              )}
            </button>
          </div>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/dashboard')}
              className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-7 text-sm font-semibold text-[#12151A] hover:bg-[#FF8F61] cursor-pointer"
            >
              <span>Go to trips</span>
              <ArrowRight className="h-4 w-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={() => navigate(`/trips/${createdTrip.id}`)}
              className="inline-flex h-12 items-center justify-center rounded-full border border-[#2A3038] bg-[#12151A] px-6 text-sm font-medium text-[#F2F4F7] hover:border-[#5B8DEF]/60 cursor-pointer"
            >
              View trip details
            </button>
          </div>
        </div>
      </main>
    );
  }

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
        <span className="inline-flex items-center rounded-full border border-[#2A3038] bg-[#12151A] px-3.5 py-1 text-xs font-medium text-[#FF7A45]">
          New trip
        </span>
        <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#F2F4F7]">
          Create a trip
        </h1>
        <p className="mt-2 text-sm text-[#98A2B3]">
          You become the owner and get a short shareable code for every vehicle joining your route.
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
            <label htmlFor="trip-name" className="block text-sm font-medium text-[#F2F4F7]">
              Trip name
            </label>
            <input
              id="trip-name"
              name="name"
              type="text"
              value={values.name}
              onChange={(e) => {
                setValues((prev) => ({ ...prev, name: e.target.value }));
                if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
              }}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'trip-name-error' : undefined}
              placeholder="e.g. Pacific Coast Weekend"
              className={`mt-2 h-12 w-full rounded-2xl border bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.name
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.name && (
              <p id="trip-name-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.name}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="trip-description" className="block text-sm font-medium text-[#F2F4F7]">
              Description <span className="font-normal text-[#6E7787]">(optional)</span>
            </label>
            <textarea
              id="trip-description"
              name="description"
              rows={3}
              value={values.description}
              onChange={(e) => {
                setValues((prev) => ({ ...prev, description: e.target.value }));
                if (errors.description) setErrors((prev) => ({ ...prev, description: undefined }));
              }}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? 'trip-description-error' : undefined}
              placeholder="Route notes, meetup time, or regroup stops"
              className={`mt-2 w-full resize-none rounded-2xl border bg-[#12151A] px-4 py-3 text-sm text-[#F2F4F7] placeholder-[#6E7787] transition-colors ${
                errors.description
                  ? 'border-[#FF7A45]'
                  : 'border-[#2A3038] hover:border-[#3A424D] focus:border-[#5B8DEF]'
              }`}
            />
            {errors.description && (
              <p id="trip-description-error" className="mt-1.5 text-xs text-[#FF9B73]">
                {errors.description}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#FF7A45] px-6 text-sm font-semibold text-[#12151A] transition-colors hover:bg-[#FF8F61] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            <span>{submitting ? 'Creating trip…' : 'Create trip'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" strokeWidth={2} />}
          </button>
        </form>
      </div>
    </main>
  );
}
