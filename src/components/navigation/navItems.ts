import {
  LayoutDashboard,
  Users,
  Contact,
  FolderKanban,
  Layers,
  CheckSquare,
  Settings,
  Target,
  LayoutTemplate,
  Presentation,
  FileText,
  StickyNote,
  MessageSquare,
  ListOrdered,
  Shield,
  UsersRound,
  Lock,
  BookLock,
  DollarSign,
  Swords,
  Zap,
  Bell,
  Flame,
  type LucideIcon,
} from 'lucide-react'

export type NavGroup = 'Command Center' | 'Core' | 'Assets' | 'Management' | 'Settings'

export interface NavItem {
  label: string
  path: string
  icon: LucideIcon
  group: NavGroup
  /** 'internal' = org_admin, org_user or sys_admin (never client_user) */
  requiredRole?: 'org_admin' | 'sys_admin' | 'internal'
  exact?: boolean
}

/**
 * Single source of truth for all navigation items.
 * Order here = order in sidebar in both expanded and collapsed modes.
 */
export const NAV_ITEMS: NavItem[] = [
  // Command Center
  { label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, group: 'Command Center', exact: true },
  { label: 'Pipeline', path: '/leads', icon: Target, group: 'Command Center' },
  // Daily check-ins for the team. Never shown to client users (RLS also hides the data).
  { label: 'Streaks', path: '/streaks', icon: Flame, group: 'Command Center', requiredRole: 'internal' },

  // Core - Main hierarchy entities
  { label: 'Clients', path: '/clients', icon: Users, group: 'Core' },
  { label: 'Contacts', path: '/contacts', icon: Contact, group: 'Core' },
  { label: 'Projects', path: '/projects', icon: FolderKanban, group: 'Core' },
  { label: 'Phases', path: '/phases', icon: ListOrdered, group: 'Core' },
  { label: 'Sets', path: '/sets', icon: Layers, group: 'Core' },
  { label: 'Pitches', path: '/pitches', icon: Presentation, group: 'Core' },
  { label: 'Requirements', path: '/requirements', icon: CheckSquare, group: 'Core' },

  // Assets
  { label: 'Templates', path: '/templates', icon: LayoutTemplate, group: 'Assets' },
  { label: 'Documents', path: '/documents', icon: FileText, group: 'Assets' },
  // Deliberately NOT org_admin-gated: SOPs and protocols exist to be read by
  // the whole team. RLS still hides restricted and confidential records from
  // anyone who is not an admin or the document's owner.
  { label: 'Company Documents', path: '/company-documents', icon: BookLock, group: 'Assets' },
  { label: 'Notes', path: '/notes', icon: StickyNote, group: 'Assets' },
  { label: 'Discussions', path: '/discussions', icon: MessageSquare, group: 'Assets' },

  // Management - org_admin only
  { label: 'Financials', path: '/financials', icon: DollarSign, group: 'Management', requiredRole: 'org_admin' },
  { label: 'Password Manager', path: '/passwords', icon: Lock, group: 'Management', requiredRole: 'org_admin' },
  { label: 'Competitors', path: '/competitors', icon: Swords, group: 'Management', requiredRole: 'org_admin' },
  { label: 'Lead Generator', path: '/lead-generator', icon: Zap, group: 'Management', requiredRole: 'org_admin' },

  // Settings - org_admin only
  { label: 'Settings', path: '/settings', icon: Settings, group: 'Settings', requiredRole: 'org_admin', exact: true },
  { label: 'Team', path: '/settings/team', icon: UsersRound, group: 'Settings', requiredRole: 'org_admin' },
  { label: 'Security', path: '/settings/security', icon: Shield, group: 'Settings', requiredRole: 'org_admin' },
  { label: 'Notifications', path: '/settings/notifications', icon: Bell, group: 'Settings', requiredRole: 'org_admin' },
]

/** All group names in display order */
export const NAV_GROUPS: NavGroup[] = ['Command Center', 'Core', 'Assets', 'Management', 'Settings']
