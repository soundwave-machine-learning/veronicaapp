import { useState, type FormEvent } from 'react';
import type { Appointment, PaymentEvent } from '../../shared/types';
import { addDays, formatDateShort, formatDateShortWithYear } from '../../shared/dates';
import { formatPrice } from '../../shared/validation';
import { api, ApiError, errorMessage } from '../api';
import { useBusinessToday, useChange, usePayments } from '../hooks';
import { Dialog } from './Dialog';
import { Field, FormError } from './Field';
import { useToast } from './Toast';

/** "today", "yesterday" or "Tue, Dec 1" (with the year when it is not this year). */
export function receivedDateLabel(date: string, today: string): string {
  if (date === today) return 'today';
  if (date === addDays(today, -1)) return 'yesterday';
  return date.slice(0, 4) === today.slice(0, 4) ? formatDateShort(date) : formatDateShortWithYear(date);
}

interface PaymentDateDialogProps {
  appointment: Appointment;
  /** mark: mark paid and say when the money arrived. change: correct (or add) the received date. */
  mode: 'mark' | 'change';
  onClose: () => void;
}

/**
 * Marking a cleaning paid asks one question: when did the money arrive? Today is filled in, so the usual
 * case is one more tap. Earlier dates are allowed (paid late, or paid in advance); future dates are not.
 */
export function PaymentDateDialog({ appointment, mode, onClose }: PaymentDateDialogProps) {
  const today = useBusinessToday();
  const toast = useToast();
  const initial = mode === 'change' && appointment.paidOn ? appointment.paidOn : today;
  const [date, setDate] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // A double tap, or a retry after a lost connection, is recorded once: the API client gives each
  // attempted change its own request id. The revision makes a save from an out-of-date screen fail safely.
  const expectedRevision = appointment.revision;
  const save = useChange(() =>
    mode === 'mark'
      ? // Left as today: let the server use the business date (so a device in another zone cannot shift it).
        api.setPayment(appointment.id, 'paid', { paidOn: date === today ? undefined : date, expectedRevision })
      : api.correctPaymentDate(appointment.id, { paidOn: date, expectedPaidOn: appointment.paidOn, expectedRevision }),
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFormError(null);
    if (!date) return setError('Please choose the date the money arrived.');
    if (date > today) return setError('The payment date cannot be in the future.');
    save.mutate(undefined, {
      onSuccess: (updated) => {
        const when = updated.paidOn ? receivedDateLabel(updated.paidOn, today) : null;
        toast.success(
          mode === 'mark'
            ? `Marked as paid.${when ? ` Received ${when}.` : ''}`
            : `Payment date changed${when ? ` to ${when}` : ''}.`,
        );
        onClose();
      },
      onError: (failure) => {
        if (failure instanceof ApiError && failure.field === 'paidOn' && failure.status === 400) setError(failure.message);
        else setFormError(errorMessage(failure));
      },
    });
  };

  const price = appointment.priceCents !== null ? formatPrice(appointment.priceCents) : null;
  return (
    <Dialog
      open
      size="small"
      title={mode === 'mark' ? 'Mark as Paid' : 'Change Payment Date'}
      description={`${appointment.client.name} · cleaning ${formatDateShortWithYear(appointment.date)}${price ? ` · ${price}` : ''}`}
      onClose={onClose}
    >
      <form className="form payment-form" onSubmit={submit} noValidate>
        <Field label="Money received on" error={error ?? undefined} hint="Choose an earlier day if it was paid late or in advance.">
          {(props) => (
            <input
              {...props}
              type="date"
              className="input"
              value={date}
              max={today}
              min="2000-01-01"
              required
              onChange={(event) => setDate(event.target.value)}
            />
          )}
        </Field>
        <div className="chip-row">
          <button type="button" className={`chip${date === today ? ' is-on' : ''}`} onClick={() => setDate(today)}>
            Today
          </button>
          <button
            type="button"
            className={`chip${date === addDays(today, -1) ? ' is-on' : ''}`}
            onClick={() => setDate(addDays(today, -1))}
          >
            Yesterday
          </button>
        </div>
        <FormError message={formError} />
        <div className="button-row">
          <button type="submit" className="btn btn-large btn-money" disabled={save.isPending}>
            {mode === 'mark' ? 'Mark Paid' : 'Save Date'}
          </button>
          <button type="button" className="btn btn-large btn-secondary" onClick={onClose}>
            Go Back
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const EVENT_LABELS: Record<PaymentEvent['kind'], string> = {
  paid: 'Marked paid',
  unpaid: 'Marked unpaid',
  date_changed: 'Payment date changed',
};

function eventDetail(event: PaymentEvent, today: string): string {
  const date = (value: string | null) => (value ? receivedDateLabel(value, today) : 'not recorded');
  if (event.kind === 'paid') return `received ${date(event.paidOn)}`;
  if (event.kind === 'unpaid') return event.previousPaidOn ? `had been received ${date(event.previousPaidOn)}` : 'received date had not been recorded';
  return `from ${date(event.previousPaidOn)} to ${date(event.paidOn)}`;
}

/** When the change was recorded, in this device's local time ("Dec 7, 3:05 PM"). */
function recordedAt(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/** Every mark, reversal and date change for one cleaning, oldest first. */
export function PaymentHistory({ appointmentId }: { appointmentId: number }) {
  const today = useBusinessToday();
  const history = usePayments(appointmentId);
  if (!history.data?.length) return null;
  return (
    <details className="payment-history">
      <summary>Payment history ({history.data.length})</summary>
      <ol className="payment-history-list">
        {history.data.map((event) => (
          <li key={event.id}>
            <strong>{EVENT_LABELS[event.kind]}</strong>, {eventDetail(event, today)}
            {event.amountCents !== null && ` · ${formatPrice(event.amountCents)}`}
            <span className="muted"> · recorded {recordedAt(event.createdAt)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
