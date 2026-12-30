import * as A from './accounts.js';
import * as R from './records.js';

/** Everything a signed-in person can do: [address, who may do it, what it does, route options].
 *  Used by the server (app.js) and by the phone try-out version (local/backend.js), so both follow the same rules. */
export const ACTIONS = [
  ['appointments', ['patient'], (ctx, me, b) => R.book(ctx, me, b)],
  ['appointments/:rid/cancel', ['patient'], (ctx, me, b, p) => R.cancelAppointment(ctx, me, p.rid)],
  ['appointments/:rid/state', ['clinic'], (ctx, me, b, p) => R.setQueueState(ctx, me, p.rid, b.state)],
  ['visits', ['clinic'], (ctx, me, b) => R.saveVisit(ctx, me, b)],
  ['send', ['patient'], (ctx, me, b) => R.sendTo(ctx, me, b)],
  ['scan', ['pharmacy', 'scan'], (ctx, me, b) => R.scan(ctx, me, b.code)],
  ['dispense', ['pharmacy'], (ctx, me, b) => R.dispense(ctx, me, b)],
  ['orders/:rid/state', ['pharmacy'], (ctx, me, b, p) => R.setOrderState(ctx, me, p.rid, b.state)],
  ['tests/accept', ['scan'], (ctx, me, b) => R.acceptTest(ctx, me, b)],
  ['reports', ['scan'], (ctx, me, b) => R.uploadReport(ctx, me, b), { bodyLimit: 8 * 1024 * 1024 }],
  ['lookup', ['clinic', 'pharmacy', 'scan'], (ctx, me, b) => R.lookup(ctx, me, b.q)],
  ['requests', ['clinic', 'pharmacy', 'scan'], (ctx, me, b) => R.askAccess(ctx, me, b.pid)],
  ['requests/:id/approve', ['patient'], (ctx, me, b, p) => R.answerRequest(ctx, me, p.id, true)],
  ['requests/:id/decline', ['patient'], (ctx, me, b, p) => R.answerRequest(ctx, me, p.id, false)],
  ['caregivers', ['patient'], (ctx, me, b) => R.addCaregiver(ctx, me, b)],
  ['caregivers/:id/remove', ['patient'], (ctx, me, b, p) => R.removeCaregiver(ctx, me, p.id)],
  ['emergency-summary', ['patient'], (ctx, me, b) => R.saveEmergency(ctx, me, b)],
  ['emergency', ['clinic'], (ctx, me, b) => R.openEmergency(ctx, me, b)],
  ['alerts/:id/ack', ['patient'], (ctx, me, b, p) => R.ackAlert(ctx, me, p.id)],
  ['reminders/:rid/confirm', ['patient'], (ctx, me, b, p) => R.confirmReminder(ctx, me, p.rid)],
  ['admin/partners', ['admin'], (ctx, me, b) => A.addPartner(ctx, me, b)],
  ['admin/partners/:id', ['admin'], (ctx, me, b, p) => A.editPartner(ctx, me, p.id, b)],
  ['admin/partners/:id/invite', ['admin'], (ctx, me, b, p) => A.reinvite(ctx, me, p.id)],
  ['admin/partners/:id/status', ['admin'], (ctx, me, b, p) => A.setPartnerStatus(ctx, me, p.id, b.status)],
  ['admin/settings', ['admin'], (ctx, me, b) => A.saveSetting(ctx, me, b)],
];
