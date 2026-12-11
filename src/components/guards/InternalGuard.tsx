import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { useUserRole } from '@/hooks/useUserRole'

/**
 * Renders children only for internal team members (org_admin, org_user,
 * sys_admin). A client_user is sent to the portal. Used for internal-only
 * features such as Streaks; RLS remains the security layer.
 */
export function InternalGuard({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const { role, isLoading } = useUserRole()
  const isInternal = role === 'org_admin' || role === 'org_user' || role === 'sys_admin'

  useEffect(() => {
    if (isLoading) return
    if (!isInternal) {
      navigate(role === 'client_user' ? '/portal' : '/dashboard', { replace: true })
    }
  }, [isLoading, isInternal, role, navigate])

  if (isLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  if (!isInternal) return null
  return <>{children}</>
}
