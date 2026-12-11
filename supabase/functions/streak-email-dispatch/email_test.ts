// Run: node --test supabase/functions/streak-email-dispatch/email_test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEmail,
  buildSubject,
  durationText,
  generateReplyToken,
  replyAddress,
  replyToHeader,
  sha256Hex,
  wantsReplyToken,
  type StreakEmailItem,
} from './email.ts'

const base: StreakEmailItem = {
  id: 'o1',
  kind: 'reminder',
  tenant_id: 't1',
  to_email: 'ayaz@example.com',
  first_name: 'Ayaz',
  streak_id: 's1',
  streak_title: 'Daily DriveCommand work',
  is_member: true,
  current_count: 12,
  best_count: 20,
  team_current_count: 4,
  grace_minutes: 360,
  day_id: 'd1',
  period_date: '2026-12-08',
  period_label: 'Tue Dec 8',
  due_at: '2026-12-09T06:00:00Z',
  closes_at: '2026-12-09T12:00:00Z',
  minutes_left: 600,
  team_logged: 2,
  team_total: 4,
  nudge_from_name: null,
  milestone_value: null,
}
const opts = { appUrl: 'https://app.example.com/', replyEnabled: true }

test('subjects lead with the count', () => {
  assert.equal(buildSubject(base), 'Day 13 of Daily DriveCommand work - log today')
  assert.equal(buildSubject({ ...base, current_count: 0 }), 'Day 1 of Daily DriveCommand work - log today')
  assert.equal(buildSubject({ ...base, kind: 'last_call', minutes_left: 360 }), '6 hours left to save your 12-day streak')
  assert.equal(
    buildSubject({ ...base, kind: 'last_call', minutes_left: 90, current_count: 0 }),
    '1 hour 30 minutes left to log Daily DriveCommand work for Tue Dec 8'
  )
  assert.equal(buildSubject({ ...base, kind: 'nudge', nudge_from_name: 'Sam Lee' }), 'Sam Lee nudged you: log Daily DriveCommand work today')
  assert.equal(buildSubject({ ...base, kind: 'milestone', milestone_value: 7 }), 'You reached a 7-day streak on Daily DriveCommand work')
  assert.equal(buildSubject({ ...base, kind: 'team_milestone', milestone_value: 30 }), 'Your team reached 30 days on Daily DriveCommand work')
  assert.ok(buildSubject({ ...base, kind: 'test' }).startsWith('[Test] '))
})

test('subject strips header-breaking newlines', () => {
  assert.ok(!/[\r\n]/.test(buildSubject({ ...base, streak_title: 'Evil\r\nBcc: x@y.z' })))
})

test('duration text', () => {
  assert.equal(durationText(360), '6 hours')
  assert.equal(durationText(60), '1 hour')
  assert.equal(durationText(45), '45 minutes')
  assert.equal(durationText(61), '1 hour 1 minute')
})

test('reminder content: count, team status, deep link, reply line', () => {
  const e = buildEmail(base, opts)
  assert.match(e.text, /Your streak: 12 days\. Log today to make it 13\./)
  assert.match(e.text, /Team: 2 of 4 logged for Tue Dec 8\./)
  assert.match(e.text, /Logging for Tue Dec 8 - closes in 10h 0m\./)
  assert.match(e.text, /https:\/\/app\.example\.com\/streaks\/s1\?log=1&day=d1/)
  assert.match(e.html, /href="https:\/\/app\.example\.com\/streaks\/s1\?log=1&amp;day=d1"/)
  assert.match(e.text, /Reply to this email with what you did to log it\./)
  assert.doesNotMatch(buildEmail(base, { ...opts, replyEnabled: false }).text, /Reply to this email/)
})

test('solo streak shows no team line', () => {
  assert.doesNotMatch(buildEmail({ ...base, team_total: 1, team_logged: 0 }, opts).text, /Team:/)
})

test('test email never promises reply logging', () => {
  const e = buildEmail({ ...base, kind: 'test' }, opts)
  assert.doesNotMatch(e.text, /Reply to this email with what/)
  assert.match(e.text, /This is a test/)
})

test('values are HTML-escaped', () => {
  const e = buildEmail({ ...base, streak_title: '<script>x</script>', first_name: 'A&B' }, opts)
  assert.doesNotMatch(e.html, /<script>/)
  assert.match(e.html, /&lt;script&gt;/)
  assert.match(e.html, /Hi A&amp;B,/)
})

test('milestone and nudge emails link to the streak', () => {
  const m = buildEmail({ ...base, kind: 'milestone', milestone_value: 7, day_id: null }, opts)
  assert.match(m.text, /See the streak: https:\/\/app\.example\.com\/streaks\/s1$/m)
  const n = buildEmail({ ...base, kind: 'nudge', nudge_from_name: 'Sam' }, opts)
  assert.match(n.text, /Sam nudged you to log Daily DriveCommand work today\./)
  assert.doesNotMatch(n.text, /Reply to this email/)
})

test('reply tokens: short, unambiguous, hashed, plus-addressed', async () => {
  const a = generateReplyToken()
  const b = generateReplyToken()
  assert.match(a, /^[a-km-np-z2-9]{16}$/)
  assert.equal(replyToHeader(`reply+${a}@in.example.com`), `LineUp Streaks <reply+${a}@in.example.com>`)
  assert.notEqual(a, b)
  assert.match(await sha256Hex(a), /^[0-9a-f]{64}$/)
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(replyAddress(' Reply@In.Example.com ', a), `reply+${a}@in.example.com`)
  assert.equal(replyAddress('', a), null)
  assert.equal(replyAddress(undefined, a), null)
  assert.equal(replyAddress('not an address', a), null)
  assert.ok(wantsReplyToken('reminder') && wantsReplyToken('last_call'))
  assert.ok(!wantsReplyToken('test') && !wantsReplyToken('nudge'))
})
