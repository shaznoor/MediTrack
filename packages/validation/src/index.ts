/**
 * @meditrack/validation — shared Zod schemas (single source of truth for
 * mobile + web forms). Mirrors docs/DATABASE_SCHEMA.md constraints; DB
 * CHECKs remain the server-side backstop (SECURITY.md §8).
 * Phase 1: form/UI validation only — no real auth or CRUD wired yet.
 */
import { z } from 'zod';

export function isIanaTimezone(value: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const ianaTimezoneSchema = z
  .string()
  .min(1, 'Select a timezone')
  .refine(isIanaTimezone, 'Enter a valid IANA timezone (e.g. Asia/Karachi)');

export const emailSchema = z.string().trim().email('Enter a valid email address');
export const PASSWORD_HINT =
  '12+ characters, with a capital and a small letter, a number and a symbol.';
/** The same rules as the server's, so it never refuses what the form accepted (SECURITY.md §2). */
export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .regex(/[a-z]/, 'Add a small letter')
  .regex(/[A-Z]/, 'Add a capital letter')
  .regex(/[0-9]/, 'Add a number')
  .regex(/[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/, 'Add a symbol, such as ! or ?');

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password'),
});
export type SignInInput = z.infer<typeof signInSchema>;

export const registrationSchema = z.object({
  displayName: z.string().trim().max(80).optional(),
  email: emailSchema,
  password: passwordSchema,
});
export type RegistrationInput = z.infer<typeof registrationSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string().min(1, 'Confirm your new password'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Anonymous → permanent email linking (same shape as registration credentials). */
export const linkEmailSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type LinkEmailInput = z.infer<typeof linkEmailSchema>;

/** 6-digit email OTP (verification fallback when deep link doesn't return). */
export const emailOtpSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code from your email'),
});
export type EmailOtpInput = z.infer<typeof emailOtpSchema>;

export const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
});
export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;

export const timezoneModeSchema = z.enum(['home', 'device']);
export const onboardingSchema = z.object({
  displayName: z.string().trim().max(80).optional(),
  homeTimezone: ianaTimezoneSchema,
  timezoneMode: timezoneModeSchema.default('home'),
  locale: z.string().min(2).max(35).default('en'),
});
export type OnboardingInput = z.infer<typeof onboardingSchema>;

const localTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');

export const medicationFormSchema = z.enum([
  'tablet',
  'capsule',
  'liquid',
  'inhaler',
  'injection',
  'patch',
  'drops',
  'cream',
  'other',
]);

export const medicationRouteSchema = z.enum([
  'oral',
  'sublingual',
  'topical',
  'transdermal',
  'inhalation',
  'injection',
  'ophthalmic',
  'otic',
  'nasal',
  'rectal',
  'vaginal',
  'other',
]);

