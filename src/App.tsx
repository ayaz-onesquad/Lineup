import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { QueryCache, QueryClient, QueryClientProvider, MutationCache } from '@tanstack/react-query'
import { reportError } from '@/lib/errorReporting'
import { Toaster } from '@/components/ui/toaster'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/components/providers/AuthProvider'
import { SessionTimeoutProvider } from '@/components/providers/SessionTimeoutProvider'
import { ErrorBoundary } from '@/components/shared/ErrorBoundary'

// Auth pages
import { LoginPage } from '@/pages/auth/LoginPage'
import { ForgotPasswordPage } from '@/pages/auth/ForgotPasswordPage'
import { OnboardingPage } from '@/pages/auth/OnboardingPage'

// Main app pages
import { DashboardPage } from '@/pages/dashboard/DashboardPage'
import { ClientsPage } from '@/pages/clients/ClientsPage'
import { ClientDetailPage } from '@/pages/clients/ClientDetailPage'
import { ContactsPage } from '@/pages/contacts/ContactsPage'
import { ContactDetailPage } from '@/pages/contacts/ContactDetailPage'
import { ProjectsPage } from '@/pages/projects/ProjectsPage'
import { ProjectDetailPage } from '@/pages/projects/ProjectDetailPage'
import { SetsPage } from '@/pages/sets/SetsPage'
import { SetDetailPage } from '@/pages/sets/SetDetailPage'
import { RequirementsPage } from '@/pages/requirements/RequirementsPage'
import { RequirementDetailPage } from '@/pages/requirements/RequirementDetailPage'
import { SettingsPage } from '@/pages/settings/SettingsPage'
import { TeamPage } from '@/pages/settings/TeamPage'
import { SecuritySettingsPage } from '@/pages/settings/SecuritySettingsPage'
import { NotificationsSettingsPage } from '@/pages/settings/NotificationsSettingsPage'

// V2 Pages
import { LeadsPage } from '@/pages/leads/LeadsPage'
import { LeadDetailPage } from '@/pages/leads/LeadDetailPage'
import { PitchesPage } from '@/pages/pitches/PitchesPage'
import { PitchDetailPage } from '@/pages/pitches/PitchDetailPage'
import { PhasesPage } from '@/pages/phases/PhasesPage'
import { PhaseDetailPage } from '@/pages/phases/PhaseDetailPage'
import { DocumentCatalogPage } from '@/pages/settings/DocumentCatalogPage'
import { TemplatesPage } from '@/pages/templates/TemplatesPage'
import { DocumentsPage } from '@/pages/documents/DocumentsPage'
import { CompanyDocumentsPage, CompanyDocumentDetailPage } from '@/pages/company-documents'
import { DocumentDetailPage } from '@/pages/documents/DocumentDetailPage'
import { NotesPage, NoteDetailPage } from '@/pages/notes'
import { DiscussionsPage, DiscussionDetailPage } from '@/pages/discussions'
import { PasswordsPage, PasswordDetailPage } from '@/pages/passwords'
import { FinancialsPage } from '@/pages/financials/FinancialsPage'
import { FinancialEntryDetailPage } from '@/pages/financials/FinancialEntryDetailPage'
import { CompetitorsPage, CompetitorDetailPage } from '@/pages/competitors'
import { LeadGeneratorPage } from '@/pages/lead-generator'
import { StreaksPage, StreakDetailPage } from '@/pages/streaks'

// Client Portal
import { PortalLoginPage } from '@/pages/portal/PortalLoginPage'
import { PortalDashboardPage } from '@/pages/portal/PortalDashboardPage'
import { PortalProjectPage } from '@/pages/portal/PortalProjectPage'

// Admin Portal
import { AdminLoginPage } from '@/pages/admin/AdminLoginPage'
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage'
import { AdminTenantDetailPage } from '@/pages/admin/AdminTenantDetailPage'
import { SupportDashboardPage } from '@/pages/admin/SupportDashboardPage'
import { AdminNotificationsPage } from '@/pages/admin/AdminNotificationsPage'
import { AdminNotificationLogPage } from '@/pages/admin/AdminNotificationLogPage'
import { AdminErrorsPage } from '@/pages/admin/AdminErrorsPage'

// Support Tickets
import { MyTicketsPage } from '@/pages/tickets/MyTicketsPage'

// Layouts
import { MainLayout } from '@/components/layouts/MainLayout'
import { AuthLayout } from '@/components/layouts/AuthLayout'
import { PortalLayout } from '@/components/layouts/PortalLayout'
import { AdminLayout } from '@/components/layouts/AdminLayout'

// Guards
import { AuthGuard } from '@/components/guards/AuthGuard'
import { TenantGuard } from '@/components/guards/TenantGuard'
import { AdminGuard } from '@/components/guards/AdminGuard'
import { InternalGuard } from '@/components/guards/InternalGuard'

