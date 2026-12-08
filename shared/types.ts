/** Shapes sent between the server and the browser. */
import type { Repeat, RepeatFrequency } from './recurrence.js';

export const APPOINTMENT_STATUSES = ['scheduled', 'completed', 'canceled'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const PAYMENT_STATUSES = ['unpaid', 'paid'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: 'Scheduled',
  completed: 'Completed',
  canceled: 'Canceled',
};

export const PAYMENT_LABELS: Record<PaymentStatus, string> = {
  unpaid: 'Unpaid',
  paid: 'Paid',
};

export interface Settings {
  businessName: string;
  ownerName: string;
  businessPhone: string | null;
  defaultDurationMinutes: number;
  reminderTemplate: string;
  onMyWayTemplate: string;
  /** The business time zone chosen in Settings (IANA name); null = not chosen, the server's zone is used. */
  timeZone: string | null;
  updatedAt: string;
  /** Goes up by one on every change; sent back as `expectedRevision` so a stale save is refused. */
  revision: number;
}

/**
 * Sent with a change (v1.1 Sprint-06). `expectedRevision`: the revision the screen showed; if the record
 * changed meanwhile, nothing is saved (409 `stale`, with the latest record). `requestId`: one id per
 * attempted change; repeating it has no further effect.
 */
export interface WriteGuard {
  expectedRevision?: number;
  requestId?: string;
}

export interface Client {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  /** Private notes: gate codes, keys, alarm, pets. Shown only to the signed-in owner, never in texts. */
  notes: string | null;
  /** Routine cleaning preferences (products, rooms, priorities). */
  preferences: string | null;
  defaultPriceCents: number | null;
  /** Usual length of this client's cleanings; null means the business default from Settings. */
  defaultDurationMinutes: number | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface SeriesInfo {
  id: number;
  frequency: RepeatFrequency;
  startDate: string;
  endsOn: string | null;
}

export interface Appointment {
  id: number;
  clientId: number;
  seriesId: number | null;
  date: string;
  time: string;
  durationMinutes: number;
  priceCents: number | null;
  notes: string | null;
  status: AppointmentStatus;
  paymentStatus: PaymentStatus;
  /**
   * Business date the money was received (YYYY-MM-DD), as confirmed by the owner. Null when unpaid, and for
   * payments marked before v1.1, whose received date is unknown and never guessed.
   */
  paidOn: string | null;
  /** Exact instant (UTC, ISO) Veronica recorded the payment. Null when unpaid or unknown. */
  paidAt: string | null;
  completedAt: string | null;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  /** Client details come from the client record (never copied). */
  client: Pick<Client, 'id' | 'name' | 'phone' | 'address' | 'notes' | 'preferences' | 'archivedAt'>;
  series: SeriesInfo | null;
}

export const PAYMENT_EVENT_KINDS = ['paid', 'unpaid', 'date_changed'] as const;
export type PaymentEventKind = (typeof PAYMENT_EVENT_KINDS)[number];

/** One line of a cleaning's payment history. */
export interface PaymentEvent {
  id: number;
  appointmentId: number | null;
  kind: PaymentEventKind;
  /** Received date after this change (null after a reversal). */
  paidOn: string | null;
  /** Received date before this change (null if there was none or it was unknown). */
  previousPaidOn: string | null;
  amountCents: number | null;
  /** When the change was recorded (UTC instant). */
  createdAt: string;
}

export interface PaymentInput {
  paymentStatus: PaymentStatus;
  /** Received date when marking paid. Left out = today (business date). */
  paidOn?: string;
  /** Random id per tap; a retried request is applied once. */
  requestId?: string;
}

export interface PaymentDateInput {
  paidOn: string;
  /** The received date the screen showed. If it changed meanwhile, the correction is refused (409). */
  expectedPaidOn?: string | null;
  requestId?: string;
}

export interface ConflictInfo {
  /** The date/time that was being booked when the conflict was found. */
  requestedDate: string;
  requestedTime: string;
  appointment: Appointment;
  /**
   * Free start times on the requested day (same length, and for a repeating cleaning free on every repeat
   * checked), nearest later times first. Worked out from the booked cleanings only; empty when none.
   */
  suggestions?: string[];
}

export interface NewAppointmentInput {
  clientId?: number | null;
  clientName: string;
  date: string;
  time: string;
  address?: string;
  phone?: string;
  price?: string;
  /** Optional length in minutes. When left out, the client's usual length (or the business default) is used. */
  durationMinutes?: number;
  notes?: string;
  repeat?: Repeat;
  /** Random id per form submission; protects against double submits. */
  requestId?: string;
  /** Set after the user saw the conflict warning and chose to book anyway. */
  allowConflict?: boolean;
}

export interface CreateAppointmentResult {
  appointment: Appointment;
  client: Client;
  createdCount: number;
  clientCreated: boolean;
  duplicate: boolean;
}

export interface UpdateAppointmentInput {
  date: string;
  time: string;
  durationMinutes?: number;
  price?: string;
  notes?: string;
  /** For repeating cleanings: change only this one, or this and all later ones. */
  scope?: 'one' | 'future';
  allowConflict?: boolean;
}

export interface ClientInput {
  name: string;
  phone?: string;
  address?: string;
  notes?: string;
  /** Left out = keep the saved value (older screens did not send it). Empty = clear it. */
  preferences?: string;
  defaultPrice?: string;
  /** Left out = keep the saved value. Empty/null = use the business default. */
  defaultDurationMinutes?: number | '' | null;
}

export interface ClientWithAppointments extends Client {
  appointments: Appointment[];
}

export interface ApiErrorBody {
  error: string;
  field?: string;
  conflict?: ConflictInfo;
  code?: string;
  /** With code `stale`: the record as it is now on the server. */
  latest?: unknown;
}
