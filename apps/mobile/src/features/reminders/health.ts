import { create } from 'zustand';

interface ReminderHealth {
  /** The last sync couldn't plan or set every reminder. */
  incomplete: boolean;
  /** The schedules couldn't be read, so reminders may be out of date. Being offline doesn't count. */
  unread: boolean;
  /** Changes when the user asks to try again. */
  attempt: number;
  retry: () => void;
}

/** What ReminderSync found, for ReminderStatus to show. */
export const useReminderHealth = create<ReminderHealth>((set) => ({
  incomplete: false,
  unread: false,
  attempt: 0,
  retry: () => set((s) => ({ attempt: s.attempt + 1 })),
}));
