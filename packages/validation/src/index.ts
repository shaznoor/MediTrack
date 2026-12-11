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
/** SECURITY.md §2: minimum 12 characters (project policy; server may be stricter). */
export const passwordSchema = z.string().min(12, 'Use at least 12 characters');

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

const localTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:mm format');

export const medicationFormSchema = z.enum([
  'tablet',
  'capsule',
  'liquid',
  'inhaler',
  'injection',
  'patch',
  'drops',
  'other',
]);

/** Shape-only; medication CRUD screens land in a later phase. */
export const medicationInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120),
    genericName: z.string().trim().max(120).nullable().optional(),
    dosageAmount: z.number().positive().nullable().optional(),
    dosageUnit: z.string().trim().max(20).nullable().optional(),
    form: medicationFormSchema.default('other'),
    instructions: z.string().max(500).nullable().optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB colour')
      .nullable()
      .optional(),
    notes: z.string().max(1000).nullable().optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
      .nullable()
      .optional(),
    quantityRemaining: z.number().int().min(0).nullable().optional(),
    refillThreshold: z.number().int().min(0).nullable().optional(),
  })
  .refine((v) => !v.endDate || !v.startDate || v.endDate >= v.startDate, {
    message: 'End date must be on or after start date',
    path: ['endDate'],
  });
export type MedicationInput = z.infer<typeof medicationInputSchema>;

export const scheduleInputSchema = z
  .object({
    frequencyType: z.enum(['daily', 'weekly', 'interval_days', 'every_n_hours']),
    intervalDays: z.number().int().min(1).max(90).nullable().optional(),
    daysOfWeek: z
      .array(z.number().int().min(0).max(6))
      .nonempty('Pick at least one day')
      .nullable()
      .optional(),
    intervalHours: z.number().int().min(1).max(24).nullable().optional(),
    timezone: ianaTimezoneSchema,
    slots: z
      .array(z.object({ localTime: localTimeSchema, label: z.string().max(60).optional() }))
      .min(1),
  })
  .refine((v) => v.frequencyType !== 'interval_days' || typeof v.intervalDays === 'number', {
    message: 'Interval days is required',
    path: ['intervalDays'],
  })
  .refine((v) => v.frequencyType !== 'weekly' || (v.daysOfWeek?.length ?? 0) > 0, {
    message: 'Pick at least one weekday',
    path: ['daysOfWeek'],
  })
  .refine((v) => v.frequencyType !== 'every_n_hours' || typeof v.intervalHours === 'number', {
    message: 'Interval hours is required',
    path: ['intervalHours'],
  });
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;
