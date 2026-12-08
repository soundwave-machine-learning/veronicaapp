import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isStale } from './api';
import { todayISO } from '../shared/dates';
import type { Period } from '../shared/finance';
import { businessDates, isValidTimeZone } from '../shared/businessTime';

/**
 * The business calendar from the server (SUP-3): the business time zone and whether the owner chose it.
 * The signed-in app waits for it before drawing any screen (AuthGate), so dates never flash.
 */
export const useBusinessTime = () => useQuery({ queryKey: ['time'], queryFn: api.time, staleTime: 60_000 });

/**
 * Today's date on the BUSINESS calendar: the same on every device at the same moment, wherever the device
 * is and whatever its own clock zone (one shared rule, `businessDates`, also used by the server).
 * Updated automatically if the app stays open past midnight.
 */
export function useToday(): string {
  const time = useBusinessTime();
  const timeZone = time.data && isValidTimeZone(time.data.timeZone) ? time.data.timeZone : null;
  const compute = () => (timeZone ? businessDates(timeZone).today : todayISO());
  const [today, setToday] = useState(compute);
  useEffect(() => {
    const update = () => {
      const now = timeZone ? businessDates(timeZone).today : todayISO();
      setToday((previous) => (previous === now ? previous : now));
    };
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [timeZone]);
  return today;
}

/** Same as useToday (kept for the Sprint-03 payment screens). */
export const useBusinessToday = useToday;

export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: api.settings });

export const useAppointments = (from: string, to: string) =>
  useQuery({ queryKey: ['appointments', from, to], queryFn: () => api.appointments(from, to) });

export const useAppointment = (id: number) =>
  useQuery({ queryKey: ['appointment', id], queryFn: () => api.appointment(id), enabled: Number.isInteger(id) && id > 0 });

export const useNextAfter = (date: string, enabled = true) =>
  useQuery({ queryKey: ['next', date], queryFn: () => api.nextAfter(date), enabled });

export const usePayments = (id: number) =>
  useQuery({ queryKey: ['payments', id], queryFn: () => api.payments(id), enabled: Number.isInteger(id) && id > 0 });

export const useFinance = (period: Period, date: string) =>
  useQuery({ queryKey: ['finance', period, date], queryFn: () => api.finance(period, date) });

export const useUnpaid = () => useQuery({ queryKey: ['unpaid'], queryFn: api.unpaid });

export const useClients = (search = '', archived = false) =>
  useQuery({ queryKey: ['clients', search, archived], queryFn: () => api.clients(search, archived) });

export const useClient = (id: number) =>
  useQuery({ queryKey: ['client', id], queryFn: () => api.client(id), enabled: Number.isInteger(id) && id > 0 });

/**
 * A change to the business data. Afterwards every screen reloads its data,
 * so Today, the Calendar and client histories are always in step.
 * Changes are never retried automatically (TanStack default); a retry is the owner's own tap, and the
 * request id makes that safe.
 */
export function useChange<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries(),
    // Another device changed it first: nothing was saved, so show everyone the latest version.
    onError: (error) => {
      if (isStale(error)) void queryClient.invalidateQueries();
    },
  });
}
