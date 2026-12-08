import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Appointment } from '../../shared/types';
import {
  addDays,
  formatDateLong,
  formatDateFriendly,
  formatDuration,
  formatMonthDay,
  formatTime,
  formatTimeRange,
  formatDateShort,
  formatWeekday,
} from '../../shared/dates';
import { summarizeDay, workloadLine, type DaySummary } from '../../shared/daySummary';
import { formatPrice } from '../../shared/validation';
import { api, errorMessage } from '../api';
import { AppointmentList, OverlapBadge } from '../components/AppointmentList';
import { overlappingIds } from '../../shared/conflicts';
import { ContactActions } from '../components/ContactActions';
import { Icon } from '../components/Icon';
import { useQuickAdd } from '../components/QuickAdd';
import { ErrorState, Loading } from '../components/States';
import { useToast } from '../components/Toast';
import { useAppointments, useChange, useNextAfter, useSettings, useToday, useUnpaid } from '../hooks';
import { DEFAULT_BUSINESS_NAME } from '../../shared/templates';
import { useMediaQuery, WIDE_QUERY } from '../useMediaQuery';

/** The home screen: today's date, how many cleanings, the next one, the day's list, tomorrow and today's money. */
export function TodayPage() {
  const today = useToday();
  const addCleaning = useQuickAdd();
  const { data: settings } = useSettings();
  const appointments = useAppointments(today, today);
  const list = appointments.data ?? [];
  const active = list.filter((a) => a.status !== 'canceled');
  const done = active.filter((a) => a.status === 'completed').length;
  const next = list.find((a) => a.status === 'scheduled') ?? null;
  const upcoming = useNextAfter(today, appointments.data !== undefined && !next);
  const summary = summarizeDay(list);
  const workload = workloadLine(summary, formatDuration);

  return (
    <div className="page page-today">
      <header className="today-header">
        <p className="today-date">{formatDateLong(today)}</p>
        <div className="today-title-row">
          <div>
            <h1 className="page-title">Today</h1>
            {appointments.data !== undefined && (
              <p className="today-count">
                {active.length === 0
                  ? 'No cleanings today'
                  : `${active.length} ${active.length === 1 ? 'Cleaning' : 'Cleanings'} Today`}
                {done > 0 && <span className="today-done"> · {done} done</span>}
              </p>
            )}
            {appointments.data !== undefined && workload && <p className="today-workload">{workload}</p>}
          </div>
          <button type="button" className="btn btn-primary btn-huge today-add" onClick={() => addCleaning({ date: today })}>
            <Icon name="plus" size={26} />
            Add Cleaning
          </button>
        </div>
      </header>

      {settings && settings.businessName === DEFAULT_BUSINESS_NAME && (
        <div className="notice">
          <p>
            <strong>Welcome to Veronica!</strong> Add your business name and phone in Settings so your text messages sound
            right.
          </p>
          <Link to="/settings" className="btn btn-secondary">
            Open Settings
          </Link>
        </div>
      )}

      {appointments.isPending && <Loading />}
      {appointments.isError && appointments.data === undefined && <ErrorState error={appointments.error} onRetry={() => appointments.refetch()} />}

      {appointments.data !== undefined && (
        <TodaySections
          next={
            <section className="today-next" aria-labelledby="next-heading">
              <h2 id="next-heading" className="section-label">
                Next Cleaning
              </h2>
              {next ? (
                <NextCleaningCard appointment={next} />
              ) : (
                <div className="card next-card next-card-empty">
                  <p className="next-empty-title">
                    {active.length > 0 ? 'All done for today. Nice work!' : 'No cleanings today. Your schedule is clear.'}
                  </p>
                  {upcoming.data?.appointment && (
                    <p className="next-empty-upcoming">
                      Coming up:{' '}
                      <Link to={`/appointments/${upcoming.data.appointment.id}`}>
                        {upcoming.data.appointment.client.name} · {formatDateFriendly(upcoming.data.appointment.date)} at{' '}
                        {formatTime(upcoming.data.appointment.time)}
                      </Link>
                    </p>
                  )}
                </div>
              )}
            </section>
          }
          schedule={
            <section className="today-schedule" aria-labelledby="schedule-heading">
              <h2 id="schedule-heading" className="section-label">
                Today's Schedule
              </h2>
              <AppointmentList
                appointments={list}
                highlightId={next?.id ?? null}
                emptyMessage="No cleanings today. Your schedule is clear."
              />
            </section>
          }
          tomorrow={<TomorrowSection tomorrow={addDays(today, 1)} />}
          money={<TodayMoneySection summary={summary} />}
          unpaid={<UnpaidSection />}
        />
      )}
    </div>
  );
}

