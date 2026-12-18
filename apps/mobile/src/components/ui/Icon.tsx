import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Platform } from 'react-native';

const IONICONS = {
  home: 'home-outline',
  'home-active': 'home',
  calendar: 'calendar-outline',
  history: 'time-outline',
  'history-active': 'time',
  settings: 'settings-outline',
  check: 'checkmark',
  close: 'close',
  // Each platform's own shape for "back".
  back: Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back',
  'chevron-forward': 'chevron-forward',
  'chevron-back': 'chevron-back',
  'chevron-down': 'chevron-down',
  'chevrons-back': 'play-back-outline',
  'chevrons-forward': 'play-forward-outline',
  time: 'time-outline',
  bell: 'notifications-outline',
  add: 'add',
  edit: 'create-outline',
  warning: 'warning-outline',
  info: 'information-circle-outline',
  offline: 'cloud-offline-outline',
} as const satisfies Record<string, keyof typeof Ionicons.glyphMap>;

const MATERIAL = {
  pill: 'pill',
  tablet: 'minus-circle',
  bottle: 'bottle-tonic-plus-outline',
  syringe: 'needle',
  dropper: 'eyedropper',
  inhaler: 'spray',
  tube: 'lotion-plus-outline',
  patch: 'bandage',
  medicine: 'medical-bag',
} as const satisfies Record<string, keyof typeof MaterialCommunityIcons.glyphMap>;

export type IconName = keyof typeof IONICONS | keyof typeof MATERIAL;

interface IconProps {
  name: IconName;
  size?: number;
  color: string;
}

/** Single icon entry point (no ad-hoc icon imports in screens). */
export function Icon({ name, size = 22, color }: IconProps) {
  return name in MATERIAL ? (
    <MaterialCommunityIcons
      name={MATERIAL[name as keyof typeof MATERIAL]}
      size={size}
      color={color}
      // Tilted, the disc with a bar across it is a scored tablet.
      style={name === 'tablet' ? { transform: [{ rotate: '-45deg' }] } : undefined}
    />
  ) : (
    <Ionicons name={IONICONS[name as keyof typeof IONICONS]} size={size} color={color} />
  );
}
