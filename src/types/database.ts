// User types
export interface User {
  id: string
  email: string
  created_at: string
}

export interface UserProfile {
  id: string
  user_id: string
  first_name?: string
  last_name?: string
  full_name: string
  avatar_url?: string
  /** IANA timezone (migration 075). null = UTC. Drives streak day boundaries. */
  timezone?: string | null
  role?: UserRole
  created_at: string
  updated_at: string
}

// Tenant types
export type TenantStatus = 'active' | 'inactive' | 'suspended' | 'cancelled'
export type PlanTier = 'starter' | 'professional' | 'business'

export interface Tenant {
  id: string
  name: string
  slug: string
  status: TenantStatus
  plan_tier: PlanTier
  created_at: string
  updated_at: string
  deleted_at?: string
  user_count?: number
  project_count?: number
}

// Tenant User types
export type UserRole = 'org_admin' | 'org_user' | 'client_user' | 'sys_admin'
export type UserStatus = 'active' | 'invited' | 'suspended'

export interface TenantUser {
  id: string
  tenant_id: string
  user_id: string
  role: UserRole
  status: UserStatus
  created_at: string
  updated_at: string
}

export interface TenantUserWithProfile extends TenantUser {
  user_profiles?: UserProfile
  tenants?: Tenant
}

// Contact types
export type ContactRole = 'owner' | 'executive' | 'manager' | 'coordinator' | 'technical' | 'billing' | 'other'

export interface Contact {
  id: string
  tenant_id: string
  client_id?: string // Now optional - contacts can exist independently
  display_id: number
  first_name: string
  last_name: string
  email?: string
  phone?: string
  role?: ContactRole
  relationship?: string
  // Address fields
  address_line1?: string
  address_line2?: string
  city?: string
  state?: string
  country?: string
  postal_code?: string
  // is_primary is now in client_contacts join table, NOT here
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
}

// Join table for many-to-many client-contact relationship
export interface ClientContact {
  id: string
  tenant_id?: string // Auto-populated from parent client via trigger
  client_id: string
  contact_id: string
  is_primary: boolean
  role?: ContactRole // Client-specific role (stored in join table, not contacts)
  created_at: string
  created_by?: string
  updated_at?: string
  updated_by?: string
}

export interface ClientContactWithRelations extends ClientContact {
  clients?: Client
  contacts?: Contact
}

export interface ContactWithCreator extends Contact {
  creator?: UserProfile
  updater?: UserProfile
  clients?: { id: string; name: string } // Single client for backwards compat
  client_contacts?: ClientContactWithRelations[] // All linked clients
  is_primary?: boolean // Comes from client_contacts join table when fetched for a specific client
}

// Client types
export type ClientStatus = 'onboarding' | 'active' | 'inactive' | 'prospective'
export type IndustryType =
  | 'saas'
  | 'ecommerce'
  | 'healthcare'
  | 'fintech'
  | 'real_estate'
  | 'education'
  | 'technology'
  | 'finance'
  | 'retail'
  | 'manufacturing'
  | 'media'
  | 'hospitality'
  | 'consulting'
  | 'legal'
  | 'non_profit'
  | 'government'
  | 'other'

export type ReferralSource =
  | 'referral'
  | 'website'
  | 'social_media'
  | 'advertising'
  | 'event'
  | 'partner'
  | 'cold_outreach'
  | 'lead_generator'
  | 'other'

export interface Client {
  id: string
  tenant_id: string
  display_id: number
  name: string
  company_name: string
  email: string // deprecated - use contacts
  phone?: string // deprecated - use contacts
  contact_name?: string // deprecated - use contacts
  contact_email?: string // deprecated - use contacts
  overview?: string
  industry?: IndustryType
  location?: string
  status: ClientStatus
  portal_enabled: boolean
  relationship_manager_id?: string
  referral_source?: ReferralSource
  source_lead_id?: string // Reference to lead that was converted to create this client
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
}

export interface ClientWithRelations extends Client {
  contacts?: Contact[]
  primary_contact?: Contact
  relationship_manager?: UserProfile
  creator?: UserProfile
  updater?: UserProfile
  source_lead?: Lead // Populated when fetched with relations
}

// Urgency and Importance for Eisenhower Matrix
export type UrgencyLevel = 'low' | 'medium' | 'high' | 'critical'
export type ImportanceLevel = 'low' | 'medium' | 'high' // Note: 'critical' is only for Urgency

// Priority score (1-6, lower is higher priority)
export type PriorityScore = 1 | 2 | 3 | 4 | 5 | 6

// Project types
export type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'cancelled'
export type ProjectHealth = 'on_track' | 'at_risk' | 'delayed'

// Computed status values (7-option system with "Past Due [Child]" variants)
// Status is READ-ONLY - automatically calculated from dates and child entity states
export type ComputedStatus =
  | 'completed'           // Has actual_end_date
  | 'past_due'            // Own key_end_date has passed
  | 'past_due_phases'     // Project has past due phases
  | 'past_due_sets'       // Project/Phase has past due sets
  | 'past_due_pitches'    // Project/Phase/Set has past due pitches
  | 'past_due_requirements' // Any parent has past due requirements
  | 'active'              // key_start_date <= today
  | 'on_deck'             // key_start_date within 10 days
  | 'future'              // key_start_date > 10 days

export interface Project {
  id: string
  tenant_id: string
  client_id: string
  display_id: number
  name: string
  description?: string
  project_code: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  status: ProjectStatus
  health: ProjectHealth
  completion_percentage: number
  expected_start_date?: string
  expected_end_date?: string
  actual_start_date?: string
  actual_end_date?: string
  // Completion tracking
  completed_date?: string
  completed_by?: string
  // Key dates (rippled from children)
  key_start_date?: string
  key_end_date?: string
  computed_status?: ComputedStatus
  show_in_client_portal: boolean
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
}

export interface ProjectWithRelations extends Project {
  clients?: Client
  lead?: UserProfile
  secondary_lead?: UserProfile
  pm?: UserProfile
  phases?: ProjectPhase[]
  creator?: UserProfile
  updater?: UserProfile
}

// Phase types
export type PhaseStatus = 'not_started' | 'in_progress' | 'completed' | 'blocked'

