/* Checks the admin page's numbers (src/lib/netby/metrics.ts) on made-up
   rows, with no database: each of the five, at the edges of a week.

   npx tsx scripts/check-metrics.ts */
import { metricsFrom, WEEKS, type MetricRows } from '../src/lib/netby/metrics'

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const now = new Date('2026-12-22T12:00:00Z')
const H = 60 * 60 * 1000
const D = 24 * H
const ago = (ms: number) => new Date(now.getTime() - ms)

/* A: two people, talked 20 days ago and again 12 days ago: came back,
   not active now.
   B: two people, talking now; first conversation 3 days ago: too new to judge.
   C: one person writing alone: never active.
   D: two people, talked 30 days ago only: did not come back. */
const rows: MetricRows = {
  groups: [
    { id: 'A', createdBy: 'ann', createdAt: ago(20 * D + 2 * H) },
    { id: 'B', createdBy: 'bea', createdAt: ago(4 * D + H) },
    { id: 'C', createdBy: 'cal', createdAt: ago(2 * D + H) },
    { id: 'D', createdBy: 'dan', createdAt: ago(31 * D) },
  ],
  joins: [
    /* abe came by ann's invite link, dee by dan's. */
    { groupId: 'A', userId: 'abe', at: ago(20 * D + H), invitedBy: 'ann' },
    { groupId: 'B', userId: 'bob', at: ago(3 * D + H) },
    { groupId: 'B', userId: 'ann', at: ago(3 * D) },
    { groupId: 'D', userId: 'dee', at: ago(30 * D + H), invitedBy: 'dan' },
    /* Joined 2 hours ago: too new for activation. */
    { groupId: 'C', userId: 'new', at: ago(2 * H) },
  ],
  posts: [
    { groupId: 'A', authorId: 'ann', at: ago(20 * D) },
    { groupId: 'A', authorId: 'abe', at: ago(20 * D - H) },
    { groupId: 'A', authorId: 'ann', at: ago(12 * D) },
    { groupId: 'A', authorId: 'abe', at: ago(12 * D - H) },
    { groupId: 'B', authorId: 'bea', at: ago(3 * D) },
    { groupId: 'B', authorId: 'bob', at: ago(3 * D - H) },
    { groupId: 'B', authorId: 'bob', at: ago(H) },
    { groupId: 'C', authorId: 'cal', at: ago(D) },
    { groupId: 'C', authorId: 'cal', at: ago(H) },
    { groupId: 'D', authorId: 'dan', at: ago(30 * D) },
    { groupId: 'D', authorId: 'dee', at: ago(30 * D - H) },
  ],
  receipts: [
    /* In the last delivery week (sent 1 to 8 days ago): read in 10 min, in
       2 days, never. */
    { at: ago(3 * D), readAt: ago(3 * D - 10 * 60 * 1000) },
    { at: ago(5 * D), readAt: ago(3 * D) },
    { at: ago(2 * D), readAt: null },
    /* Sent an hour ago: not judged yet. */
    { at: ago(H), readAt: null },
  ],
  /* abe read 2 hours ago without writing; zed only downloaded a file 20
     days ago. */
  opens: [
    { day: ago(2 * D), opens: 3 },
    { day: ago(9 * D), opens: 1 },
  ],
  reads: [
    { userId: 'abe', at: ago(2 * H) },
    { userId: 'zed', at: ago(20 * D) },
  ],
}

const m = metricsFrom(rows, now)
check(`${WEEKS} weeks in each chart, the last ending now`, [m.activeGroups, m.activeUsers, m.groupReturn, m.activation, m.invites, m.referrals, m.delivery].every((x) => x.weeks.length === WEEKS) && m.activeGroups.weeks.at(-1)!.end === now.toISOString())
/* Last 7 days: bea, bob, cal (wrote), abe (read). Last day: bob, cal, abe
   (bea wrote 3 days ago). Last 30 days: also ann (12 days ago), zed, and dan,
   dee (wrote 30 days less an hour ago; dan's 30 days exactly is out). */
check('active people: 4 this week, 3 today, 7 this month', m.activeUsers.value === 4 && m.activeUsers.day === 3 && m.activeUsers.month === 7, { v: m.activeUsers.value, d: m.activeUsers.day, mo: m.activeUsers.month })
check('active people chart: ann and abe two weeks ago', m.activeUsers.weeks.at(-2)!.value === 2, m.activeUsers.weeks.slice(-4))
check('one active group now (B); C has one author only', m.activeGroups.value === 1, m.activeGroups)
check('A was active two weeks ago', m.activeGroups.weeks.at(-2)!.value === 1 && m.activeGroups.weeks.at(-3)!.value === 1, m.activeGroups.weeks.slice(-5))
check('return: A came back, D did not, B too new: 1 of 2', m.groupReturn.count === 1 && m.groupReturn.of === 2 && m.groupReturn.value === 0.5, m.groupReturn)
check('return chart: A in the week of its first conversation', m.groupReturn.weeks.at(-3)!.count === 1 && m.groupReturn.weeks.at(-3)!.of === 1, m.groupReturn.weeks.slice(-5))
/* First joins in the last 28 days, more than a day ago: ann (wrote 2 hours
   after making A), abe and bob (wrote within the hour), bea and cal (wrote
   25 hours after making their group: no). dan, dee: more than 28 days ago.
   ann's join of B is not her first. new: too new. */
check('activation: 3 of 5', m.activation.count === 3 && m.activation.of === 5, m.activation)
check('invites: 5 joins over 4 groups', m.invites.count === 5 && m.invites.of === 4 && m.invites.value === 1.25, m.invites)
check('invites chart: 3 joins and 2 new groups in the last week', m.invites.weeks.at(-1)!.count === 3 && m.invites.newGroups.at(-1) === 2, { weeks: m.invites.weeks.slice(-2), newGroups: m.invites.newGroups.slice(-2) })
check('delivery: 1 of 3 read within a day', m.delivery.count === 1 && m.delivery.of === 3, m.delivery)
check('delivery: median of 10 min and 2 days', m.delivery.medianMinutes === (10 + 2 * 24 * 60) / 2, m.delivery.medianMinutes)

/* First joins 7 to 35 days ago: ann, abe (20 days), dan (31), dee (30). ann
   brought abe within the week, dan brought dee: 2 over 4. bea, bob, cal
   and new came less than 7 days ago. */
check('referrals: 2 brought in by 4 newcomers', m.referrals.count === 2 && m.referrals.of === 4 && m.referrals.value === 0.5, m.referrals)
check('referrals: 3 invite page opens this week, 1 the week before', m.referrals.opens.at(-1) === 3 && m.referrals.opens.at(-2) === 1, m.referrals.opens.slice(-3))
check('referrals: no link joins this week', m.referrals.linkJoins.at(-1) === 0, m.referrals.linkJoins.slice(-5))
const empty = metricsFrom({ groups: [], posts: [], joins: [], receipts: [], reads: [] }, now)
check('no data: zero active groups, no shares', empty.activeGroups.value === 0 && empty.activeUsers.value === 0 && empty.activeUsers.month === 0 && empty.groupReturn.value === null && empty.activation.value === null && empty.invites.value === null && empty.referrals.value === null && empty.delivery.value === null && empty.delivery.medianMinutes === null)

if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
