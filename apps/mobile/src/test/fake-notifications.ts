/** In-memory stand-in for the phone's notification system. */
import type {
  NotificationAccess,
  NotificationGateway,
  PendingReminder,
} from '../data/reminder-reconciler';
import type { Reminder } from '../domain/reminder-plan';

export function createFakeNotifications(limit = 50) {
  const pending = new Map<string, PendingReminder & { data: unknown }>();
  /** Alarms really set; on Android this can be fewer than `pending`. */
  const alarms = new Map<string, number>();
  const calls: string[] = [];
  let access: NotificationAccess = { allowed: true, fix: 'none', exact: true };
  let afterRequest: NotificationAccess = access;
  let failOn: (id: string) => boolean = () => false;
  let mostPending = 0;

  const gateway: NotificationGateway = {
    supported: true,
    limit,
    getAccess: async () => access,
    requestAccess: async () => {
      calls.push('requestAccess');
      access = afterRequest;
      return access;
    },
    requestExact: async () => {
      calls.push('requestExact');
      access = { ...access, exact: true };
    },
    openSettings: async () => void calls.push('openSettings'),
    prepare: async () => void calls.push('prepare'),
    list: async () => [...pending.values()],
    schedule: async (r: Reminder) => {
      if (failOn(r.identifier)) throw new Error('native failure');
      calls.push(`schedule ${r.identifier}`);
      pending.set(r.identifier, {
        identifier: r.identifier,
        title: r.title,
        body: r.body,
        at: r.data.at,
        data: r.data,
      });
      alarms.set(r.identifier, r.data.at);
      mostPending = Math.max(mostPending, pending.size);
    },
    cancel: async (id) => {
      if (failOn(id)) throw new Error('native failure');
      calls.push(`cancel ${id}`);
      pending.delete(id);
      alarms.delete(id);
    },
    dismissShown: async () => void calls.push('dismissShown'),
  };

  return {
    gateway,
    pending,
    alarms,
    calls,
    count: (prefix: string) => calls.filter((c) => c.startsWith(prefix)).length,
    mostPending: () => mostPending,
    setAccess: (a: Partial<NotificationAccess>) => {
      access = { ...access, ...a };
    },
    answerRequestWith: (a: NotificationAccess) => {
      afterRequest = a;
    },
    failOn: (f: typeof failOn) => {
      failOn = f;
    },
  };
}
export type FakeNotifications = ReturnType<typeof createFakeNotifications>;
