/**
 * Makes the notifications pending on this phone match a plan. The phone's own
 * list is the only stored state, so an interrupted run is repaired by the next.
 */
import { REMINDER_PREFIX, type Reminder, type ReminderPlan } from '../domain/reminder-plan';

export interface PendingReminder {
  identifier: string;
  title: string | null;
  body: string | null;
  /** Intended time from our payload; null when it isn't readable. */
  at: number | null;
}

export interface NotificationAccess {
  /** Whether notifications can currently be shown at all. */
  allowed: boolean;
  /** 'ask' = the system prompt can be shown; 'settings' = only system settings can change it. */
  fix: 'none' | 'ask' | 'settings';
  /** False when Android may deliver late because exact alarms aren't allowed. */
  exact: boolean;
}

/** The only view of the phone's notification system the rest of the app has. */
export interface NotificationGateway {
  supported: boolean;
  limit: number;
  getAccess(): Promise<NotificationAccess>;
  requestAccess(): Promise<NotificationAccess>;
  requestExact(): Promise<void>;
  openSettings(): Promise<void>;
  /** Must run before scheduling or asking for permission (Android). */
  prepare(): Promise<void>;
  list(): Promise<PendingReminder[]>;
  /** Replaces any pending notification with the same identifier. */
  schedule(reminder: Reminder): Promise<void>;
  cancel(identifier: string): Promise<void>;
  /** Removes this app's notifications already on screen. */
  dismissShown(): Promise<void>;
}

export interface SyncResult {
  scheduled: number;
  cancelled: number;
  failed: number;
}

type Job = { plan: ReminderPlan; access: NotificationAccess } | 'clear';

export function createReminderReconciler(
  gateway: NotificationGateway,
  report: (event: 'reminders_synced' | 'reminders_incomplete', r: SyncResult) => void = () =>
    undefined,
) {
  let next: Job | null = null;
  let running: Promise<void> | null = null;
  /**
   * Android keeps listing reminders whose alarms it has dropped (after a force
   * stop, or when exact alarms are withdrawn). Both end the process, so the
   * first complete run of each process sets every reminder again.
   */
  let verified = false;
  let exact: boolean | null = null;

  async function run(job: Job): Promise<void> {
    const result: SyncResult = { scheduled: 0, cancelled: 0, failed: 0 };
    const attempt = async (count: 'scheduled' | 'cancelled', action: () => Promise<void>) => {
      try {
        await action();
        result[count]++;
      } catch {
        // One failure must not stop the others; the next run tries it again.
        result.failed++;
      }
    };
    /** A newer job replaces this one, so the rest of this run would be wasted. */
    const superseded = () => next !== null;

    const clearing = job === 'clear' || !job.access.allowed;
    const wanted = new Map(
      clearing ? [] : job.plan.reminders.map((r) => [r.identifier, r] as const),
    );
    const keep = new Set(clearing ? [] : job.plan.keep);
    const pending = (await gateway.list()).filter((p) => p.identifier.startsWith(REMINDER_PREFIX));

    // Cancel first, so the platform limit is never exceeded while adding.
    for (const { identifier } of pending) {
      if (superseded()) return;
      if (!wanted.has(identifier) && !keep.has(identifier)) {
        await attempt('cancelled', () => gateway.cancel(identifier));
      }
    }
    if (job === 'clear') await gateway.dismissShown().catch(() => undefined);

    if (!clearing) {
      const all = !verified || exact !== job.access.exact;
      const current = new Map(pending.map((p) => [p.identifier, p]));
      if (wanted.size > 0) await gateway.prepare();
      for (const r of wanted.values()) {
        if (superseded()) return;
        const p = current.get(r.identifier);
        if (all || !p || p.at !== r.data.at || p.title !== r.title || p.body !== r.body) {
          await attempt('scheduled', () => gateway.schedule(r));
        }
      }
      verified = result.failed === 0;
      exact = job.access.exact;
    }
    report(result.failed > 0 ? 'reminders_incomplete' : 'reminders_synced', result);
  }

  async function drain(): Promise<void> {
    while (next) {
      const job = next;
      next = null;
      try {
        await run(job);
      } catch {
        verified = false;
        report('reminders_incomplete', { scheduled: 0, cancelled: 0, failed: 1 });
      }
    }
  }

  return {
    /** Runs one at a time; only the newest waiting job is kept. Resolves when idle. Never rejects. */
    submit(job: Job): Promise<void> {
      next = job;
      running ??= drain().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
export type ReminderReconciler = ReturnType<typeof createReminderReconciler>;
