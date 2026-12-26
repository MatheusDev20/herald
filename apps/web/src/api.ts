export const STATUSES = ['pending', 'processing', 'delivered', 'failed'] as const;
export type Status = (typeof STATUSES)[number];

/** Same list as the backend's `channels/channel.ts`. */
export const CHANNELS = ['fake', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface User {
  email: string;
  tenantName: string;
}

export interface Message {
  id: string;
  batchId: string;
  recipient: string;
  channel: string;
  status: Status;
  attempts: number;
  failureCode: string | null;
  submittedAt: string;
}

export interface MessageDetails extends Message {
  payload: unknown;
  failureReason: string | null;
  nextAttemptAt: string | null;
  history: {
    number: number;
    startedAt: string;
    finishedAt: string | null;
    outcome: string | null;
    reason: string | null;
  }[];
}

export interface ApiKey {
  id: string;
  hint: string | null;
  createdAt: string;
}

export interface Limits {
  maxProcessing: number;
  maxUnfinished: number;
  maxWeekly: number;
  acceptedThisWeek: number;
  weekEndsAt: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const content = await response.text();
  if (!response.ok) {
    let message = 'Herald is not responding. Check that the API is running.';
    try {
      message = JSON.parse(content).message ?? message;
    } catch {
      // Not from our API, e.g. the proxy couldn't reach it.
    }
    throw new ApiError(response.status, message);
  }
  return (content ? JSON.parse(content) : undefined) as T;
}

export const api = {
  signIn: (email: string, password: string) =>
    request<void>('POST', '/auth/login', { email, password }),
  signOut: () => request<void>('POST', '/auth/logout'),
  /** Null when nobody is signed in. */
  me: () =>
    request<User>('GET', '/auth/me').catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }),
  counts: (channel?: Channel) =>
    request<Record<Status, number>>('GET', `/messages/counts${channel ? `?channel=${channel}` : ''}`),
  messages: (
    status: Status | undefined,
    channel: Channel | undefined,
    after: string | undefined,
  ) => {
    const query = new URLSearchParams();
    if (status) query.set('status', status);
    if (channel) query.set('channel', channel);
    if (after) query.set('after', after);
    return request<{ messages: Message[]; next: string | null }>('GET', `/messages?${query}`);
  },
  apiKeys: () => request<ApiKey[]>('GET', '/api-keys'),
  limits: () => request<Limits>('GET', '/limits'),
  message: (id: string) => request<MessageDetails>('GET', `/messages/${id}`),
};
