import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Settings } from '../../shared/types';
import { addDays, formatDuration } from '../../shared/dates';
import {
  appointmentTemplateValues,
  DEFAULT_ON_MY_WAY_TEMPLATE,
  DEFAULT_REMINDER_TEMPLATE,
  fillTemplate,
  messageSize,
} from '../../shared/templates';
import { checkName, checkPhone, checkTemplate } from '../../shared/validation';
import { api, ApiError, errorMessage, isStale } from '../api';
import { DURATION_CHOICES } from '../components/AppointmentForm';
import { Field, FormError, StaleNotice } from '../components/Field';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ErrorState, Loading } from '../components/States';
import { useToast } from '../components/Toast';
import { useBusinessTime, useChange, useSettings, useToday } from '../hooks';
import { supportedTimeZones, systemTimeZone, timeZoneChoices } from '../../shared/businessTime';
import { InstallSection } from '../pwa/InstallSection';
import { OfflineSettingsSection, useConfirmDiscardPending } from '../offline/OfflineSettings';
import { clearOffline } from '../offline/store';

/** Every time zone this browser can list, for the "Other time zones" group (read once). */
const SUPPORTED_TIME_ZONES = supportedTimeZones();

export function SettingsPage() {
  const settings = useSettings();
  return (
    <div className="page page-settings">
      <header className="page-header">
        <h1 className="page-title">Settings</h1>
      </header>
      {settings.isPending && <Loading />}
      {settings.isError && settings.data === undefined && <ErrorState error={settings.error} onRetry={() => settings.refetch()} />}
      {settings.data !== undefined && <SettingsForm settings={settings.data} />}
      <MoneySection />
      <BackupSection />
      <InstallSection />
      <OfflineSettingsSection />
      <SignOutSection />
    </div>
  );
}

type Errors = Partial<Record<'businessName' | 'ownerName' | 'businessPhone' | 'reminderTemplate' | 'onMyWayTemplate' | 'timeZone', string>>;

function settingsValues(settings: Settings, zoneInUse: string) {
  return {
    businessName: settings.businessName,
    ownerName: settings.ownerName,
    businessPhone: settings.businessPhone ?? '',
    defaultDurationMinutes: settings.defaultDurationMinutes,
    reminderTemplate: settings.reminderTemplate,
    onMyWayTemplate: settings.onMyWayTemplate,
    timeZone: settings.timeZone ?? zoneInUse,
  };
}

