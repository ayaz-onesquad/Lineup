// Run: node --test supabase/functions/streak-email-inbound/inbound_test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addressList,
  bareAddress,
  buildAnswer,
  extractReply,
  extractToken,
  headerMap,
  htmlToText,
  isAutomaticReply,
  svixSignature,
  textToEntryHtml,
  MAX_ENTRY_HTML,
  verifyWebhook,
  type InboundResult,
} from './inbound.ts'

// Svix's published test vector (svix-libs test suites).
const SVIX_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const SVIX_ID = 'msg_p5jXN8AQM9LWM0D4loKWxJek'
const SVIX_TS = '1614265330'
const SVIX_BODY = '{"test": 2432232314}'
const SVIX_SIG = 'g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='

test('signature matches the Svix reference vector', async () => {
  assert.equal(await svixSignature(SVIX_SECRET, SVIX_ID, SVIX_TS, SVIX_BODY), SVIX_SIG)
})

test('verifyWebhook accepts a good signature and refuses everything else', async () => {
  const now = new Date(Number(SVIX_TS) * 1000 + 60_000)
  const base = { secret: SVIX_SECRET, id: SVIX_ID, timestamp: SVIX_TS, body: SVIX_BODY, now }
  assert.deepEqual(await verifyWebhook({ ...base, signature: `v1,${SVIX_SIG}` }), { ok: true })
  // several signatures (secret rotation): any match is enough
  assert.equal((await verifyWebhook({ ...base, signature: `v1,AAAA v1,${SVIX_SIG}` })).ok, true)
  assert.equal((await verifyWebhook({ ...base, signature: 'v1,AAAA' })).ok, false)
  assert.equal((await verifyWebhook({ ...base, body: SVIX_BODY + ' ', signature: `v1,${SVIX_SIG}` })).ok, false, 'body tampered')
  assert.equal((await verifyWebhook({ ...base, signature: `v2,${SVIX_SIG}` })).ok, false, 'unknown version')
  assert.equal((await verifyWebhook({ ...base, signature: null })).ok, false, 'missing header')
  const late = new Date(Number(SVIX_TS) * 1000 + 6 * 60_000)
  assert.deepEqual(await verifyWebhook({ ...base, now: late, signature: `v1,${SVIX_SIG}` }), {
    ok: false,
    reason: 'timestamp outside tolerance',
  })
})

test('addresses', () => {
  assert.equal(bareAddress('Ayaz M <Ayaz@LineUpCo.io>'), 'ayaz@lineupco.io')
  assert.equal(bareAddress(' a@b.co '), 'a@b.co')
  assert.equal(bareAddress('not an address'), '')
  assert.equal(bareAddress({ email: 'X@Y.io' }), 'x@y.io')
  assert.deepEqual(addressList(['A <a@x.io>', 'b@x.io']), ['a@x.io', 'b@x.io'])
  assert.deepEqual(addressList('a@x.io, B <b@x.io>'), ['a@x.io', 'b@x.io'])
  assert.deepEqual(addressList(undefined), [])
})

test('extractToken reads reply+<token>@domain for the configured address only', () => {
  const token = 'a'.repeat(40)
  assert.equal(extractToken([`reply+${token}@in.lineupco.io`], 'reply@in.lineupco.io'), token)
  assert.equal(extractToken(['other@x.io', `Reply+${token.toUpperCase()}@IN.lineupco.io`], 'reply@in.lineupco.io'), token)
  assert.equal(extractToken([`reply+${token}@evil.io`], 'reply@in.lineupco.io'), null, 'other domain')
  assert.equal(extractToken([`reply+${token}@inxlineupco.io`], 'reply@in.lineupco.io'), null, 'dots are literal')
  assert.equal(extractToken(['reply+k3m9xq2ab7cdefgh@in.lineupco.io'], 'reply@in.lineupco.io'), 'k3m9xq2ab7cdefgh', 'short token')
  assert.equal(extractToken(['reply+short@in.lineupco.io'], 'reply@in.lineupco.io'), null, 'malformed token')
  assert.equal(extractToken([`reply+${token}@in.lineupco.io`], undefined), null, 'not configured')
})

test('extractReply keeps only the new text', () => {
  const gmail = 'Shipped the export.\nFixed two bugs.\n\nOn Mon, Jan 4, 2027 at 8:00 PM LineUp <ayaz@lineupco.io> wrote:\n> Day 13 of Daily work'
  assert.equal(extractReply(gmail), 'Shipped the export.\nFixed two bugs.')
  const wrapped = 'Done for today.\n\nOn Mon, Jan 4, 2027 at 8:00 PM LineUp <ayaz@lineupco.io>\nwrote:\n\n> quoted'
  assert.equal(extractReply(wrapped), 'Done for today.')
  const outlook = 'Wrote the spec.\r\n\r\n________________________________\r\nFrom: LineUp <ayaz@lineupco.io>\r\nSent: Monday'
  assert.equal(extractReply(outlook), 'Wrote the spec.')
  const outlookHeaders = 'Reviewed PRs.\n\nFrom: LineUp <ayaz@lineupco.io>\nSent: Monday, January 4, 2027 8:00 PM\nTo: me'
  assert.equal(extractReply(outlookHeaders), 'Reviewed PRs.')
  assert.equal(extractReply('Planned Q1.\n\nSent from my iPhone'), 'Planned Q1.')
  assert.equal(extractReply('Planned Q1.\n-- \nAyaz | LineUp'), 'Planned Q1.')
  assert.equal(extractReply('Notes:\nFrom: the design doc, I took two ideas.'), 'Notes:\nFrom: the design doc, I took two ideas.', 'a "From:" line in prose stays')
  assert.equal(extractReply('Le lun. 4 janv. 2027 à 20:00, LineUp a écrit :\n> x'), '')
})

