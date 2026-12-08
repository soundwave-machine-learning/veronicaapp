/** Talking to the Veronica server. */
import type { FinanceSummary, Period, PeriodRange } from '../shared/finance';
import type {
  ApiErrorBody,
  Appointment,
  AppointmentStatus,
  Client,
  ClientInput,
  ClientWithAppointments,
  ConflictInfo,
  CreateAppointmentResult,
  NewAppointmentInput,
  PaymentDateInput,
  PaymentEvent,
  PaymentStatus,
  Settings,
  UpdateAppointmentInput,
  WriteGuard,
} from '../shared/types';

export class ApiError extends Error {
  status: number;
  field?: string;
  code?: string;
  conflict?: ConflictInfo;
  /** With code `stale`: the record as another device saved it. */
  latest?: unknown;

  constructor(status: number, body: Partial<ApiErrorBody>) {
    super(body.error || 'Something went wrong. Please try again.');
    this.status = status;
    this.field = body.field;
    this.code = body.code;
    this.conflict = body.conflict;
    this.latest = body.latest;
  }
}

/** True when another device changed the record first; the latest version is in `error.latest`. */
export const isStale = (error: unknown): error is ApiError => error instanceof ApiError && error.code === 'stale';

/**
 * One request id per attempted change (SY06-3). The same change sent again before the server has
 * answered it (a double tap) or after the answer was lost (no connection) reuses the id, so the server
 * applies it once. As soon as the server answers, the id is forgotten: the next change, even an
 * identical one made on purpose later, gets a new id. A different change always gets a different id.
 * Screens that manage their own id (Add Cleaning, Mark Paid) keep theirs.
 */
const pendingIds = new Map<string, string>();

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function withRequestId(method: string, path: string, body: unknown): { body: unknown; key: string | null } {
  if (method === 'GET' || path === '/api/login' || path === '/api/logout') return { body, key: null };
  if (!body || typeof body !== 'object' || Array.isArray(body) || 'requestId' in (body as object)) return { body, key: null };
  const key = `${method} ${path} ${stableJson(body)}`;
  let id = pendingIds.get(key);
  if (!id) {
    id = newRequestId();
    pendingIds.set(key, id);
  }
  return { body: { ...(body as object), requestId: id }, key };
}

export const UNAUTHORIZED_EVENT = 'veronica:unauthorized';

async function request<T>(method: string, path: string, rawBody?: unknown): Promise<T> {
  const { body, key } = withRequestId(method, path, rawBody);
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    // No answer: keep the request id, so sending the same change again cannot apply it twice.
    throw new ApiError(0, {
      error: "We couldn't reach Veronica. Please check your internet connection and try again.",
      code: 'offline',
    });
  }
  if (key) pendingIds.delete(key);
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/login') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(response.status, (data as ApiErrorBody) ?? {});
  }
  return data as T;
}

const qs = (params: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const api = {
  session: () => request<{ authRequired: boolean; authenticated: boolean }>('GET', '/api/session'),
  login: (password: string) => request<{ authenticated: boolean }>('POST', '/api/login', { password }),
  logout: () => request<{ authenticated: boolean }>('POST', '/api/logout', {}),

  settings: () => request<Settings>('GET', '/api/settings'),
  time: () => request<BusinessTime>('GET', '/api/time'),
  saveSettings: (input: Partial<Settings> & WriteGuard) => request<Settings>('PUT', '/api/settings', input),

  clients: (search = '', archived = false) =>
    request<Client[]>('GET', `/api/clients${qs({ search, archived: archived ? 'true' : undefined })}`),
  client: (id: number) => request<ClientWithAppointments>('GET', `/api/clients/${id}`),
  createClient: (input: ClientInput) => request<Client>('POST', '/api/clients', input),
  updateClient: (id: number, input: ClientInput & WriteGuard) => request<Client>('PUT', `/api/clients/${id}`, input),
  archiveClient: (id: number, today: string, guard: WriteGuard = {}) =>
    request<Client>('POST', `/api/clients/${id}/archive`, { today, ...guard }),
  restoreClient: (id: number, guard: WriteGuard = {}) => request<Client>('POST', `/api/clients/${id}/restore`, { ...guard }),

  appointments: (from: string, to: string) => request<Appointment[]>('GET', `/api/appointments${qs({ from, to })}`),
  appointment: (id: number) => request<Appointment>('GET', `/api/appointments/${id}`),
  nextAfter: (date: string) => request<{ appointment: Appointment | null }>('GET', `/api/appointments/next${qs({ after: date })}`),
  unpaid: () => request<Appointment[]>('GET', '/api/appointments/unpaid'),
  createAppointment: (input: NewAppointmentInput) => request<CreateAppointmentResult>('POST', '/api/appointments', input),
  updateAppointment: (id: number, input: UpdateAppointmentInput & WriteGuard & { today?: string }) =>
    request<Appointment>('PUT', `/api/appointments/${id}`, input),
  setStatus: (id: number, status: AppointmentStatus, allowConflict = false, guard: WriteGuard = {}) =>
    request<Appointment>('POST', `/api/appointments/${id}/status`, { status, allowConflict, ...guard }),
  /** Mark paid (received on `paidOn`, default today) or unpaid. `requestId` makes a retry safe. */
  setPayment: (id: number, paymentStatus: PaymentStatus, options: { paidOn?: string } & WriteGuard = {}) =>
    request<Appointment>('POST', `/api/appointments/${id}/payment`, { paymentStatus, ...options }),
  correctPaymentDate: (id: number, input: PaymentDateInput & WriteGuard) =>
    request<Appointment>('POST', `/api/appointments/${id}/payment-date`, input),
  payments: (id: number) => request<PaymentEvent[]>('GET', `/api/appointments/${id}/payments`),
  finance: (period: Period, date: string) => request<FinanceReport>('GET', `/api/finance${qs({ period, date })}`),
  stopRepeating: (id: number, today: string, guard: WriteGuard = {}) =>
    request<{ appointment: Appointment; removed: number }>('POST', `/api/appointments/${id}/stop-repeating`, { today, ...guard }),
};

/** The business calendar (SUP-3): its time zone, whether the owner chose it, and today/tomorrow on it. */
export interface BusinessTime {
  timeZone: string;
  chosen: boolean;
  today: string;
  tomorrow: string;
}

export interface FinanceLine {
  appointmentId: number;
  date: string;
  time: string;
  clientName: string;
  status: AppointmentStatus;
  priceCents: number | null;
  paymentStatus: PaymentStatus;
  paidOn: string | null;
  inPeriod: boolean;
  receivedInPeriod: boolean;
}

export interface FinanceReport {
  range: PeriodRange;
  today: string;
  summary: FinanceSummary;
  lines: FinanceLine[];
}

/** Address of the CSV download for a period (a plain link, so the browser saves the file). */
export const financeCsvUrl = (period: Period, date: string) => `/api/finance/export.csv${qs({ period, date })}`;

/** A random id for each form submission (protects against double submits). */
export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export function errorMessage(error: unknown): string {
  if (isStale(error)) return 'This was changed on another device, so your change was not saved. The latest version is now shown.';
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Please try again.';
}
