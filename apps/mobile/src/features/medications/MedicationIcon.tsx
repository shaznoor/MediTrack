import React from 'react';
import { StyleSheet, View } from 'react-native';

import type { MedicationForm } from '@meditrack/types';
import type { Tone } from '@meditrack/ui-tokens';

import { Icon, type IconName } from '../../components/ui';
import { useTheme } from '../../theme/useTheme';

const LOOK: Record<MedicationForm, { icon: IconName; tone: Tone }> = {
  tablet: { icon: 'tablet', tone: 'blue' },
  capsule: { icon: 'pill', tone: 'rose' },
  liquid: { icon: 'bottle', tone: 'violet' },
  injection: { icon: 'syringe', tone: 'teal' },
  drops: { icon: 'dropper', tone: 'teal' },
  inhaler: { icon: 'inhaler', tone: 'blue' },
  cream: { icon: 'tube', tone: 'amber' },
  patch: { icon: 'patch', tone: 'amber' },
  other: { icon: 'medicine', tone: 'slate' },
};

/** Picture of the medicine's form. Decorative: the form is always written out as well. */
export function MedicationIcon({
  form,
  size = 'md',
}: {
  form: MedicationForm | null;
  /** `md` sits on a card, `lg` on the page. */
  size?: 'md' | 'lg';
}) {
  const theme = useTheme();
  const { icon, tone } = LOOK[form ?? 'other'];
  const colors = theme.tones[tone];
  const large = size === 'lg';
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[
        styles.base,
        large ? styles.lg : styles.md,
        { backgroundColor: large ? colors.soft : theme.colors.background },
      ]}
    >
      <Icon name={icon} size={large ? 46 : 28} color={colors.icon} />
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', borderCurve: 'continuous' },
  md: { width: 60, height: 60, borderRadius: 16 },
  lg: { width: 96, height: 96, borderRadius: 28 },
});
