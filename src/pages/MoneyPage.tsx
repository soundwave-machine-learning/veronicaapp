import { Link, useSearchParams } from 'react-router-dom';
import { formatDateLong, formatDateShortWithYear, formatMonthYear, formatWeekRange, isValidDate } from '../../shared/dates';
import { isPeriod, PERIOD_LABELS, PERIODS, shiftPeriod, type FinanceSummary, type Period, type PeriodRange } from '../../shared/finance';
import { STATUS_LABELS } from '../../shared/types';
import { formatPrice } from '../../shared/validation';
import { financeCsvUrl, type FinanceLine } from '../api';
import { Icon } from '../components/Icon';
import { ErrorState, Loading } from '../components/States';
import { useBusinessToday, useFinance } from '../hooks';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function periodTitle(range: PeriodRange): string {
  switch (range.period) {
    case 'day':
      return formatDateLong(range.from);
    case 'week':
      return formatWeekRange(range.from);
    case 'month':
      return formatMonthYear(range.from);
    case 'year':
      return range.from.slice(0, 4);
  }
}

const THIS_PERIOD: Record<Period, string> = { day: 'Today', week: 'This Week', month: 'This Month', year: 'This Year' };
/** How the period reads inside a sentence. */
const IN_PERIOD: Record<Period, string> = { day: 'on this day', week: 'this week', month: 'this month', year: 'this year' };
const SERVICE_HEADING: Record<Period, string> = {
  day: 'Cleanings on This Day',
  week: 'Cleanings This Week',
  month: 'Cleanings This Month',
  year: 'Cleanings This Year',
};

/**
 * Money for a day, week, month or year (Sprint-03). Reached from Today's Money and Settings, so the four main
 * destinations stay as they are. Operational summary only, not accounting or a tax statement.
 */
export function MoneyPage() {
  const today = useBusinessToday();
  const [params, setParams] = useSearchParams();
  const periodParam = params.get('period');
  const period: Period = isPeriod(periodParam) ? periodParam : 'month';
  const dateParam = params.get('date');
  const date = dateParam && isValidDate(dateParam) ? dateParam : today;
  const report = useFinance(period, date);

  const go = (next: { period?: Period; date?: string }) => {
    const search = new URLSearchParams(params);
    if (next.period) search.set('period', next.period);
    if (next.date) search.set('date', next.date);
    setParams(search, { replace: true });
  };
  const step = (direction: 1 | -1) => go({ date: shiftPeriod(period, date, direction).from });
  const range = report.data?.range ?? shiftPeriod(period, date, 0);
  const noun = PERIOD_LABELS[period].toLowerCase();

  return (
    <div className="page page-money">
      <header className="money-header">
        <div>
          <h1 className="page-title">Money</h1>
          <p className="muted money-disclaimer">An operational summary from Veronica, not a tax statement.</p>
        </div>
        <div className="money-controls no-print">
          <div className="segmented" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button key={p} type="button" aria-pressed={period === p} onClick={() => go({ period: p })}>
                {PERIOD_LABELS[p]}
              </button>
            ))}
          </div>
          <div className="button-group" role="group" aria-label={`Move through the ${noun}s`}>
            <button type="button" className="btn btn-secondary" onClick={() => step(-1)}>
              <Icon name="back" />
              Previous
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => go({ date: today })}>
              {THIS_PERIOD[period]}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => step(1)}>
              Next
              <Icon name="forward" />
            </button>
          </div>
        </div>
      </header>

      <h2 className="money-period-title" aria-live="polite">
        {periodTitle(range)}
      </h2>

      {report.isPending && <Loading />}
      {report.isError && report.data === undefined && <ErrorState error={report.error} onRetry={() => report.refetch()} />}
      {report.data !== undefined && <MoneyReport summary={report.data.summary} lines={report.data.lines} period={period} />}

      <div className="button-row money-actions no-print">
        <a className="btn btn-secondary btn-large" href={financeCsvUrl(period, date)} download>
          <Icon name="download" />
          Download CSV
        </a>
        <button type="button" className="btn btn-secondary btn-large" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <p className="muted money-help no-print">
        The CSV has cleaning dates, client names, prices and payment dates only, never addresses, phone numbers or notes.
        Nothing is shared automatically.
      </p>
    </div>
  );
}