test('htmlToText drops quoted blocks', () => {
  const html = '<div>Shipped it&nbsp;&amp; tested.</div><div><br></div><div class="gmail_quote">On Mon wrote:<blockquote>old</blockquote></div>'
  assert.equal(extractReply(htmlToText(html)), 'Shipped it & tested.')
})

test('textToEntryHtml escapes everything and keeps paragraphs', () => {
  assert.equal(textToEntryHtml('One\ntwo\n\nThree'), '<p>One<br>two</p><p>Three</p>')
  assert.equal(
    textToEntryHtml('<script>alert(1)</script> & <b>bold</b>'),
    '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;</p>'
  )
  assert.equal(textToEntryHtml('   \n\n  '), '')
})

test('textToEntryHtml always fits the stored-size limit', () => {
  for (const ch of ['"', '&', 'a', '\n']) {
    const html = textToEntryHtml(`x${ch.repeat(60000)}y`)
    assert.ok(html.length <= MAX_ENTRY_HTML, `${JSON.stringify(ch)}: ${html.length}`)
    assert.ok(html.startsWith('<p>x'))
  }
  assert.equal(textToEntryHtml('Short & sweet'), '<p>Short &amp; sweet</p>')
})

test('automatic replies are recognised', () => {
  const none = new Map<string, string>()
  assert.equal(isAutomaticReply(headerMap({ 'Auto-Submitted': 'auto-replied' }), 'Re: Day 3', 'a@x.io'), true)
  assert.equal(isAutomaticReply(headerMap([{ name: 'Auto-Submitted', value: 'no' }]), 'Re: Day 3', 'a@x.io'), false)
  assert.equal(isAutomaticReply(headerMap({ Precedence: 'auto_reply' }), 'x', 'a@x.io'), true)
  assert.equal(isAutomaticReply(headerMap([{ name: 'X-Autoreply', value: 'yes' }]), 'x', 'a@x.io'), true)
  assert.equal(isAutomaticReply(none, 'Out of Office: back Monday', 'a@x.io'), true)
  assert.equal(isAutomaticReply(none, 'Automatic reply: Day 3', 'a@x.io'), true)
  assert.equal(isAutomaticReply(none, 'Re: Day 3 of Daily work', 'mailer-daemon@x.io'), true)
  assert.equal(isAutomaticReply(none, 'Re: Day 3 of Daily work', 'a@x.io'), false)
})

test('answers', () => {
  const base: InboundResult = {
    id: '1', status: 'accepted', code: 'logged', reason: null, duplicate: false, reply: true,
    reply_to: 'm@x.io', streak_id: 's1', streak_title: 'Daily work', day_id: 'd1',
    period_label: 'Mon Dec 8', current_count: 13, first_name: 'Ayaz',
  }
  const ok = buildAnswer(base, { appUrl: 'https://app.test/', originalSubject: 'Day 13 of Daily work - log today' })
  assert.equal(ok.subject, 'Re: Day 13 of Daily work - log today')
  assert.match(ok.text, /Logged for Mon Dec 8\. Your streak: 13 days\./)
  assert.match(ok.text, /https:\/\/app\.test\/streaks\/s1/)
  assert.equal(buildAnswer(base, { appUrl: 'x', originalSubject: 'RE: hi' }).subject, 'RE: hi')

  const closed = buildAnswer(
    { ...base, status: 'rejected', code: 'window_closed', reason: 'The day this reminder was for has closed, so the reply could not be logged.' },
    { appUrl: 'https://app.test', originalSubject: 'x' }
  )
  assert.match(closed.text, /has closed/)
  assert.match(closed.text, /Mon Dec 8 has closed for entries/)
  assert.match(closed.text, /\/streaks\/s1\?log=1/)
  const stranger = buildAnswer(
    { ...base, status: 'rejected', code: 'sender_mismatch', reason: 'Replies are only accepted from the address the reminder was sent to.', first_name: null },
    { appUrl: 'https://app.test', originalSubject: 'x' }
  )
  assert.match(stranger.text, /^Hi,/)
  assert.doesNotMatch(stranger.text, /m@x\.io/, 'never reveals the member address')
  assert.match(stranger.html, /<!DOCTYPE html>/)
})