export interface ProjectPhase {
  id: string
  tenant_id: string
  project_id: string
  display_id: number
  name: string
  description?: string
  phase_order: number
  status: PhaseStatus
  completion_percentage: number
  expected_start_date?: string
  expected_end_date?: string
  actual_start_date?: string
  actual_end_date?: string
  // Completion tracking
  completed_date?: string
  completed_by?: string
  // Key dates (rippled from children)
  key_start_date?: string
  key_end_date?: string
  computed_status?: ComputedStatus
  owner_id?: string
  show_in_client_portal: boolean
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
  sets?: Set[]
}

export interface PhaseWithRelations extends ProjectPhase {
  projects?: Project
  owner?: UserProfile
  sets?: Set[]
  creator?: UserProfile
  updater?: UserProfile
}

// Set types
export type SetStatus = 'open' | 'in_progress' | 'completed' | 'cancelled'

export interface Set {
  id: string
  tenant_id: string
  client_id?: string // Direct link to client (sets can exist without project)
  project_id?: string // Optional - sets can link directly to client
  phase_id?: string
  display_id: number
  name: string
  description?: string
  set_order: number
  urgency: UrgencyLevel
  importance: ImportanceLevel
  priority: number // Eisenhower Matrix priority (1-6)
  status: SetStatus
  completion_percentage: number
  expected_start_date?: string
  expected_end_date?: string
  actual_start_date?: string
  actual_end_date?: string
  // Completion tracking (Sets use completion_date instead of completed_date)
  completion_date?: string
  completed_by?: string
  // Key dates (rippled from children)
  key_start_date?: string
  key_end_date?: string
  computed_status?: ComputedStatus
  owner_id?: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  budget_days?: number
  budget_hours?: number
  show_in_client_portal: boolean
  is_template?: boolean
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
  requirements?: Requirement[]
}

export interface SetWithRelations extends Set {
  clients?: Client // Direct client relation for client-only sets
  projects?: ProjectWithRelations
  project_phases?: ProjectPhase
  owner?: UserProfile
  lead?: UserProfile
  secondary_lead?: UserProfile
  pm?: UserProfile
  requirements?: Requirement[]
  creator?: UserProfile
  updater?: UserProfile
}

// Requirement types
export type RequirementType =
  | 'task'
  | 'open_item'
  | 'technical'
  | 'support'
  | 'internal_deliverable'
  | 'client_deliverable'

export type RequirementStatus = 'open' | 'in_progress' | 'blocked' | 'completed' | 'cancelled'
export type ReviewStatus = 'not_required' | 'pending' | 'in_review' | 'approved' | 'rejected'

export interface Requirement {
  id: string
  tenant_id: string
  client_id: string | null // Null when the task belongs to a sales Lead (sales_lead_id) instead of a client
  sales_lead_id?: string | null // The sales pipeline Lead this task belongs to (not lead_id, which is the user leading the work)
  set_id?: string
  pitch_id?: string // Links to parent pitch (optional - requirements can exist without pitches)
  display_id: number
  title: string
  description?: string
  requirement_order: number
  requirement_type: RequirementType
  status: RequirementStatus
  urgency: UrgencyLevel
  importance: ImportanceLevel
  priority: number // Eisenhower Matrix priority (1-6)
  is_task: boolean // When true, appears in Global Tasks view
  requires_document: boolean
  requires_review: boolean
  review_status: ReviewStatus
  reviewer_id?: string
  reviewed_at?: string
  expected_start_date?: string
  expected_due_date?: string
  actual_start_date?: string
  actual_due_date?: string
  completed_date?: string
  // Key dates (computed)
  key_due_date?: string
  computed_status?: ComputedStatus
  estimated_hours?: number
  actual_hours?: number
  assigned_to_id?: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  completed_at?: string
  show_in_client_portal: boolean
  created_by: string
  updated_by?: string
  created_at: string
  updated_at: string
  deleted_at?: string
}

export interface RequirementWithRelations extends Requirement {
  clients?: { id: string; name: string } | null // Direct client relation (from client_id)
  sales_lead?: { id: string; lead_name: string } | null // Sales pipeline Lead relation (from sales_lead_id)
  sets?: SetWithRelations
  pitches?: { id: string; name: string; status?: string } // Parent pitch relation
  assigned_to?: UserProfile
  lead?: UserProfile
  secondary_lead?: UserProfile
  pm?: UserProfile
  reviewer?: UserProfile
  creator?: UserProfile
  updater?: UserProfile
}

// Document types
export type EntityType = 'client' | 'project' | 'phase' | 'set' | 'requirement' | 'lead' | 'pitch'
export type DocumentVisibility = 'internal' | 'client' | 'public'

export interface Document {
  id: string
  tenant_id: string

  // Document metadata
  name: string
  description?: string | null
  document_type?: string | null      // "Contract", "SOW", "Brief", etc.

  // File storage - kept as string for backward compat, DB allows null
  file_url: string                   // URL in Supabase Storage (uploaded file)
  file_type: string
  file_size_bytes: number

  // External link - NEW: separate from file_url, for link-only documents
  external_link?: string | null      // External URL entered by user

  // Polymorphic link (legacy — keep for backward compat)
  entity_type: EntityType
  entity_id: string

  // Explicit parent chain - NEW: all nullable
  client_id?: string | null
  lead_id?: string | null
  project_id?: string | null
  phase_id?: string | null
  set_id?: string | null
  pitch_id?: string | null
  requirement_id?: string | null

  // Visibility
  visibility?: DocumentVisibility
  show_in_client_portal: boolean

  // Versioning
  version?: number
  is_latest_version?: boolean
  previous_version_id?: string | null

  // Tags
  tags?: string[]

  // Audit
  uploaded_by: string
  created_at: string
  updated_at: string
  updated_by?: string | null
  deleted_at?: string | null
}

export interface CreateDocumentInput {
  name: string
  description?: string | null
  document_type?: string | null
  file_url?: string | null           // set after Supabase Storage upload
  external_link?: string | null      // set when user enters a URL
  file_type?: string | null
  file_size_bytes?: number | null
  entity_type: EntityType
  entity_id: string
  client_id?: string | null
  lead_id?: string | null
  project_id?: string | null
  phase_id?: string | null
  set_id?: string | null
  pitch_id?: string | null
  requirement_id?: string | null
  visibility?: DocumentVisibility
  show_in_client_portal?: boolean
  tags?: string[]
}