interface SectionSlots {
  next: ReactNode;
  schedule: ReactNode;
  tomorrow: ReactNode;
  money: ReactNode;
  unpaid: ReactNode;
}

/**
 * The page order IS the reading order (keyboard Tab, screen readers and the eye all agree):
 * - 1024 px and wider: two columns, "where I'm going" (Next, Tomorrow) and "the day on paper"
 *   (Schedule, Money, Not Paid Yet). Unchanged from the approved Sprint-01 layout.
 * - Narrower: one column, Next, Schedule, Tomorrow, Money, Not Paid Yet, built in that order.
 *   (Sprint-01 reordered these with CSS only, so phones read them in a different order than
 *   shown: defect D-2 / SUP-2.)
 */
function TodaySections({ next, schedule, tomorrow, money, unpaid }: SectionSlots) {
  const wide = useMediaQuery(WIDE_QUERY);
  if (wide) {
    return (
      <div className="today-grid today-grid-wide">
        <div className="today-col today-col-main">
          {next}
          {tomorrow}
        </div>
        <div className="today-col today-col-side">
          {schedule}
          {money}
          {unpaid}
        </div>
      </div>
    );
  }
  return (
    <div className="today-grid">
      {next}
      {schedule}
      {tomorrow}
      {money}
      {unpaid}
    </div>
  );
}

function NextCleaningCard({ appointment }: { appointment: Appointment }) {
  const toast = useToast();
  const complete = useChange((shown: Appointment) => api.setStatus(shown.id, 'completed', false, { expectedRevision: shown.revision }));
  const undo = useChange((done: Appointment) => api.setStatus(done.id, 'scheduled', true, { expectedRevision: done.revision }));

  const markComplete = () =>
    complete.mutate(appointment, {
      onSuccess: (done) =>
        toast.success(`${appointment.client.name}'s cleaning is marked complete.`, {
          label: 'Undo',
          onClick: () => undo.mutate(done),
        }),
      onError: (error) => toast.error(errorMessage(error)),
    });

  return (
    <article className="card next-card" aria-label={`Next cleaning: ${appointment.client.name}`}>
      <Link to={`/appointments/${appointment.id}`} className="next-name">
        {appointment.client.name}
      </Link>
      <p className="next-time">
        <Icon name="clock" /> {formatTimeRange(appointment.time, appointment.durationMinutes)}
      </p>
      {appointment.client.address && (
        <p className="next-address">
          <Icon name="map" /> {appointment.client.address}
        </p>
      )}
      {appointment.client.notes && <ClientNotes notes={appointment.client.notes} />}
      {appointment.client.preferences && (
        <p className="next-notes next-preferences">
          <Icon name="note" />{' '}
          <span>
            <strong className="next-notes-label">Preferences: </strong>
            {appointment.client.preferences}
          </span>
        </p>
      )}
      {appointment.notes && (
        <p className="next-notes">
          <Icon name="note" />{' '}
          <span>
            {appointment.client.notes && <strong className="next-notes-label">Notes for this cleaning: </strong>}
            {appointment.notes}
          </span>
        </p>
      )}
      <ContactActions
        clientId={appointment.client.id}
        clientName={appointment.client.name}
        phone={appointment.client.phone}
        address={appointment.client.address}
        appointment={appointment}
      />
      <button type="button" className="btn btn-success btn-huge btn-block" onClick={markComplete} disabled={complete.isPending}>
        <Icon name="check" size={26} />
        {complete.isPending ? 'Saving…' : 'Complete'}
      </button>
      <Link to={`/appointments/${appointment.id}`} className="next-details-link">
        See all details
        <Icon name="forward" size={18} />
      </Link>
    </article>
  );
}

