import { format } from 'date-fns'
import { Mail } from 'lucide-react'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { useNotificationLogContent } from '@/hooks/useNotifications'
import type { NotificationSendLogWithTenant } from '@/types/notifications'

/**
 * The full email behind one row of SysAdmin > Notifications: headers, status
 * and the body as it was sent.
 *
 * The HTML is shown in a sandboxed iframe with no permissions, so nothing in
 * an email can run script, reach this page or navigate it.
 */
export function EmailLogDetailSheet({
  log,
  onOpenChange,
}: {
  log: NotificationSendLogWithTenant | null
  onOpenChange: (open: boolean) => void
}) {
  const { data: content, isLoading } = useNotificationLogContent(log?.id ?? null)
  const when = log ? log.sent_at || log.created_at : null

  return (
    <Sheet open={!!log} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-2xl">
        <SheetHeader className="pr-8 text-left">
          <SheetTitle className="flex items-start gap-2 break-words">
            <Mail className="mt-1 h-4 w-4 shrink-0" />
            {log?.subject}
          </SheetTitle>
          <SheetDescription>The email as it was sent.</SheetDescription>
        </SheetHeader>

        {log && (
          <>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[7rem_1fr]">
              <dt className="text-muted-foreground">To</dt>
              <dd className="break-all">{log.recipient_email}</dd>
              <dt className="text-muted-foreground">From</dt>
              <dd className="break-all">
                {content?.from_address || <span className="italic text-muted-foreground">Not recorded</span>}
              </dd>
              <dt className="text-muted-foreground">Sent</dt>
              <dd>{when ? format(new Date(when), 'MMM d, yyyy h:mm:ss a') : '-'}</dd>
              <dt className="text-muted-foreground">Trigger</dt>
              <dd>
                <Badge variant="secondary" className="font-mono text-xs">
                  {log.trigger_key}
                </Badge>
              </dd>
              <dt className="text-muted-foreground">Tenant</dt>
              <dd>{log.tenants?.name || <span className="italic text-muted-foreground">System</span>}</dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                {log.status === 'sent' ? (
                  <Badge variant="outline" className="border-green-200 bg-green-50 text-green-700">
                    Sent
                  </Badge>
                ) : log.status === 'failed' ? (
                  <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700">
                    Failed
                  </Badge>
                ) : (
                  <Badge variant="outline">Queued</Badge>
                )}
              </dd>
            </dl>

            {log.error_message && (
              <Alert variant="destructive">
                <AlertDescription className="whitespace-pre-wrap break-words text-xs">
                  {log.error_message}
                </AlertDescription>
              </Alert>
            )}

            {isLoading ? (
              <Skeleton className="h-96 w-full" />
            ) : !content?.body_html && !content?.body_text ? (
              <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                The content of this email was not stored. Emails are kept in full from December 2026 on; earlier
                rows have the subject only.
              </p>
            ) : (
              <Tabs defaultValue={content.body_html ? 'html' : 'text'} className="flex min-h-0 flex-1 flex-col">
                <TabsList className="self-start">
                  {content.body_html && <TabsTrigger value="html">Email</TabsTrigger>}
                  {content.body_text && <TabsTrigger value="text">Plain text</TabsTrigger>}
                </TabsList>
                {content.body_html && (
                  <TabsContent value="html" className="flex-1">
                    <iframe
                      title={`Email: ${log.subject}`}
                      srcDoc={content.body_html}
                      sandbox=""
                      referrerPolicy="no-referrer"
                      className="h-[70vh] w-full rounded-md border bg-white"
                    />
                  </TabsContent>
                )}
                {content.body_text && (
                  <TabsContent value="text">
                    <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-4 text-xs">
                      {content.body_text}
                    </pre>
                  </TabsContent>
                )}
              </Tabs>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