export interface UpdateDocumentInput {
  name?: string
  description?: string | null
  document_type?: string | null
  external_link?: string | null
  visibility?: DocumentVisibility
  show_in_client_portal?: boolean
  tags?: string[]
  file_url?: string | null
  file_type?: string | null
  file_size_bytes?: number | null
  // Association fields
  client_id?: string | null
  lead_id?: string | null
  project_id?: string | null
  phase_id?: string | null
  set_id?: string | null
  pitch_id?: string | null
  requirement_id?: string | null
}

export interface DocumentWithUploader extends Document {
  uploader?: UserProfile
  updater?: UserProfile
  client?: { id: string; name: string } | null
  lead?: { id: string; name: string } | null
  project?: { id: string; name: string } | null
  phase?: { id: string; name: string } | null
  set?: { id: string; name: string } | null
  pitch?: { id: string; name: string } | null
  requirement?: { id: string; name: string } | null
}

export interface DocumentWithRelations extends Document {
  uploader?: UserProfile
  updater?: UserProfile
  document_catalog?: {
    id: string
    name: string
    category: DocumentCatalogCategory
  }
  client?: { id: string; name: string } | null
  project?: { id: string; name: string } | null
  phase?: { id: string; name: string } | null
  set?: { id: string; name: string } | null
  pitch?: { id: string; name: string } | null
  requirement?: { id: string; name: string } | null
}

// Discussion types
export type DiscussionVisibility = 'internal' | 'external'
export type DiscussionStatus = 'open' | 'closed'

export interface Discussion {
  id: string
  tenant_id: string
  entity_type?: EntityType // Now optional for global discussions
  entity_id?: string // Now optional for global discussions
  parent_discussion_id?: string
  content: string
  is_internal: boolean
  author_id: string
  created_at: string
  updated_at: string
  deleted_at?: string
  // New fields for polymorphic threaded discussions
  title?: string // Maps to "subject" in UI
  subject?: string // Alias for title (API will normalize)
  topic_type?: EntityType | 'lead'
  topic_id?: string
  visibility?: DiscussionVisibility
  root_client_id?: string
  participants?: string[] // participant_ids array
  participant_ids?: string[] // Alias for participants
  display_id?: number
  discussion_id_display?: string
  // Status and concluded tracking
  status?: DiscussionStatus
  concluded_by?: string
  concluded_at?: string
}

export interface DiscussionWithAuthor extends Discussion {
  author?: UserProfile
  replies?: DiscussionWithAuthor[]
  reply_count?: number
  concluded_by_user?: UserProfile // Profile of user who concluded
}

// Status Update types
export type StatusUpdateEntityType = 'project' | 'phase' | 'set' | 'requirement'
export type StatusUpdateType = 'general' | 'milestone' | 'blocker' | 'completed'

export interface StatusUpdate {
  id: string
  tenant_id: string
  entity_type: StatusUpdateEntityType
  entity_id: string
  title?: string
  content: string
  update_type: StatusUpdateType
  previous_status?: string
  new_status?: string
  show_in_client_portal: boolean
  author_id: string
  created_at: string
}

export interface StatusUpdateWithAuthor extends StatusUpdate {
  author?: UserProfile
}

// Form types for creating/updating entities
export interface CreateTenantInput {
  name: string
  slug?: string
}

export interface CreateClientInput {
  name: string
  company_name: string
  email?: string
  phone?: string
  overview?: string
  industry?: IndustryType
  location?: string
  status?: ClientStatus
  portal_enabled?: boolean
  relationship_manager_id?: string
  referral_source?: ReferralSource
}

export interface UpdateClientInput extends Partial<CreateClientInput> {
  status?: ClientStatus
}

// Atomic client + contact creation types
export interface CreateClientWithContactInput {
  client: {
    name: string
    company_name?: string
    status?: ClientStatus
    industry?: IndustryType
    location?: string
    overview?: string
    portal_enabled?: boolean
    referral_source?: ReferralSource
  }
  contact: {
    first_name: string
    last_name: string
    email?: string
    phone?: string
    role?: ContactRole
    relationship?: string
  }
}

export interface CreateClientWithContactResult {
  client: Client
  contact: Contact
}

export interface CreateContactInput {
  client_id?: string // Optional - contacts can be created independently
  first_name: string
  last_name: string
  email?: string
  phone?: string
  role?: ContactRole
  relationship?: string
  is_primary?: boolean
  // Address fields
  address_line1?: string
  address_line2?: string
  city?: string
  state?: string
  country?: string
  postal_code?: string
}

// For linking existing contacts to clients
export interface LinkContactToClientInput {
  client_id: string
  contact_id: string
  is_primary?: boolean
  role?: ContactRole
}

// For updating client-contact relationship (role, is_primary)
export interface UpdateClientContactInput {
  is_primary?: boolean
  role?: ContactRole
}

export interface UpdateContactInput extends Partial<Omit<CreateContactInput, 'client_id'>> {
  client_id?: string
}

export interface CreateProjectInput {
  client_id: string
  name: string
  description?: string
  project_code?: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  expected_start_date?: string
  expected_end_date?: string
  show_in_client_portal?: boolean
}

export interface UpdateProjectInput extends Partial<CreateProjectInput> {
  status?: ProjectStatus
  health?: ProjectHealth
  actual_start_date?: string
  actual_end_date?: string
  completion_date?: string // Deprecated - use completed_date
  completed_date?: string
}

export interface CreatePhaseInput {
  project_id: string
  name: string
  description?: string
  phase_order?: number
  owner_id?: string
  expected_start_date?: string
  expected_end_date?: string
  show_in_client_portal?: boolean
  // Enhanced phase fields
  status?: PhaseStatus
  lead_id?: string
  secondary_lead_id?: string
  urgency?: UrgencyLevel
  importance?: ImportanceLevel
  notes?: string
  is_template?: boolean
}

export interface UpdatePhaseInput extends Partial<CreatePhaseInput> {
  actual_start_date?: string
  actual_end_date?: string
  completed_date?: string
}

