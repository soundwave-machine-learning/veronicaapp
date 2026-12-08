import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { todayISO } from '../shared/dates';
import type { Period } from '../shared/finance';
import { dateInZone, isValidTimeZone } from '../shared/businessTime';

/** Today's date, updated automatically if the app stays open past midnight. */
export function useToday(): string {
  const [today, setToday] = useState(todayISO);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = todayISO();
      setToday((previous) => (previous === now ? previous : now));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

/**
 * Today's date on the BUSINESS calendar (the server's time zone), for business records such as the day a
 * payment was received. Falls back to this device's date until the zone is known. Updated past midnight.
 */
export function useBusinessToday(): string {
  const zone = useQuery({ queryKey: ['time'], queryFn: api.time, staleTime: Infinity });
  const timeZone = zone.data && isValidTimeZone(zone.data.timeZone) ? zone.data.timeZone : null;
  const compute = () => (timeZone ? dateInZone(Date.now(), timeZone) : todayISO());
  const [today, setToday] = useState(compute);
  useEffect(() => {
    const update = () => {
      const now = timeZone ? dateInZone(Date.now(), timeZone) : todayISO();
      setToday((previous) => (previous === now ? previous : now));
    };
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [timeZone]);
  return today;
}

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
 */
export function useChange<TInput, TResult>(fn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