function SettingsForm({ settings }: { settings: Settings }) {
  const toast = useToast();
  const today = useToday();
  const businessTime = useBusinessTime();
  // Until the owner chooses, the zone in use is the server's; the list starts on it.
  const zoneInUse = businessTime.data?.timeZone ?? systemTimeZone();
  const [values, setValues] = useState(() => settingsValues(settings, zoneInUse));
  // What the form showed when it started from `base`, to tell an untouched form from an edited one.
  const [startValues, setStartValues] = useState(values);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  // The version this form started from; a save is refused if another device saved Settings since.
  const [base, setBase] = useState(settings);
  const [latest, setLatest] = useState<Settings | null>(null);
  const save = useChange((input: typeof values) => api.saveSettings({ ...input, expectedRevision: base.revision }));
  const startFrom = (record: Settings) => {
    const next = settingsValues(record, zoneInUse);
    setValues(next);
    setStartValues(next);
    setBase(record);
  };
  const loadLatest = () => {
    if (!latest) return;
    startFrom(latest);
    setLatest(null);
  };
  // Settings saved on another device arrive with the regular refresh. An untouched form follows them;
  // a form being edited keeps what is typed (the save is then refused as stale, with Load Latest).
  const pristine = JSON.stringify(values) === JSON.stringify(startValues);
  if (settings.revision > base.revision && pristine) {
    // Adjusting state while rendering (React's pattern for following a changed prop): runs once per change.
    startFrom(settings);
  }
  const deviceZone = systemTimeZone();
  // Every zone this screen has used (saved, in use, selected) stays on the list while it is open, even one
  // the browser does not list (an alias): selecting or saving another zone never makes it unavailable.
  const [usedZones, setUsedZones] = useState<string[]>([]);
  const newlyUsed = [startValues.timeZone, values.timeZone, zoneInUse].filter(
    (zone, index, all) => zone && all.indexOf(zone) === index && !usedZones.includes(zone),
  );
  if (newlyUsed.length > 0) setUsedZones([...usedZones, ...newlyUsed]); // adjusting state while rendering, once per new zone
  const zoneChoices = timeZoneChoices([...usedZones, ...newlyUsed], SUPPORTED_TIME_ZONES);

  const set = <K extends keyof typeof values>(field: K, value: (typeof values)[K]) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const example = appointmentTemplateValues({
    clientName: 'Alex Sample',
    date: addDays(today, 1),
    time: '10:00',
    businessName: values.businessName,
  });

  const durations = DURATION_CHOICES.includes(values.defaultDurationMinutes)
    ? DURATION_CHOICES
    : [...DURATION_CHOICES, values.defaultDurationMinutes].sort((a, b) => a - b);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const found: Errors = {};
    const name = checkName(values.businessName, 'business name');
    if (!name.ok) found.businessName = name.error;
    const phone = checkPhone(values.businessPhone);
    if (!phone.ok) found.businessPhone = phone.error;
    const reminder = checkTemplate(values.reminderTemplate, 'reminder message');
    if (!reminder.ok) found.reminderTemplate = reminder.error;
    const onMyWay = checkTemplate(values.onMyWayTemplate, '"On my way" message');
    if (!onMyWay.ok) found.onMyWayTemplate = onMyWay.error;
    setErrors(found);
    setFormError(null);
    const firstBad = Object.keys(found)[0];
    if (firstBad) {
      document.querySelector<HTMLElement>(`[data-field="settings-${firstBad}"]`)?.focus();
      return;
    }
    save.mutate(values, {
      onSuccess: (saved) => {
        startFrom(saved);
        toast.success('Settings saved.');
      },
      onError: (error) => {
        if (isStale(error)) setLatest(error.latest as Settings);
        else if (error instanceof ApiError && error.field) setErrors({ [error.field]: error.message });
        else setFormError(errorMessage(error));
      },
    });
  };

  return (
    <form className="form settings-form" onSubmit={onSubmit} noValidate>
      <section className="card settings-section" aria-labelledby="business-heading">
        <h2 id="business-heading" className="section-label">
          Business
        </h2>
        <p className="muted">
          If the business changes hands, update these. Clients, cleanings and payment history are never affected.
        </p>
        <Field label="Business name" error={errors.businessName}>
          {(props) => (
            <input
              {...props}
              data-field="settings-businessName"
              className="input"
              value={values.businessName}
              onChange={(event) => set('businessName', event.target.value)}
            />
          )}
        </Field>
        <Field label="Owner name" optional error={errors.ownerName}>
          {(props) => (
            <input
              {...props}
              data-field="settings-ownerName"
              className="input"
              value={values.ownerName}
              onChange={(event) => set('ownerName', event.target.value)}
            />
          )}
        </Field>
        <Field label="Business phone" optional error={errors.businessPhone}>
          {(props) => (
            <input
              {...props}
              data-field="settings-businessPhone"
              className="input"
              type="tel"
              inputMode="tel"
              value={values.businessPhone}
              onChange={(event) => set('businessPhone', event.target.value)}
            />
          )}
        </Field>
      </section>

      <section className="card settings-section" aria-labelledby="scheduling-heading">
        <h2 id="scheduling-heading" className="section-label">
          Scheduling
        </h2>
        <Field
          label="How long a cleaning usually takes"
          hint="New cleanings block out this much time, so Veronica can warn you about double bookings."
        >
          {(props) => (
            <select
              {...props}
              className="input"
              value={values.defaultDurationMinutes}
              onChange={(event) => set('defaultDurationMinutes', Number(event.target.value))}
            >
              {durations.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {formatDuration(minutes)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field
          label="Business time zone"
          error={errors.timeZone}
          hint={
            `Today and Tomorrow follow this time zone on every phone and computer, wherever they are.` +
            (settings.timeZone ? '' : ' Not chosen yet: Veronica is using the server’s time zone.') +
            (deviceZone !== values.timeZone ? ` This device is set to ${deviceZone.replace(/_/g, ' ')}.` : '')
          }
        >
          {(props) => (
            <select
              {...props}
              data-field="settings-timeZone"
              className="input"
              value={values.timeZone}
              onChange={(event) => set('timeZone', event.target.value)}
            >
              <optgroup label="Common time zones">
                {zoneChoices.common.map((choice) => (
                  <option key={choice.zone} value={choice.zone}>
                    {choice.label}
                  </option>
                ))}
              </optgroup>
              {zoneChoices.other.length > 0 && (
                <optgroup label="Other time zones">
                  {zoneChoices.other.map((choice) => (
                    <option key={choice.zone} value={choice.zone}>
                      {choice.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
        </Field>
      </section>

      <section className="card settings-section" aria-labelledby="messages-heading">
        <h2 id="messages-heading" className="section-label">
          Messages
        </h2>
        <p className="muted">
          These words are replaced automatically: <code>{'{client}'}</code> <code>{'{date}'}</code>{' '}
          <code>{'{time}'}</code> <code>{'{business}'}</code>
        </p>
        <Field label="Customer reminder" error={errors.reminderTemplate}>
          {(props) => (
            <textarea
              {...props}
              data-field="settings-reminderTemplate"
              className="input"
              rows={4}
              value={values.reminderTemplate}
              onChange={(event) => set('reminderTemplate', event.target.value)}
            />
          )}
        </Field>
        <p className="preview">
          <span className="preview-label">Example:</span> {fillTemplate(values.reminderTemplate, example)}
          <MessageSizeNote text={fillTemplate(values.reminderTemplate, example)} />
        </p>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => set('reminderTemplate', DEFAULT_REMINDER_TEMPLATE)}>
          Use the original wording
        </button>

        <Field label="On My Way" error={errors.onMyWayTemplate}>
          {(props) => (
            <textarea
              {...props}
              data-field="settings-onMyWayTemplate"
              className="input"
              rows={3}
              value={values.onMyWayTemplate}
              onChange={(event) => set('onMyWayTemplate', event.target.value)}
            />
          )}
        </Field>
        <p className="preview">
          <span className="preview-label">Example:</span> {fillTemplate(values.onMyWayTemplate, example)}
          <MessageSizeNote text={fillTemplate(values.onMyWayTemplate, example)} />
        </p>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => set('onMyWayTemplate', DEFAULT_ON_MY_WAY_TEMPLATE)}>
          Use the original wording
        </button>
      </section>

      {latest && <StaleNotice onLoadLatest={loadLatest} />}
      <FormError message={formError} />
      <div className="settings-save">
        <button type="submit" className="btn btn-primary btn-huge" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save Settings'}
        </button>
      </div>
    </form>
  );
}

/** "About 120 characters, 1 text" so the owner can keep reminders short. */
function MessageSizeNote({ text }: { text: string }) {
  const size = messageSize(text);
  if (!size.parts) return null;
  return (
    <span className="preview-size">
      {' '}
      ({size.characters} characters{size.parts > 1 ? `, may arrive as ${size.parts} texts` : ', 1 text'}
      {size.unicode ? '; emoji or special characters make texts shorter' : ''})
    </span>
  );
}

function MoneySection() {
  return (
    <section className="card settings-section" aria-labelledby="money-settings-heading">
      <h2 id="money-settings-heading" className="section-label">
        Money
      </h2>
      <p className="muted">Money received and still unpaid for any day, week, month or year. Print it or download a CSV.</p>
      <Link className="btn btn-secondary btn-large" to="/money">
        <Icon name="dollar" />
        See Money Summary
      </Link>
    </section>
  );
}

function BackupSection() {
  return (
    <section className="card settings-section" aria-labelledby="backup-heading">
      <h2 id="backup-heading" className="section-label">
        Backup
      </h2>
      <p className="muted">Download a copy of all your clients, cleanings and settings. Keep it somewhere safe.</p>
      <a className="btn btn-secondary btn-large" href="/api/backup" download>
        <Icon name="download" />
        Download Backup
      </a>
    </section>
  );
}

function SignOutSection() {
  const session = useQuery({ queryKey: ['session'], queryFn: api.session, staleTime: Infinity });
  const confirmDiscard = useConfirmDiscardPending();
  if (!session.data?.authRequired) return null;
  const signOut = async () => {
    // Offline data and queued changes belong to this signed-in device: delete them first (warned if unsent).
    if (!(await confirmDiscard('Signing Out'))) return;
    await clearOffline();
    await api.logout().catch(() => undefined);
    window.location.href = '/';
  };
  return (
    <section className="card settings-section" aria-labelledby="signout-heading">
      <h2 id="signout-heading" className="section-label">
        This device
      </h2>
      <p className="muted">Sign out if this is a shared or borrowed computer. Signing out also deletes any offline schedule saved on this device.</p>
      <button type="button" className="btn btn-secondary btn-large" onClick={signOut}>
        Sign Out
      </button>
    </section>
  );
}