export interface CreateSetInput {
  client_id: string // Required - sets always belong to a client
  project_id?: string // Optional - sets can exist without a project
  phase_id?: string
  name: string
  description?: string
  set_order?: number
  urgency?: UrgencyLevel
  importance?: ImportanceLevel
  expected_start_date?: string
  expected_end_date?: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  budget_days?: number
  budget_hours?: number
  show_in_client_portal?: boolean
}

export interface UpdateSetInput extends Omit<Partial<CreateSetInput>, 'project_id' | 'phase_id' | 'lead_id' | 'secondary_lead_id' | 'pm_id' | 'expected_start_date' | 'expected_end_date'> {
  status?: SetStatus
  // Date fields allow null to explicitly clear the database column
  actual_start_date?: string | null
  actual_end_date?: string | null
  completion_date?: string | null
  expected_start_date?: string | null
  expected_end_date?: string | null
  // UUID fields allow null to explicitly clear the database column
  project_id?: string | null
  phase_id?: string | null
  lead_id?: string | null
  secondary_lead_id?: string | null
  pm_id?: string | null
}

export interface CreateRequirementInput {
  client_id?: string | null // Required unless sales_lead_id is set
  sales_lead_id?: string | null // The sales pipeline Lead this task belongs to
  set_id?: string
  pitch_id?: string // Optional pitch grouping within a set
  title: string
  description?: string
  requirement_order?: number
  requirement_type?: RequirementType
  is_task?: boolean // When true, appears in Global Tasks view
  urgency?: UrgencyLevel
  importance?: ImportanceLevel
  requires_document?: boolean
  requires_review?: boolean
  reviewer_id?: string
  expected_start_date?: string
  expected_due_date?: string
  actual_due_date?: string
  completed_date?: string
  estimated_hours?: number
  assigned_to_id?: string
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  show_in_client_portal?: boolean
}

export interface UpdateRequirementInput extends Omit<Partial<CreateRequirementInput>, 'client_id' | 'sales_lead_id' | 'set_id' | 'pitch_id' | 'assigned_to_id' | 'reviewer_id' | 'lead_id' | 'secondary_lead_id' | 'pm_id'> {
  // FK fields can be explicitly set to null to clear them
  client_id?: string | null
  sales_lead_id?: string | null
  set_id?: string | null
  pitch_id?: string | null
  assigned_to_id?: string | null
  reviewer_id?: string | null
  lead_id?: string | null
  secondary_lead_id?: string | null
  pm_id?: string | null
  // Status fields
  status?: RequirementStatus
  review_status?: ReviewStatus
  actual_start_date?: string | null
  actual_hours?: number
  reviewed_at?: string
}

export interface CreateDiscussionInput {
  entity_type: EntityType
  entity_id: string
  parent_discussion_id?: string
  subject?: string // Title for top-level discussions
  content: string
  is_internal?: boolean
  participant_ids?: string[] // Users participating in the discussion
}

export interface CreateStatusUpdateInput {
  entity_type: StatusUpdateEntityType
  entity_id: string
  title?: string
  content: string
  update_type?: StatusUpdateType
  previous_status?: string
  new_status?: string
  show_in_client_portal?: boolean
}

// Dashboard stats
export interface DashboardStats {
  totalProjects: number
  activeProjects: number
  totalSets: number
  openSets: number
  totalRequirements: number
  myRequirements: number
  completedRequirements: number
  overdueRequirements: number
}

// Audit trail info
export interface AuditInfo {
  created_at: string
  created_by: string
  updated_at: string
  updated_by?: string
  creator?: UserProfile
  updater?: UserProfile
}

// ============================================================================
// V2 FEATURES: Document Catalog, Pitches, Enhanced Phases, Templates, Leads
// ============================================================================

// Document Catalog types
export type DocumentCatalogCategory = 'deliverable' | 'legal' | 'internal' | 'reference'

export interface DocumentCatalog {
  id: string
  tenant_id: string
  display_id: number
  name: string
  description?: string
  category: DocumentCatalogCategory
  is_client_deliverable: boolean
  file_type_hint?: string
  is_active: boolean
  usage_count: number
  created_at: string
  created_by?: string
  updated_at: string
  updated_by?: string
  deleted_at?: string
}

export interface CreateDocumentCatalogInput {
  name: string
  description?: string
  category: DocumentCatalogCategory
  is_client_deliverable?: boolean
  file_type_hint?: string
  is_active?: boolean
}

export interface UpdateDocumentCatalogInput extends Partial<CreateDocumentCatalogInput> {}

// Enhanced Document types (updated)
// phase_id and pitch_id are now part of base Document interface
export interface EnhancedDocument extends Document {
  document_catalog_id?: string
  has_file?: boolean
  document_catalog?: DocumentCatalog
}

// Pitch types
export type PitchStatus = 'not_started' | 'in_progress' | 'completed' | 'blocked' | 'on_hold'

export interface Pitch {
  id: string
  tenant_id: string
  set_id: string // Required - pitches MUST have a parent set
  display_id: number
  pitch_id_display?: string
  name: string
  description?: string
  lead_id?: string
  secondary_lead_id?: string
  order_key: number
  order_manual?: number
  predecessor_pitch_id?: string
  successor_pitch_id?: string
  expected_start_date?: string
  expected_end_date?: string
  actual_start_date?: string
  actual_end_date?: string
  // Completion tracking
  completed_date?: string
  completed_by?: string
  // Key dates (rippled from children)
  key_start_date?: string
  key_end_date?: string
  computed_status?: ComputedStatus
  urgency: UrgencyLevel
  importance: ImportanceLevel
  priority: number
  status: PitchStatus
  completion_percentage: number
  show_in_client_portal: boolean
  is_template: boolean
  notes?: string
  created_at: string
  created_by?: string
  updated_at: string
  updated_by?: string
  deleted_at?: string
}

export interface PitchWithRelations extends Pitch {
  sets?: SetWithRelations
  lead?: UserProfile
  secondary_lead?: UserProfile
  requirements?: RequirementWithRelations[]
  creator?: UserProfile
  updater?: UserProfile
}