/** Optional free text: trimmed, and blank means "not specified" (null). */
const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters`)
    .transform((v) => (v === '' ? null : v));

const isCalendarDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const optionalDate = z
  .string()
  .nullable()
  .refine((v) => v === null || isCalendarDate(v), 'Choose a valid date');

/**
 * Add/edit medication form (DATABASE_SCHEMA §2.2). Input is what the form
 * fields hold; output is what the repository stores. Only the name is
 * required. Nothing here checks whether a strength is medically sensible.
 */
export const medicationInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Enter the medication name')
      .max(120, 'Name can be at most 120 characters'),
    genericName: optionalText(120, 'Generic name'),
    // Plain digits only: "1,000" or "2,5" is ambiguous, so it is refused, never guessed.
    dosageAmount: z
      .string()
      .trim()
      .refine(
        (v) => v === '' || (/^\d{1,7}(\.\d{1,3})?$/.test(v) && Number(v) > 0),
        'Enter a number such as 500 or 2.5',
      )
      .transform((v) => (v === '' ? null : Number(v))),
    dosageUnit: optionalText(20, 'Unit'),
    form: medicationFormSchema.nullable(),
    route: medicationRouteSchema.nullable(),
    instructions: optionalText(500, 'Instructions'),
    notes: optionalText(1000, 'Notes'),
    startDate: optionalDate,
    endDate: optionalDate,
  })
  .refine((v) => v.dosageUnit === null || v.dosageAmount !== null, {
    message: 'Enter the amount for this unit',
    path: ['dosageAmount'],
  })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, {
    message: 'End date must be on or after the start date',
    path: ['endDate'],
  });
/** Form field values (before parsing). */
export type MedicationFormValues = z.input<typeof medicationInputSchema>;
/** Validated values, ready to store. */
export type MedicationInput = z.output<typeof medicationInputSchema>;

export const MAX_SLOTS = 24;
export const MAX_INTERVAL_DAYS = 90;

/** Whether any of the weekdays (0=Sunday) falls within the dates; a null end never ends. */
export function hasMatchingDate(start: string, end: string | null, weekdays: number[]): boolean {
  if (end === null) return weekdays.length > 0;
  const from = Date.parse(`${start}T00:00:00Z`);
  const to = Date.parse(`${end}T00:00:00Z`);
  for (let i = 0, t = from; i < 7 && t <= to; i++, t += 86_400_000) {
    if (weekdays.includes(new Date(t).getUTCDay())) return true;
  }
  return false;
}

/**
 * Add/edit schedule form (DATABASE_SCHEMA §2.3–2.4). Input is what the form
 * holds; output is what is stored, with only the fields the pattern uses.
 */
export const scheduleInputSchema = z
  .object({
    repeat: z.enum(['once', 'daily', 'weekly', 'interval_days']),
    intervalDays: z.string().trim(),
    daysOfWeek: z.array(z.number().int().min(0).max(6)),
    slots: z
      .array(
        z.object({
          /** Existing slot this row came from; null for a new row. */
          slotId: z.string().nullable(),
          localTime: localTimeSchema,
          label: optionalText(60, 'Label'),
        }),
      )
      .min(1, 'Add at least one time')
      .max(MAX_SLOTS, `A schedule can have at most ${MAX_SLOTS} times`),
    timezoneMode: timezoneModeSchema,
    startDate: optionalDate,
    endDate: optionalDate,
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (!v.startDate) issue(['startDate'], v.repeat === 'once' ? 'Choose a date' : 'Choose a start date');
    const end = v.repeat === 'once' ? null : v.endDate;
    const badRange = !!v.startDate && !!end && end < v.startDate;
    if (badRange) issue(['endDate'], 'End date must be on or after the start date');
    if (v.repeat === 'interval_days') {
      const n = /^\d{1,3}$/.test(v.intervalDays) ? Number(v.intervalDays) : 0;
      if (n < 1 || n > MAX_INTERVAL_DAYS) {
        issue(['intervalDays'], `Enter a whole number from 1 to ${MAX_INTERVAL_DAYS}`);
      }
    }
    if (v.repeat === 'weekly') {
      if (v.daysOfWeek.length === 0) issue(['daysOfWeek'], 'Choose at least one day');
      else if (v.startDate && !badRange && !hasMatchingDate(v.startDate, end, v.daysOfWeek)) {
        issue(['daysOfWeek'], 'None of these days falls between the start and end dates');
      }
    }
    const seen = new Set<string>();
    v.slots.forEach((s, i) => {
      if (seen.has(s.localTime)) issue(['slots', i, 'localTime'], 'This time is already in the list');
      seen.add(s.localTime);
    });
  })
  .transform((v) => ({
    frequencyType: v.repeat === 'once' ? ('daily' as const) : v.repeat,
    intervalDays: v.repeat === 'interval_days' ? Number(v.intervalDays) : null,
    daysOfWeek: v.repeat === 'weekly' ? [...new Set(v.daysOfWeek)].sort((a, b) => a - b) : null,
    timezoneMode: v.timezoneMode,
    startDate: v.startDate as string,
    endDate: v.repeat === 'once' ? (v.startDate as string) : v.endDate,
    slots: [...v.slots].sort((a, b) => a.localTime.localeCompare(b.localTime)),
  }));
export type ScheduleFormValues = z.input<typeof scheduleInputSchema>;
export type ScheduleInput = z.output<typeof scheduleInputSchema>;
