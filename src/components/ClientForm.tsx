import { useState, type FormEvent } from 'react';
import type { Client, ClientInput } from '../../shared/types';
import { formatDuration } from '../../shared/dates';
import { checkName, checkPhone, checkPrice, priceInputValue } from '../../shared/validation';
import { api, ApiError, errorMessage, isStale } from '../api';
import { useChange, useSettings } from '../hooks';
import { DURATION_CHOICES } from './AppointmentForm';
import { Dialog } from './Dialog';
import { Field, FormError, StaleNotice } from './Field';
import { useToast } from './Toast';

interface ClientFormDialogProps {
  client?: Client;
  onClose: () => void;
  onSaved?: (client: Client) => void;
}

type Errors = Partial<Record<keyof ClientInput, string>>;

interface FormValues {
  name: string;
  phone: string;
  address: string;
  notes: string;
  preferences: string;
  defaultPrice: string;
  /** '' = not set (use the business default). */
  defaultDurationMinutes: string;
}

function formValues(client?: Client): FormValues {
  return {
    name: client?.name ?? '',
    phone: client?.phone ?? '',
    address: client?.address ?? '',
    notes: client?.notes ?? '',
    preferences: client?.preferences ?? '',
    defaultPrice: priceInputValue(client?.defaultPriceCents),
    defaultDurationMinutes: client?.defaultDurationMinutes ? String(client.defaultDurationMinutes) : '',
  };
}

/** Add a client or edit their details. Only the name is required. */
export function ClientFormDialog({ client, onClose, onSaved }: ClientFormDialogProps) {
  const toast = useToast();
  const { data: settings } = useSettings();
  const [values, setValues] = useState<FormValues>(() => formValues(client));
  // The version this form started from; a save is refused if another device changed the client since.
  const [base, setBase] = useState(client);
  const [latest, setLatest] = useState<Client | null>(null);
  const savedLength = client?.defaultDurationMinutes ?? null;
  const lengthChoices = savedLength && !DURATION_CHOICES.includes(savedLength) ? [...DURATION_CHOICES, savedLength].sort((a, b) => a - b) : DURATION_CHOICES;
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const save = useChange((input: ClientInput) =>
    client ? api.updateClient(client.id, { ...input, expectedRevision: base?.revision }) : api.createClient(input),
  );
  const loadLatest = () => {
    if (!latest) return;
    setValues(formValues(latest));
    setBase(latest);
    setLatest(null);
  };

  const set = (field: keyof FormValues) => (value: string) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const focus = (field: string) =>
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-field="client-${field}"]`)?.focus(), 0);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const found: Errors = {};
    const n = checkName(values.name);
    if (!n.ok) found.name = n.error;
    const p = checkPhone(values.phone);
    if (!p.ok) found.phone = p.error;
    const d = checkPrice(values.defaultPrice);
    if (!d.ok) found.defaultPrice = d.error;
    setErrors(found);
    setFormError(null);
    const firstBad = (['name', 'phone', 'defaultPrice'] as const).find((field) => found[field]);
    if (firstBad) return focus(firstBad);

    const input: ClientInput = {
      ...values,
      defaultDurationMinutes: values.defaultDurationMinutes ? Number(values.defaultDurationMinutes) : null,
    };
    save.mutate(input, {
      onSuccess: (saved) => {
        toast.success(client ? `Saved changes for ${saved.name}.` : `${saved.name} added to your clients.`);
        onSaved?.(saved);
        onClose();
      },
      onError: (error) => {
        if (isStale(error)) return setLatest(error.latest as Client);
        if (error instanceof ApiError && error.field && error.field in values) {
          setErrors({ [error.field]: error.message });
          return focus(error.field);
        }
        setFormError(errorMessage(error));
      },
    });
  };

  return (
    <Dialog open title={client ? 'Edit Client' : 'Add Client'} onClose={onClose}>
      <form className="form" onSubmit={onSubmit} noValidate>
        <Field label="Name" error={errors.name}>
          {(props) => (
            <input
              {...props}
              data-field="client-name"
              className="input input-large"
              autoComplete="off"
              autoCapitalize="words"
              value={values.name}
              onChange={(event) => set('name')(event.target.value)}
            />
          )}
        </Field>
        <Field label="Phone" optional error={errors.phone}>
          {(props) => (
            <input
              {...props}
              data-field="client-phone"
              className="input"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              placeholder="(555) 123-4567"
              value={values.phone}
              onChange={(event) => set('phone')(event.target.value)}
            />
          )}
        </Field>
        <Field label="Address" optional error={errors.address}>
          {(props) => (
            <input
              {...props}
              data-field="client-address"
              className="input"
              autoComplete="off"
              value={values.address}
              onChange={(event) => set('address')(event.target.value)}
            />
          )}
        </Field>
        <Field label="Usual price" optional error={errors.defaultPrice} hint="Used for new cleanings for this client.">
          {(props) => (
            <div className="input-money">
              <span aria-hidden="true">$</span>
              <input
                {...props}
                data-field="client-defaultPrice"
                className="input"
                inputMode="decimal"
                autoComplete="off"
                value={values.defaultPrice}
                onChange={(event) => set('defaultPrice')(event.target.value)}
              />
            </div>
          )}
        </Field>
        <Field
          label="Usual length"
          optional
          error={errors.defaultDurationMinutes}
          hint="Used for new cleanings for this client. Cleanings already booked keep their length."
        >
          {(props) => (
            <select
              {...props}
              data-field="client-defaultDurationMinutes"
              className="input"
              value={values.defaultDurationMinutes}
              onChange={(event) => set('defaultDurationMinutes')(event.target.value)}
            >
              <option value="">
                {settings ? `Business default (${formatDuration(settings.defaultDurationMinutes)})` : 'Business default'}
              </option>
              {lengthChoices.map((minutes) => (
                <option key={minutes} value={String(minutes)}>
                  {formatDuration(minutes)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label="Cleaning preferences"
          optional
          error={errors.preferences}
          hint="How they like it done: products, rooms, what matters most."
        >
          {(props) => (
            <textarea
              {...props}
              data-field="client-preferences"
              className="input"
              rows={3}
              value={values.preferences}
              onChange={(event) => set('preferences')(event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Client notes"
          optional
          error={errors.notes}
          hint="Private: gate codes, keys, alarm, pets. Shown only to you, never in text messages."
        >
          {(props) => (
            <textarea
              {...props}
              data-field="client-notes"
              className="input"
              rows={4}
              value={values.notes}
              onChange={(event) => set('notes')(event.target.value)}
            />
          )}
        </Field>
        {latest && <StaleNotice onLoadLatest={loadLatest} />}
        <FormError message={formError} />
        <div className="button-row">
          <button type="submit" className="btn btn-primary btn-large" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : client ? 'Save Client' : 'Add Client'}
          </button>
          <button type="button" className="btn btn-secondary btn-large" onClick={onClose}>
            Go Back
          </button>
        </div>
      </form>
    </Dialog>
  );
}