export interface CreatePitchInput {
  set_id: string // Required
  name: string
  description?: string
  lead_id?: string
  secondary_lead_id?: string
  order_manual?: number
  predecessor_pitch_id?: string
  successor_pitch_id?: string
  expected_start_date?: string
  expected_end_date?: string
  urgency?: UrgencyLevel
  importance?: ImportanceLevel
  show_in_client_portal?: boolean
  is_template?: boolean
  notes?: string
}

export interface UpdatePitchInput extends Partial<Omit<CreatePitchInput, 'set_id'>> {
  status?: PitchStatus
  actual_start_date?: string
  actual_end_date?: string
  completed_date?: string
}

// Enhanced Phase types (with new fields)
export interface EnhancedProjectPhase extends ProjectPhase {
  phase_id_display?: string
  lead_id?: string
  secondary_lead_id?: string
  order_key?: number
  order_manual?: number
  predecessor_phase_id?: string
  successor_phase_id?: string
  urgency?: UrgencyLevel
  importance?: ImportanceLevel
  priority?: number
  notes?: string
  is_template?: boolean
  lead?: UserProfile
  secondary_lead?: UserProfile
  pitches?: Pitch[]
  // Relation populated by API select
  projects?: {
    id: string
    name: string
    client_id: string
    clients?: {
      id: string
      name: string
    }
  }
  creator?: UserProfile
  updater?: UserProfile
}

// Lead types
export type LeadStatus = 'new' | 'contacted' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost'
export type CompanySize = '1-10' | '11-50' | '51-200' | '201-500' | '500+'

export interface Lead {
  id: string
  tenant_id: string
  display_id: number
  lead_id_display?: string
  lead_name: string
  description?: string
  status: LeadStatus
  industry?: string
  website?: string
  phone?: string
  email?: string
  city?: string
  state?: string
  address?: string
  company_size?: CompanySize
  estimated_value?: number
  estimated_close_date?: string
  source?: ReferralSource
  source_automation_name?: string
  lead_owner_id?: string
  converted_to_client_id?: string
  converted_at?: string
  lost_reason?: string
  lost_reason_notes?: string
  notes?: string
  created_at: string
  created_by?: string
  updated_at: string
  updated_by?: string
  deleted_at?: string
}

export interface LeadWithRelations extends Lead {
  lead_owner?: UserProfile
  converted_to_client?: Client
  lead_contacts?: LeadContactWithRelations[]
  creator?: UserProfile
  updater?: UserProfile
}

export interface CreateLeadInput {
  lead_name: string
  description?: string
  status?: LeadStatus
  industry?: string
  website?: string
  phone?: string
  email?: string
  city?: string
  state?: string
  address?: string
  company_size?: CompanySize
  estimated_value?: number
  estimated_close_date?: string
  source?: ReferralSource
  lead_owner_id?: string
  notes?: string
}

export interface UpdateLeadInput extends Partial<CreateLeadInput> {
  lost_reason?: string
  lost_reason_notes?: string
}

// Lead Contact types
export interface LeadContact {
  id: string
  tenant_id: string
  lead_id: string
  contact_id: string
  is_primary: boolean
  is_decision_maker: boolean
  role_at_lead?: string
  notes?: string
  created_at: string
  created_by?: string
  updated_at: string
  updated_by?: string
  deleted_at?: string
}

export interface LeadContactWithRelations extends LeadContact {
  leads?: Lead
  contacts?: Contact
}

export interface LinkLeadContactInput {
  lead_id: string
  contact_id: string
  is_primary?: boolean
  is_decision_maker?: boolean
  role_at_lead?: string
  notes?: string
}

// Template-related types
export interface TemplateEntity {
  is_template: boolean
}

export interface DuplicateProjectOptions {
  new_client_id?: string
  new_name?: string
  include_children?: boolean
  clear_dates?: boolean
  clear_assignments?: boolean
  as_template?: boolean
}

export interface ConvertLeadOptions {
  client_name?: string
  relationship_manager_id?: string
  copy_contacts?: boolean
  copy_documents?: boolean
}

// ============================================================================
// V3 FEATURES: Polymorphic Notes System, My Work Dashboard
// ============================================================================

// Note types
export type NoteType = 'meeting' | 'internal' | 'client'
export type NoteParentEntityType = 'client' | 'project' | 'phase' | 'set' | 'pitch' | 'requirement' | 'lead' | 'contact'

export interface Note {
  id: string
  tenant_id: string
  display_id: number
  title: string
  description?: string
  note_type: NoteType
  parent_entity_type: NoteParentEntityType
  parent_entity_id: string
  is_pinned: boolean
  created_at: string
  created_by?: string
  updated_at: string
  updated_by?: string
  deleted_at?: string
}

export interface NoteWithAuthor extends Note {
  author?: UserProfile
}

export interface CreateNoteInput {
  parent_entity_type: NoteParentEntityType
  parent_entity_id: string
  title: string
  description?: string
  note_type?: NoteType
  is_pinned?: boolean
}

export interface UpdateNoteInput {
  title?: string
  description?: string
  note_type?: NoteType
  is_pinned?: boolean
}

// Latest note for entity (for roll-up display in tables)
export interface EntityLatestNote {
  parent_entity_type: NoteParentEntityType
  parent_entity_id: string
  note_id: string
  latest_note_title: string
  latest_note_description?: string
  latest_note_type: NoteType
  latest_note_created_at: string
  latest_note_created_by?: string
  latest_note_author_name?: string
}

// My Work KPIs
export interface MyWorkKpis {
  sets: { active: number; past_due: number }
  pitches: { active: number; past_due: number }
  tasks: { active: number; past_due: number }
  requirements: { active: number; past_due: number }
}

// Unified work item (from my_work_items view)
export type WorkItemType = 'set' | 'pitch' | 'requirement'

export interface MyWorkItem {
  item_type: WorkItemType
  id: string
  tenant_id: string
  name: string
  description?: string
  status: string // Now contains computed_status from database
  computed_status?: ComputedStatus
  priority: number
  expected_start_date?: string
  expected_due_date?: string
  key_start_date?: string
  key_end_date?: string
  key_due_date?: string
  completion_percentage: number
  lead_id?: string
  secondary_lead_id?: string
  pm_id?: string
  assigned_to_id?: string
  client_id?: string
  project_id?: string
  set_id?: string
  pitch_id?: string
  client_name?: string
  project_name?: string
  set_name?: string
  pitch_name?: string
  created_at: string
}

