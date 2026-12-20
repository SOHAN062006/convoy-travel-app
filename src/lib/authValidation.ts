export interface SignupFormValues {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

export interface LoginFormValues {
  email: string;
  password: string;
}

export interface CreateTripFormValues {
  name: string;
  description: string;
}

export interface JoinTripFormValues {
  joinCode: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const JOIN_CODE_RE = /^[A-Z0-9]+$/;

export function normalizeJoinCodeInput(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function validateSignupForm(values: SignupFormValues): Partial<Record<keyof SignupFormValues, string>> {
  const errors: Partial<Record<keyof SignupFormValues, string>> = {};
  const displayName = values.displayName.trim();
  const email = values.email.trim();

  if (displayName.length > 0 && displayName.length > 80) {
    errors.displayName = 'Display name must be 80 characters or fewer.';
  }

  if (!email) {
    errors.email = 'Enter your email address.';
  } else if (email.length > 254 || !EMAIL_RE.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (!values.password) {
    errors.password = 'Create a password.';
  } else if (values.password.length < 8) {
    errors.password = 'Password must be at least 8 characters.';
  } else if (values.password.length > 72) {
    errors.password = 'Password must be 72 characters or fewer.';
  }

  if (!values.confirmPassword) {
    errors.confirmPassword = 'Confirm your password.';
  } else if (values.password !== values.confirmPassword) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return errors;
}

export function validateLoginForm(values: LoginFormValues): Partial<Record<keyof LoginFormValues, string>> {
  const errors: Partial<Record<keyof LoginFormValues, string>> = {};
  const email = values.email.trim();

  if (!email) {
    errors.email = 'Enter your email address.';
  } else if (!EMAIL_RE.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (!values.password) {
    errors.password = 'Enter your password.';
  } else if (values.password.length > 72) {
    errors.password = 'Password must be 72 characters or fewer.';
  }

  return errors;
}

export function validateCreateTripForm(
  values: CreateTripFormValues,
): Partial<Record<keyof CreateTripFormValues, string>> {
  const errors: Partial<Record<keyof CreateTripFormValues, string>> = {};
  const name = values.name.trim();
  const description = values.description.trim();

  if (!name) {
    errors.name = 'Give your trip a name.';
  } else if (name.length > 120) {
    errors.name = 'Trip name must be 120 characters or fewer.';
  }

  if (description.length > 1000) {
    errors.description = 'Description must be 1,000 characters or fewer.';
  }

  return errors;
}

export function validateJoinTripForm(
  values: JoinTripFormValues,
): Partial<Record<keyof JoinTripFormValues, string>> {
  const errors: Partial<Record<keyof JoinTripFormValues, string>> = {};
  const raw = values.joinCode.trim().toUpperCase();

  if (!raw) {
    errors.joinCode = 'Enter a trip join code.';
  } else if (!JOIN_CODE_RE.test(raw)) {
    errors.joinCode = 'Join codes contain only letters and numbers.';
  } else if (raw.length < 6 || raw.length > 16) {
    errors.joinCode = 'Join codes are between 6 and 16 characters.';
  }

  return errors;
}

/**
 * Resolves the post-login/signup destination safely, preventing open redirects
 * to external hosts or protocol-relative URLs.
 */
export function resolvePostLoginRoute(nextParam: string | null | undefined): string {
  if (!nextParam) {
    return '/dashboard';
  }
  const trimmed = nextParam.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/login') ||
    trimmed.startsWith('/signup')
  ) {
    return '/dashboard';
  }
  return trimmed;
}
