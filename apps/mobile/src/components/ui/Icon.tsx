import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

export type IconName =
  | 'home'
  | 'pill'
  | 'calendar'
  | 'history'
  | 'settings'
  | 'check'
  | 'close'
  | 'chevron-forward'
  | 'chevron-back'
  | 'chevron-down'
  | 'chevrons-back'
  | 'chevrons-forward'
  | 'medical'
  | 'time'
  | 'bell'
  | 'contrast'
  | 'database'
  | 'notifications'
  | 'add'
  | 'warning'
  | 'info';

const IONICON_MAP: Partial<Record<IconName, keyof typeof Ionicons.glyphMap>> = {
  home: 'home-outline',
  calendar: 'calendar-outline',
  history: 'time-outline',
  settings: 'settings-outline',
  check: 'checkmark',
  close: 'close',
  'chevron-forward': 'chevron-forward',
  'chevron-back': 'chevron-back',
  'chevron-down': 'chevron-down',
  'chevrons-back': 'play-back-outline',
  'chevrons-forward': 'play-forward-outline',
  medical: 'medkit-outline',
  time: 'time-outline',
  bell: 'notifications-outline',
  contrast: 'contrast-outline',
  database: 'server-outline',
  notifications: 'notifications-outline',
  add: 'add',
  warning: 'warning-outline',
  info: 'information-circle-outline',
};

interface IconProps {
  name: IconName;
  size?: number;
  color: string;
}

/** Single icon entry point (no ad-hoc icon imports in screens). */
export function Icon({ name, size = 22, color }: IconProps) {
  if (name === 'pill') {
    return <MaterialCommunityIcons name="pill" size={size} color={color} />;
  }
  return <Ionicons name={IONICON_MAP[name] ?? 'ellipse-outline'} size={size} color={color} />;
}