// ============================================================================
// PASSWORD MANAGER TYPES
// ============================================================================

export interface Password {
  id: string
  display_id: number | null
  tenant_id: string
  application_name: string
  url: string | null
  username: string | null
  email: string | null
  /**
   * NOT returned by the API. The secret is encrypted at rest (migration 070)
   * and SELECT on the column is revoked for the `authenticated` role, so it is
   * only ever obtained one row at a time via `passwordsApi.reveal(id)`.
   */
  password?: never
  category: string | null
  notes: string | null
  password_changed_at: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
  // Joined profile data (from API select with creator/updater joins)
  creator?: { full_name: string | null; avatar_url: string | null }
  updater?: { full_name: string | null; avatar_url: string | null }
}

export interface CreatePasswordInput {
  application_name: string
  url?: string | null
  username?: string | null
  email?: string | null
  password: string
  category?: string | null
  notes?: string | null
  password_changed_at?: string | null
}

export type UpdatePasswordInput = Partial<CreatePasswordInput>

// ============================================================================
// FINANCIAL MANAGER TYPES
// ============================================================================

// ─── Financial Groups ────────────────────────────────────────
export interface FinancialGroup {
  id: string
  tenant_id: string
  name: string
  type: 'expense' | 'revenue' | 'both'
  color: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
}

export interface CreateFinancialGroupInput {
  name: string
  type: 'expense' | 'revenue' | 'both'
  color?: string | null
}

export type UpdateFinancialGroupInput = Partial<CreateFinancialGroupInput>

// ─── Financial Entries ───────────────────────────────────────
export interface FinancialEntry {
  id: string
  display_id: string | null
  tenant_id: string
  type: 'expense' | 'revenue'
  group_id: string | null
  name: string
  description: string | null
  amount: number
  currency: string
  is_recurring: boolean
  frequency: 'weekly' | 'monthly' | 'quarterly' | 'yearly' | null
  recurrence_day: number | null
  start_date: string
  end_date: string | null
  client_id: string | null
  vendor: string | null
  reference_number: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
  // Joined
  group?: FinancialGroup | null
  client?: { id: string; name: string } | null
  creator?: { full_name: string | null; avatar_url: string | null }
  updater?: { full_name: string | null; avatar_url: string | null }
  occurrences?: FinancialOccurrence[]
}

export interface CreateFinancialEntryInput {
  type: 'expense' | 'revenue'
  group_id?: string | null
  name: string
  description?: string | null
  amount: number
  currency?: string
  is_recurring: boolean
  frequency?: 'weekly' | 'monthly' | 'quarterly' | 'yearly' | null
  recurrence_day?: number | null
  start_date: string
  end_date?: string | null
  client_id?: string | null
  vendor?: string | null
  reference_number?: string | null
}

export type UpdateFinancialEntryInput = Partial<CreateFinancialEntryInput>

// ─── Financial Occurrences ───────────────────────────────────
export interface FinancialOccurrence {
  id: string
  tenant_id: string
  entry_id: string
  due_date: string
  amount: number
  currency: string
  status: 'pending' | 'paid' | 'received' | 'overdue' | 'cancelled'
  paid_date: string | null
  notes: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface CreateFinancialOccurrenceInput {
  entry_id: string
  due_date: string
  amount: number
  currency?: string
  status?: 'pending' | 'paid' | 'received' | 'overdue' | 'cancelled'
}

export interface UpdateFinancialOccurrenceInput {
  status?: 'pending' | 'paid' | 'received' | 'overdue' | 'cancelled'
  paid_date?: string | null
  amount?: number
  notes?: string | null
}

// ============================================================================
// COMPETITOR TRACKER TYPES
// ============================================================================

export interface Competitor {
  id: string
  display_id: number | null
  tenant_id: string
  name: string
  website: string | null
  industry: string | null
  description: string | null
  status: 'active' | 'inactive' | 'acquired' | 'defunct'
  threat_level: 'low' | 'medium' | 'high' | 'critical' | null
  target_market: string | null
  pricing_model: string | null
  pricing_notes: string | null
  strengths: string | null
  weaknesses: string | null
  differentiators: string | null
  linkedin_url: string | null
  twitter_url: string | null
  crunchbase_url: string | null
  client_id: string | null
  tags: string[]
  last_reviewed_at: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
  // Joined
  client?: { id: string; name: string } | null
  creator?: { full_name: string | null; avatar_url: string | null }
  updater?: { full_name: string | null; avatar_url: string | null }
}

export interface CreateCompetitorInput {
  name: string
  website?: string | null
  industry?: string | null
  description?: string | null
  status?: 'active' | 'inactive' | 'acquired' | 'defunct'
  threat_level?: 'low' | 'medium' | 'high' | 'critical' | null
  target_market?: string | null
  pricing_model?: string | null
  pricing_notes?: string | null
  strengths?: string | null
  weaknesses?: string | null
  differentiators?: string | null
  linkedin_url?: string | null
  twitter_url?: string | null
  crunchbase_url?: string | null
  client_id?: string | null
  tags?: string[]
}

export type UpdateCompetitorInput = Partial<CreateCompetitorInput> & {
  last_reviewed_at?: string | null
}

// ============================================================================
// COMPANY DOCUMENTS TYPES (SOPs, Protocols, Processing Guides)
// ============================================================================

export type CompanyDocumentType =
  | 'sop'
  | 'protocol'
  | 'processing_guide'
  | 'policy'
  | 'procedure'
  | 'form'
  | 'template'
  | 'checklist'
  | 'contract'
  | 'certificate'
  | 'training'
  | 'other'

export type CompanyDocumentStatus =
  | 'draft'
  | 'in_review'
  | 'active'
  | 'archived'
  | 'superseded'

export type CompanyDocumentConfidentiality =
  | 'public'
  | 'internal'
  | 'restricted'
  | 'confidential'

export type CompanyDocumentAccessAction =
  | 'view'
  | 'download'
  | 'print_blocked'
  | 'download_blocked'
  | 'acknowledge'

export interface CompanyDocument {
  id: string
  display_id: number | null
  tenant_id: string

