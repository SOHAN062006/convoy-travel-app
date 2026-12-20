import { getApiBaseUrl } from './frontendEnv.ts';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt?: string;
}

export interface TripSummary {
  id: string;
  name: string;
  description: string | null;
  joinCode: string;
  ownerId: string;
  status: 'active' | 'ended';
  role: 'owner' | 'member';
  joinedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface TripMemberView {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'member';
  joinedAt: string;
}

export interface TripDetail {
  id: string;
  name: string;
  description: string | null;
  joinCode: string;
  ownerId: string;
  status: 'active' | 'ended';
  createdAt: string;
  updatedAt: string;
  members: TripMemberView[];
}

export interface ApiErrorDetail {
  field: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: ApiErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const AUTH_CREDENTIAL_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/logout',
  '/api/auth/me',
]);

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  // Always include credentials so the server's httpOnly auth cookie is sent automatically.
  // Auth tokens are never stored in localStorage or sessionStorage.
  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    if (response.status === 401 && !AUTH_CREDENTIAL_PATHS.has(path) && unauthorizedHandler) {
      unauthorizedHandler();
    }
    const errObj = (data as { error?: { code?: string; message?: string; details?: ApiErrorDetail[] } } | null)?.error;
    throw new ApiError(
      response.status,
      errObj?.code ?? 'REQUEST_FAILED',
      errObj?.message ?? 'Something went wrong. Please try again.',
      errObj?.details ?? [],
    );
  }

  return data as T;
}

export const convoyApi = {
  async signup(payload: { email: string; password: string; displayName?: string }): Promise<{ user: AuthUser }> {
    const res = await request<{ user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return { user: res.user };
  },

  async login(payload: { email: string; password: string }): Promise<{ user: AuthUser }> {
    const res = await request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return { user: res.user };
  },

  async logout(): Promise<void> {
    await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  async getMe(): Promise<AuthUser> {
    const res = await request<{ user: AuthUser }>('/api/auth/me');
    return res.user;
  },

  async listTrips(): Promise<TripSummary[]> {
    const res = await request<{ trips: TripSummary[] }>('/api/trips');
    return res.trips;
  },

  async createTrip(payload: { name: string; description?: string }): Promise<TripSummary> {
    const res = await request<{ trip: TripSummary }>('/api/trips', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.trip;
  },

  async joinTrip(joinCode: string): Promise<{ trip: TripSummary; membership: { id: string; role: string; joinedAt: string } }> {
    return request('/api/trips/join', {
      method: 'POST',
      body: JSON.stringify({ joinCode }),
    });
  },

  async getTripDetail(tripId: string): Promise<TripDetail> {
    const res = await request<{ trip: TripDetail }>(`/api/trips/${encodeURIComponent(tripId)}`);
    return res.trip;
  },

  async leaveTrip(tripId: string): Promise<{ left: true; tripId: string; tripEnded: boolean; newOwnerId: string | null }> {
    return request(`/api/trips/${encodeURIComponent(tripId)}/leave`, {
      method: 'POST',
    });
  },
};
