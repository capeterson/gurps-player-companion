import {
  Backpack,
  Bell,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Dice6,
  Ellipsis,
  Feather,
  Fingerprint,
  Funnel,
  Gem,
  GripVertical,
  History,
  Map as MapIcon,
  Menu,
  Moon,
  Package,
  PackageOpen,
  Pencil,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  Sparkles,
  Sun,
  Swords,
  Target,
  Trash2,
  TriangleAlert,
  UserRound,
  WandSparkles,
  X,
} from 'lucide-react';

const ICONS = {
  combat: Swords,
  filter: Funnel,
  equipped: CircleDot,
  powerstone: Gem,
  magicItem: WandSparkles,
  identity: UserRound,
  traits: Fingerprint,
  skills: Target,
  magic: BookOpen,
  inventory: Backpack,
  container: Package,
  containerOpen: PackageOpen,
  notes: Feather,
  history: History,
  campaign: MapIcon,
  navigation: Compass,
  menu: Menu,
  dice: Dice6,
  defense: Shield,
  activeDefense: ShieldCheck,
  bell: Bell,
  sun: Sun,
  moon: Moon,
  edit: Pencil,
  settings: Settings,
  modifier: Sparkles,
  gripVertical: GripVertical,
  close: X,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  trash: Trash2,
  share: Share2,
  warning: TriangleAlert,
  more: Ellipsis,
} as const;

export type AppIconName = keyof typeof ICONS;

/** One outline weight and sizing convention for the Arcane interface. */
export function AppIcon({
  name,
  size = 20,
  className = '',
}: {
  name: AppIconName;
  size?: number;
  className?: string;
}) {
  const Icon = ICONS[name];
  return (
    <Icon size={size} strokeWidth={1.75} className={`shrink-0 ${className}`} aria-hidden="true" />
  );
}