/** Notes about these clients, which may include gate codes or key locations, are shown as plain text. They are limited to
 *  a few lines here; the appointment page shows them in full. They are never shown in lists or sent in text messages. */
const LONG_NOTES_CHARS = 220;
const LONG_NOTES_LINES = 4;
function ClientNotes({ notes }: { notes: string }) {
  const isLong = notes.length > LONG_NOTES_CHARS || notes.split('\n').length > LONG_NOTES_LINES;
  return (
    <div className="next-client-notes">
      <Icon name="note" />
      <div className="next-client-notes-body">
        <p className="next-client-notes-label">Client notes</p>
        <p className="next-client-notes-text">{notes}</p>
        {isLong && <p className="next-client-notes-more">See all details for the full notes.</p>}
      </div>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const TOMORROW_ROWS = 8;

/** Tomorrow's cleanings, for planning (S1). "Tomorrow" is the day after the Today screen's date, so it follows the same
 *  calendar (month and year ends included). Canceled cleanings are not listed. Client notes are never shown here. */
function TomorrowSection({ tomorrow }: { tomorrow: string }) {
  const appointments = useAppointments(tomorrow, tomorrow);
  const all = appointments.data ?? [];
  const booked = all.filter((a) => a.status !== 'canceled');
  const canceled = all.length - booked.length;
  const overlaps = overlappingIds(booked);
  return (
    <section className="today-tomorrow" aria-labelledby="tomorrow-heading">
      <h2 id="tomorrow-heading" className="section-label">
        Tomorrow{' '}
        <span className="section-label-note">
          {formatWeekday(tomorrow)}, {formatMonthDay(tomorrow)}
          {appointments.data !== undefined && booked.length > 0 && ` · ${plural(booked.length, 'cleaning', 'cleanings')}`}
        </span>
      </h2>
      {appointments.isPending && <p className="empty-inline">Loading tomorrow…</p>}
      {appointments.isError && appointments.data === undefined && <ErrorState error={appointments.error} onRetry={() => appointments.refetch()} />}
      {appointments.data !== undefined && (
        <>
          {booked.length === 0 ? (
            <p className="empty-inline">Nothing booked for tomorrow.</p>
          ) : (
            <ul className="simple-list">
              {booked.slice(0, TOMORROW_ROWS).map((a) => (
                <li key={a.id}>
                  <Link to={`/appointments/${a.id}`} className="simple-row tomorrow-row">
                    <span className="tomorrow-row-text">
                      <span className="simple-row-main">
                        {formatTime(a.time)} · {a.client.name}
                      </span>
                      {a.client.address && <span className="simple-row-detail">{a.client.address}</span>}
                    </span>
                    {(a.status === 'completed' || a.paymentStatus === 'paid' || overlaps.has(a.id)) && (
                      <span className="badge-row">
                        {a.status === 'completed' && <span className="badge badge-completed">Completed</span>}
                        {a.paymentStatus === 'paid' && (
                          <span className="badge badge-paid">{a.status === 'completed' ? 'Paid' : 'Paid in advance'}</span>
                        )}
                        {overlaps.has(a.id) && <OverlapBadge />}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {booked.length > TOMORROW_ROWS && <p className="muted">And {booked.length - TOMORROW_ROWS} more.</p>}
          {canceled > 0 && (
            <p className="muted">{canceled === 1 ? '1 canceled cleaning not shown.' : `${canceled} canceled cleanings not shown.`}</p>
          )}
        </>
      )}
      <Link to={`/calendar?view=week&date=${tomorrow}`} className="next-details-link">
        See tomorrow in the Calendar
        <Icon name="forward" size={18} />
      </Link>
    </section>
  );
}

/** Money for today's cleanings only (S4). "Paid" means marked Paid in Veronica, whenever the money arrived, so this is
 *  never "money received today"; that figure, by received date, is on the Money page (Sprint-03). Canceled cleanings
 *  are left out and cleanings without a price are counted separately. All sums are whole cents (shared/daySummary.ts). */
function TodayMoneySection({ summary }: { summary: DaySummary }) {
  if (summary.total === 0 && summary.canceledPaidCount === 0) return null;
  const allPaid = summary.expectedCents > 0 && summary.unpaidCents === 0 && summary.unpricedCount === 0;
  return (
    <section className="today-money" aria-labelledby="money-heading">
      <h2 id="money-heading" className="section-label">
        Today's Money{' '}
        <span className="section-label-note">
          {summary.total > 0 ? `for today's ${plural(summary.total, 'cleaning', 'cleanings')}` : 'for today'}
        </span>
      </h2>
      <div className="card money-card">
        <dl className="details money-details">
          <div>
            <dt>Expected</dt>
            <dd>{formatPrice(summary.expectedCents)}</dd>
          </div>
          <div>
            <dt>Marked paid</dt>
            <dd>{formatPrice(summary.paidCents)}</dd>
          </div>
          <div>
            <dt>Still unpaid</dt>
            <dd className={summary.unpaidCents > 0 ? 'money-unpaid text-unpaid' : 'money-unpaid'}>
              {formatPrice(summary.unpaidCents)}
            </dd>
          </div>
        </dl>
        <div className="money-notes">
          <p>
            {allPaid
              ? 'Everything for today is marked paid.'
              : 'Expected is the price booked for each cleaning. Paid means marked Paid in Veronica.'}
          </p>
          {summary.unpricedCount > 0 && (
            <p>
              {summary.unpricedCount === 1
                ? '1 cleaning has no price, so it is not counted.'
                : `${summary.unpricedCount} cleanings have no price, so they are not counted.`}
            </p>
          )}
          {summary.canceledPaidCount > 0 && (
            <p>
              {summary.canceledPaidCount === 1
                ? 'A canceled cleaning was marked paid'
                : `${summary.canceledPaidCount} canceled cleanings were marked paid`}
              {summary.canceledPaidCents > 0 ? ` (${formatPrice(summary.canceledPaidCents)}).` : '.'}
            </p>
          )}
          <p>
            <Link to="/money?period=week">See money for the week, month or year</Link>
          </p>
        </div>
      </div>
    </section>
  );
}

/** Finished cleanings that have a price but haven't been paid yet. */
function UnpaidSection() {
  const unpaid = useUnpaid();
  if (!unpaid.data?.length) return null;
  const total = unpaid.data.reduce((sum, a) => sum + (a.priceCents ?? 0), 0);
  return (
    <section className="today-unpaid" aria-labelledby="unpaid-heading">
      <h2 id="unpaid-heading" className="section-label">
        Not Paid Yet <span className="section-label-note">{formatPrice(total)} total</span>
      </h2>
      <ul className="simple-list">
        {unpaid.data.slice(0, 8).map((a) => (
          <li key={a.id}>
            <Link to={`/appointments/${a.id}`} className="simple-row">
              <span className="simple-row-main">{a.client.name}</span>
              <span className="simple-row-detail">
                {formatDateShort(a.date)} · {formatPrice(a.priceCents)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {unpaid.data.length > 8 && <p className="muted">And {unpaid.data.length - 8} more.</p>}
    </section>
  );
}
