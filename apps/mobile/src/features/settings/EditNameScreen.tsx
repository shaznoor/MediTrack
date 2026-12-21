import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

import { profileUpdateSchema, type ProfileUpdateInput } from '@meditrack/validation';

import { FormScreen, Input, useToast } from '../../components/ui';
import { AuthServiceError } from '../auth/auth-service';
import { useAuthStore } from '../../stores/auth-store';
import { useProfileActions } from './hooks';

/** Changing the display name, on its own screen so the keyboard never covers it. */
export function EditNameScreen() {
  const router = useRouter();
  const toast = useToast();
  const actions = useProfileActions();
  const name = useAuthStore((s) => s.profile?.displayName) ?? '';
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const form = useForm<ProfileUpdateInput>({
    resolver: zodResolver(profileUpdateSchema),
    defaultValues: { displayName: name },
  });

  const save = async (values: ProfileUpdateInput) => {
    setSaving(true);
    setProblem(null);
    try {
      await actions.saveName(values.displayName);
      toast('Name saved.', 'success');
      router.back();
    } catch (e) {
      setProblem(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
      // The latest profile was loaded: show its name, so saving again is a choice.
      if (e instanceof AuthServiceError && e.kind === 'stale') {
        form.reset({ displayName: useAuthStore.getState().profile?.displayName ?? '' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormScreen
      title="Display name"
      saveLabel="Save name"
      saving={saving}
      isDirty={form.formState.isDirty}
      problem={problem}
      onSave={() => void form.handleSubmit(save)()}
      onClose={() => router.back()}
    >
      <Controller
        control={form.control}
        name="displayName"
        render={({ field: { onChange, onBlur, value } }) => (
          <Input
            label="Display name"
            accessibilityLabel="Display name"
            value={value}
            onChangeText={onChange}
            onBlur={onBlur}
            editable={!saving}
            autoFocus
            autoCapitalize="words"
            autoComplete="name"
            textContentType="name"
            returnKeyType="done"
            onSubmitEditing={() => void form.handleSubmit(save)()}
            placeholder="Your name"
            error={form.formState.errors.displayName?.message}
          />
        )}
      />
    </FormScreen>
  );
}