// Every failed query and mutation is reported, which is where Supabase errors
// (RLS denials, constraint violations, missing tables) surface. Pages still
// show their own toast or error state; this only records it.
const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) =>
      reportError(error, { context: { kind: 'query', queryKey: query.queryKey.slice(0, 4) } }),
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) =>
      reportError(error, {
        context: { kind: 'mutation', mutationKey: mutation.options.mutationKey ?? null },
      }),
  }),
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 1,
    },
  },
})

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BrowserRouter>
          <ErrorBoundary>
            <AuthProvider>
              <SessionTimeoutProvider>
              <Routes>
            {/* Public Auth Routes */}
            <Route element={<AuthLayout />}>
              <Route path="/login" element={<LoginPage />} />
              {/* Signup is deprecated - redirect to login (closed-loop user model) */}
              <Route path="/signup" element={<Navigate to="/login" replace />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            </Route>

            {/* Onboarding (requires auth but no tenant) */}
            <Route
              path="/onboarding"
              element={
                <AuthGuard>
                  <OnboardingPage />
                </AuthGuard>
              }
            />

            {/* Main App Routes (requires auth + tenant) */}
            <Route
              element={
                <AuthGuard>
                  <TenantGuard>
                    <MainLayout />
                  </TenantGuard>
                </AuthGuard>
              }
            >
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/clients" element={<ClientsPage />} />
              <Route path="/clients/:clientId" element={<ClientDetailPage />} />
              <Route path="/contacts" element={<ContactsPage />} />
              <Route path="/contacts/:contactId" element={<ContactDetailPage />} />
              <Route path="/projects" element={<ProjectsPage />} />
              <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
              <Route path="/phases" element={<PhasesPage />} />
              <Route path="/phases/:phaseId" element={<PhaseDetailPage />} />
              <Route path="/sets" element={<SetsPage />} />
              <Route path="/sets/:setId" element={<SetDetailPage />} />
              <Route path="/requirements" element={<RequirementsPage />} />
              <Route path="/requirements/:requirementId" element={<RequirementDetailPage />} />
              <Route path="/leads" element={<LeadsPage />} />
              <Route path="/leads/:leadId" element={<LeadDetailPage />} />
              <Route path="/pitches" element={<PitchesPage />} />
              <Route path="/pitches/:pitchId" element={<PitchDetailPage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/documents" element={<DocumentsPage />} />
              <Route path="/documents/:documentId" element={<DocumentDetailPage />} />
              {/* Company Documents - SOPs, protocols, processing guides.
                  Readable by the whole tenant; confidentiality enforced by RLS. */}
              <Route path="/company-documents" element={<CompanyDocumentsPage />} />
              <Route path="/company-documents/:documentId" element={<CompanyDocumentDetailPage />} />
              {/* Streaks - internal team members only (client users are sent to
                  the portal; RLS returns nothing to them anyway). */}
              <Route path="/streaks" element={<InternalGuard><StreaksPage /></InternalGuard>} />
              <Route path="/streaks/:streakId" element={<InternalGuard><StreakDetailPage /></InternalGuard>} />
              <Route path="/notes" element={<NotesPage />} />
              <Route path="/notes/:noteId" element={<NoteDetailPage />} />
              <Route path="/discussions" element={<DiscussionsPage />} />
              <Route path="/discussions/:discussionId" element={<DiscussionDetailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/settings/security" element={<SecuritySettingsPage />} />
              <Route path="/settings/team" element={<TeamPage />} />
              <Route path="/settings/document-catalog" element={<DocumentCatalogPage />} />
              <Route path="/settings/notifications" element={<NotificationsSettingsPage />} />
              <Route path="/my-tickets" element={<MyTicketsPage />} />
              {/* Password Manager - org_admin only (RLS enforced at DB level) */}
              <Route path="/passwords" element={<PasswordsPage />} />
              <Route path="/passwords/:passwordId" element={<PasswordDetailPage />} />
              {/* Financial Manager - org_admin only (RLS enforced at DB level) */}
              <Route path="/financials" element={<FinancialsPage />} />
              <Route path="/financials/:entryId" element={<FinancialEntryDetailPage />} />
              {/* Competitor Tracker - org_admin only (RLS enforced at DB level) */}
              <Route path="/competitors" element={<CompetitorsPage />} />
              <Route path="/competitors/:competitorId" element={<CompetitorDetailPage />} />
              {/* Lead Generator - org_admin only (RLS enforced at DB level) */}
              <Route path="/lead-generator" element={<LeadGeneratorPage />} />
            </Route>

            {/* Client Portal Routes */}
            <Route path="/portal/login" element={<PortalLoginPage />} />
            <Route
              element={
                <AuthGuard requiredRole="client_user">
                  <PortalLayout />
                </AuthGuard>
              }
            >
              <Route path="/portal" element={<PortalDashboardPage />} />
              <Route path="/portal/projects/:projectId" element={<PortalProjectPage />} />
            </Route>

            {/* Admin Portal Routes */}
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route
              element={
                <AdminGuard>
                  <AdminLayout />
                </AdminGuard>
              }
            >
              <Route path="/admin" element={<AdminDashboardPage />} />
              <Route path="/admin/tenants/:tenantId" element={<AdminTenantDetailPage />} />
              <Route path="/admin/support" element={<SupportDashboardPage />} />
              <Route path="/admin/notifications" element={<AdminNotificationsPage />} />
              <Route path="/admin/notifications/log" element={<AdminNotificationLogPage />} />
              <Route path="/admin/errors" element={<AdminErrorsPage />} />
            </Route>

              {/* Redirects */}
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Routes>
              </SessionTimeoutProvider>
            </AuthProvider>
          </ErrorBoundary>
        </BrowserRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

export default App