function MoneyReport({ summary: s, lines, period }: { summary: FinanceSummary; lines: FinanceLine[]; period: Period }) {
  const inPeriod = IN_PERIOD[period];
  const received = lines.filter((l) => l.receivedInPeriod).sort((a, b) => (a.paidOn ?? '').localeCompare(b.paidOn ?? ''));
  const unpaid = lines.filter((l) => l.inPeriod && l.status !== 'canceled' && l.paymentStatus === 'unpaid' && l.priceCents !== null);
  return (
    <div className="money-grid">
      <section className="card money-card" aria-labelledby="received-heading">
        <h3 id="received-heading" className="section-label">
          Money Received
        </h3>
        <p className="money-big">{formatPrice(s.receivedCents)}</p>
        <div className="money-notes">
          <p>
            {s.receivedCount === 0
              ? `No payments were received ${inPeriod}.`
              : `${plural(s.receivedCount, 'payment', 'payments')} received ${inPeriod}, counted by the date the money arrived.`}
          </p>
          {s.receivedInAdvanceCount > 0 && (
            <p>
              {formatPrice(s.receivedInAdvanceCents)} of it was paid in advance for{' '}
              {s.receivedInAdvanceCount === 1 ? 'a later cleaning' : `${s.receivedInAdvanceCount} later cleanings`}.
            </p>
          )}
          {s.receivedUnpricedCount > 0 && <p>{plural(s.receivedUnpricedCount, 'payment has', 'payments have')} no price, so no amount is added.</p>}
        </div>
      </section>

      <section className="card money-card" aria-labelledby="service-heading">
        <h3 id="service-heading" className="section-label">
          {SERVICE_HEADING[period]}{' '}
          <span className="section-label-note">{plural(s.serviceCount, 'cleaning', 'cleanings')}</span>
        </h3>
        <dl className="details money-details">
          <div>
            <dt>Expected</dt>
            <dd>{formatPrice(s.expectedCents)}</dd>
          </div>
          <div>
            <dt>Marked paid</dt>
            <dd>{formatPrice(s.markedPaidCents)}</dd>
          </div>
          <div>
            <dt>Still unpaid</dt>
            <dd className={s.stillUnpaidCents > 0 ? 'money-unpaid text-unpaid' : 'money-unpaid'}>{formatPrice(s.stillUnpaidCents)}</dd>
          </div>
        </dl>
        <div className="money-notes">
          <p>Counted by each cleaning's own date. Canceled cleanings are left out.</p>
          {s.unpricedCount > 0 && <p>{plural(s.unpricedCount, 'cleaning has', 'cleanings have')} no price, so not counted.</p>}
          {s.unknownDateCount > 0 && (
            <p>
              {plural(s.unknownDateCount, 'payment', 'payments')} ({formatPrice(s.unknownDateCents)}) {s.unknownDateCount === 1 ? 'was' : 'were'}{' '}
              marked paid before Veronica kept payment dates, so {s.unknownDateCount === 1 ? 'it is' : 'they are'} not in any money received
              total. You can add the date on the cleaning.
            </p>
          )}
          {s.canceledPaidCount > 0 && (
            <p>
              {s.canceledPaidCount === 1 ? 'A canceled cleaning is' : `${s.canceledPaidCount} canceled cleanings are`} still marked paid (
              {formatPrice(s.canceledPaidCents)}). It counts as received until you mark it unpaid (refund).
            </p>
          )}
        </div>
      </section>

      <section className="money-list" aria-labelledby="received-list-heading">
        <h3 id="received-list-heading" className="section-label">
          Payments Received
        </h3>
        {received.length === 0 ? (
          <p className="muted">None {inPeriod}.</p>
        ) : (
          <ul className="simple-list">
            {received.map((l) => (
              <li key={l.appointmentId}>
                <Link to={`/appointments/${l.appointmentId}`} className="simple-row">
                  <span className="simple-row-main">{l.clientName}</span>
                  <span className="simple-row-detail">
                    Received {formatDateShortWithYear(l.paidOn!)} · {formatPrice(l.priceCents)}
                    {l.inPeriod ? '' : ` · cleaning ${formatDateShortWithYear(l.date)}`}
                    {l.status === 'canceled' ? ' · canceled' : ''}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="money-list" aria-labelledby="unpaid-list-heading">
        <h3 id="unpaid-list-heading" className="section-label">
          Still Unpaid
        </h3>
        {unpaid.length === 0 ? (
          <p className="muted">Nothing unpaid for these cleanings.</p>
        ) : (
          <ul className="simple-list">
            {unpaid.map((l) => (
              <li key={l.appointmentId}>
                <Link to={`/appointments/${l.appointmentId}`} className="simple-row">
                  <span className="simple-row-main">{l.clientName}</span>
                  <span className="simple-row-detail">
                    {formatDateShortWithYear(l.date)} · {formatPrice(l.priceCents)} · {STATUS_LABELS[l.status]}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
