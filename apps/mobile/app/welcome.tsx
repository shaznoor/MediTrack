import { useRouter } from 'expo-router';
import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Badge, Button, Card, Icon, Text } from '../src/components/ui';
import { useTheme } from '../src/theme/useTheme';

const BENEFITS = [
  {
    icon: 'bell' as const,
    title: 'Reminders that work offline',
    text: 'Dose reminders fire on-device — no connection needed.',
  },
  {
    icon: 'calendar' as const,
    title: 'Clear daily schedule',
    text: 'See today’s doses at a glance, across time zones.',
  },
  {
    icon: 'check' as const,
    title: 'Simple tracking',
    text: 'Mark doses taken or skipped and review your history.',
  },
];

export default function WelcomeScreen() {
  const theme = useTheme();
  const router = useRouter();
  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={styles.content}
    >
      <View className="items-center" style={styles.hero}>
        <View style={[styles.logo, { backgroundColor: theme.colors.brandSoft }]}>
          <Icon name="pill" size={40} color={theme.colors.brand} />
        </View>
        <Text variant="display" style={styles.title}>
          Never miss a dose{'\n'}that matters.
        </Text>
        <Text variant="body" color="secondary" style={styles.subtitle}>
          MediTrack keeps your medication schedule organised, private, and on time — at home and
          while travelling.
        </Text>
        <Badge label="UI preview · Phase 1" tone="brand" />
      </View>

      <View style={styles.benefits}>
        {BENEFITS.map((b) => (
          <Card key={b.title} style={styles.benefit}>
            <View style={[styles.benefitIcon, { backgroundColor: theme.colors.brandSoft }]}>
              <Icon name={b.icon} size={22} color={theme.colors.brand} />
            </View>
            <View style={styles.benefitText}>
              <Text variant="bodyMedium">{b.title}</Text>
              <Text variant="caption" color="secondary">
                {b.text}
              </Text>
            </View>
          </Card>
        ))}
      </View>

      <View style={styles.actions}>
        <Button title="Create account" onPress={() => router.push('/(auth)/register')} />
        <Button title="Sign in" variant="secondary" onPress={() => router.push('/(auth)/login')} />
        <Button
          title="Continue as guest"
          variant="ghost"
          onPress={() => router.push('/onboarding')}
        />
        <Text variant="caption" color="secondary" style={styles.disclaimer}>
          MediTrack reminds you of schedules you enter. It does not provide medical advice.
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.xl, paddingTop: spacing['4xl'], gap: spacing.xl },
  hero: { alignItems: 'center', gap: spacing.md },
  logo: {
    width: 80,
    height: 80,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  title: { textAlign: 'center' },
  subtitle: { textAlign: 'center', paddingHorizontal: spacing.md },
  benefits: { gap: spacing.md },
  benefit: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  benefitIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  benefitText: { flex: 1, gap: spacing.xs },
  actions: { gap: spacing.md },
  disclaimer: { textAlign: 'center', marginTop: spacing.sm },
});