  title: string
  description: string | null
  document_type: CompanyDocumentType
  category: string | null
  reference_code: string | null

  status: CompanyDocumentStatus
  version: string
  effective_date: string | null
  review_due_date: string | null
  owner_user_id: string | null

  confidentiality: CompanyDocumentConfidentiality
  allow_download: boolean
  watermark_on_view: boolean
  requires_acknowledgement: boolean

  storage_path: string | null
  file_name: string | null
  file_type: string | null
  file_size_bytes: number | null
  file_checksum: string | null

  external_link: string | null
  tags: string[]

  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
}

export interface CompanyDocumentWithPeople extends CompanyDocument {
  owner?: UserProfile | null
  creator?: UserProfile | null
  updater?: UserProfile | null
}

export interface CreateCompanyDocumentInput {
  title: string
  description?: string | null
  document_type: CompanyDocumentType
  category?: string | null
  reference_code?: string | null
  status?: CompanyDocumentStatus
  version?: string
  effective_date?: string | null
  review_due_date?: string | null
  owner_user_id?: string | null
  confidentiality?: CompanyDocumentConfidentiality
  allow_download?: boolean
  watermark_on_view?: boolean
  requires_acknowledgement?: boolean
  storage_path?: string | null
  file_name?: string | null
  file_type?: string | null
  file_size_bytes?: number | null
  file_checksum?: string | null
  external_link?: string | null
  tags?: string[]
}

export type UpdateCompanyDocumentInput = Partial<CreateCompanyDocumentInput>

export interface CompanyDocumentVersion {
  id: string
  tenant_id: string
  company_document_id: string
  version: string
  change_summary: string | null
  storage_path: string | null
  file_name: string | null
  file_type: string | null
  file_size_bytes: number | null
  file_checksum: string | null
  created_at: string
  created_by: string | null
  creator?: UserProfile | null
}

export interface CompanyDocumentAccessLogEntry {
  id: string
  tenant_id: string
  company_document_id: string
  user_id: string
  action: CompanyDocumentAccessAction
  user_agent: string | null
  accessed_at: string
  user?: UserProfile | null
}

export interface CompanyDocumentAcknowledgement {
  id: string
  tenant_id: string
  company_document_id: string
  user_id: string
  version: string
  acknowledged_at: string
  user?: UserProfile | null
}

// ============================================================================
// SESSION SECURITY TYPES
// ============================================================================

export interface TenantSecuritySettings {
  tenant_id: string
  idle_timeout_minutes: number
  absolute_session_hours: number
  warn_before_logout_seconds: number
  allow_remember_device: boolean
  remember_device_days: number
  block_document_download: boolean
  signed_url_ttl_seconds: number
  created_at: string
  updated_at: string
  updated_by: string | null
}

export type UpdateTenantSecuritySettingsInput = Partial<
  Omit<TenantSecuritySettings, 'tenant_id' | 'created_at' | 'updated_at' | 'updated_by'>
>

/** Strictest policy across every tenant the current user belongs to. */
export interface EffectiveSessionPolicy {
  idle_timeout_minutes: number
  absolute_session_hours: number
  warn_before_logout_seconds: number
  allow_remember_device: boolean
  remember_device_days: number
  block_document_download: boolean
  signed_url_ttl_seconds: number
}

export type AuthEventType =
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'idle_timeout'
  | 'absolute_timeout'
  | 'password_changed'
  | 'session_refresh_failed'
  | 'rate_limited'

export interface AuthEvent {
  id: string
  tenant_id: string | null
  user_id: string | null
  email: string | null
  event_type: AuthEventType
  user_agent: string | null
  detail: string | null
  occurred_at: string
}

/** Append-only audit trail for the password manager (migration 070). */
export type PasswordAccessAction = 'reveal' | 'create' | 'update' | 'delete'

export interface PasswordAccessLogEntry {
  id: string
  tenant_id: string
  password_id: string
  user_id: string
  action: PasswordAccessAction
  accessed_at: string
  user?: UserProfile | null
}

// ============================================================================
// Lead notification settings (migration 072)
// ============================================================================

/** Per tenant: who is emailed about new leads, and who website mock-up tasks go to. */
export interface LeadIntakeSettings {
  tenant_id: string
  /** user_profiles.id of team members who get the new-lead email */
  notify_user_ids: string[]
  /** Extra addresses that get it too */
  notify_emails: string[]
  /** user_profiles.id assigned website mock-up tasks; null = the intake user */
  mockup_task_assignee_id: string | null
  /** Email for leads added in LineUp (UI, imports); website requests always email */
  notify_on_new_leads: boolean
  /** Email a confirmation to the person who sent a website request (migration 073). Sent only
   *  once a sysadmin has set up a sender for the organization. */
  confirm_to_contact: boolean
  created_at: string
  updated_at: string
  created_by?: string | null
  updated_by?: string | null
}

export type UpdateLeadIntakeSettingsInput = Pick<
  LeadIntakeSettings,
  | 'notify_user_ids'
  | 'notify_emails'
  | 'mockup_task_assignee_id'
  | 'notify_on_new_leads'
  | 'confirm_to_contact'
>

// ============================================================================
// In-app notifications (migration 075)
// ============================================================================

export type UserNotificationType =
  | 'streak_reminder'
  | 'streak_last_call'
  | 'streak_nudge'
  | 'streak_milestone'
  | 'streak_team_milestone'

export interface UserNotification {
  id: string
  display_id: number
  tenant_id: string
  user_id: string
  type: UserNotificationType
  title: string
  body: string | null
  /** In-app route, e.g. /streaks/<id> */
  link: string | null
  entity_type: string | null
  entity_id: string | null
  data: Record<string, unknown>
  read_at: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
}

// ============================================================================
// Streaks (migrations 076, 077) - spec: .planning/STREAKS-BUILD-PLAN.md
// ============================================================================

export type StreakFrequency = 'daily'
export type StreakVisibility = 'members' | 'admins'
export type StreakStatus = 'active' | 'paused' | 'archived'
/** Stored day status. */
export type StreakDayStatus = 'open' | 'completed' | 'missed' | 'restored'
/** Derived in the UI, never stored (spec 3.6). */
export type StreakDayUiState = 'done' | 'due' | 'at_risk' | 'in_grace' | 'missed' | 'restored'
export type StreakEntrySource = 'app' | 'email'

export interface Streak {
  id: string
  display_id: number
  tenant_id: string
  title: string
  /** Rich text HTML (sanitize before render) */
  description: string | null
  frequency: StreakFrequency
  grace_minutes: number
  /** 'HH:MM:SS', member's local time */
  default_reminder_time: string
  last_call_enabled: boolean
  min_entry_chars: number
  visibility: StreakVisibility
  team_threshold_pct: number
  /** YYYY-MM-DD */
  start_date: string
  status: StreakStatus
  paused_at: string | null
  resumed_at: string | null
  archived_at: string | null
  team_current_count: number
  team_best_count: number
  team_last_qualified_date: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
}

export interface StreakMember {
  id: string
  display_id: number
  tenant_id: string
  streak_id: string
  user_id: string
  /** 'HH:MM:SS' or null = streak default */
  reminder_time_override: string | null
  reminders_enabled: boolean
  joined_on: string
  removed_at: string | null
  current_count: number
  best_count: number
  last_completed_date: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  deleted_at: string | null
}

export interface StreakDay {
  id: string
  display_id: number
  tenant_id: string
  streak_id: string
  member_id: string
  user_id: string
  /** Member's local date, YYYY-MM-DD */
  period_date: string
  timezone: string
  opens_at: string
  due_at: string
  closes_at: string
  status: StreakDayStatus
  completed_at: string | null
  completed_via: StreakEntrySource | null
  reminder_sent_at: string | null
  last_call_sent_at: string | null
  restored_by: string | null
  restored_at: string | null
  restore_reason: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface StreakEntry {
  id: string
  display_id: number
  tenant_id: string
  streak_day_id: string
  streak_id: string
  user_id: string
  /** Sanitized rich text HTML */
  content: string
  plain_text_length: number
  source: StreakEntrySource
  email_message_id: string | null
  edited_at: string | null
  created_at: string
  created_by: string | null
  updated_at: string
  deleted_at: string | null
}

export interface StreakMilestone {
  id: string
  display_id: number
  tenant_id: string
  streak_id: string
  /** null = team milestone */
  member_id: string | null
  user_id: string | null
  milestone_value: number
  achieved_on: string
  celebrated_at: string | null
  created_at: string
}

export interface StreakNudge {
  id: string
  tenant_id: string
  streak_id: string
  from_user_id: string
  to_user_id: string
  period_date: string
  created_at: string
}

/** Arguments of the streak_create RPC. */
export interface CreateStreakInput {
  p_tenant_id: string
  p_title: string
  p_description?: string | null
  /** auth user ids; omit for "just me" */
  p_member_user_ids?: string[]
  p_grace_minutes?: number
  p_default_reminder_time?: string
  p_last_call_enabled?: boolean
  p_min_entry_chars?: number
  p_visibility?: StreakVisibility
  p_team_threshold_pct?: number
  p_start_date?: string
}

/** Settings editable in place on the streaks table (column grants, migration 076). */
export type UpdateStreakSettingsInput = Partial<
  Pick<
    Streak,
    | 'title'
    | 'description'
    | 'grace_minutes'
    | 'default_reminder_time'
    | 'last_call_enabled'
    | 'min_entry_chars'
    | 'visibility'
    | 'team_threshold_pct'
  >
>

/** Result of the streak_log_entry RPC. */
export interface StreakLogEntryResult {
  entry_id: string
  day_id: string
  period_date: string
  day_status: StreakDayStatus
  closes_at: string
  current_count: number
  best_count: number
  uncelebrated_milestones: { id: string; value: number }[]
}

export interface StreakMemberWithProfile extends StreakMember {
  profile: Pick<UserProfile, 'user_id' | 'full_name' | 'first_name' | 'last_name' | 'avatar_url' | 'timezone'> | null
}

/** The review section of a streak (Phase 5): the last 30 days and earned milestones. */
export interface StreakReview {
  /** Every member's days from `from` (YYYY-MM-DD) on, removed members included */
  days: StreakDay[]
  /** Member and team milestones (team: member_id null), ascending */
  milestones: StreakMilestone[]
  /** user_ids the caller has nudged for their current day */
  nudgedUserIds: string[]
  from: string
}

/** An entry in the review timeline, with the day it counts for. */
export interface StreakTimelineEntry extends StreakEntry {
  period_date: string
  /** The membership the day belongs to (a re-added member has a new one) */
  member_id: string
}

export interface StreakTimelineFilters {
  userId?: string | null
  /** YYYY-MM-DD, inclusive */
  from?: string | null
  to?: string | null
}

/** A single member-day for the Quick-View panel. */
export interface StreakDayDetail {
  day: StreakDay
  streak: Pick<Streak, 'id' | 'title' | 'visibility' | 'tenant_id' | 'status'>
  profile: StreakMemberWithProfile['profile']
  entries: StreakEntry[]
  restored_by_name: string | null
}

/** One of the caller's active streaks, with what the check-in needs (Phase 4). */
export interface StreakCheckIn {
  streak: StreakWithSummary
  /** The caller's own membership */
  member: StreakMemberWithProfile
  /** The caller's days whose window is open now (yesterday in grace, today), oldest first */
  openDays: StreakDay[]
  /** The caller's live entries on those days, oldest first */
  entries: StreakEntry[]
  /** Milestone values the caller has earned on this streak, ascending */
  milestones: number[]
}

/** A milestone the caller earned but has not been shown yet. */
export interface StreakMilestoneToCelebrate extends StreakMilestone {
  streak_title: string
}

/** A streak with what the overview grid and detail header need. */
export interface StreakWithSummary extends Streak {
  /** Active members (removed_at IS NULL) */
  members: StreakMemberWithProfile[]
  /** Members removed earlier; their history stays visible */
  removed_members: StreakMemberWithProfile[]
  /** Each active member's current local day (opens_at <= now < due_at) */
  today: {
    logged: number
    total: number
    days: Pick<StreakDay, 'id' | 'user_id' | 'member_id' | 'period_date' | 'status' | 'due_at' | 'closes_at' | 'timezone'>[]
  }
}
