import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { timingSafeEqual } from 'node:crypto';
import { isSandbox } from '../../integrations/liteapi.js';
import { HotelBooking, Payment, User } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { finalizeBooking, publicOrigin } from '../../services/hotelBooking.service.js';
import { settlePayment } from '../../services/payment.service.js';

/**
 * Public payment pages opened in the app's in-app browser. Access is by the unguessable per-booking token,
 * so the customer's card goes straight into LiteAPI's hosted form and never touches this server.
 */
export const paymentPageRoutes = Router();

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const sameToken = (a = '', b = '') => a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function load(req: Request) {
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) return null;
  const b = await HotelBooking.findById(id).select('+payToken +paymentSecret +returnUrl');
  return b && sameToken(String(req.query.t ?? ''), b.payToken ?? '') ? b : null;
}

const page = (title: string, body: string, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${head}<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#F2F3F5;color:#1A1C1E}
main{max-width:520px;margin:0 auto;padding:20px 16px 40px}.card{background:#fff;border-radius:10px;padding:16px;margin-bottom:12px}
h1{font-size:20px;margin:4px 0 12px}.muted{color:#80868F;font-size:14px}.row{display:flex;justify-content:space-between;gap:12px;font-size:15px;margin:6px 0}
.total{font-weight:700;font-size:18px;color:#E5531A}.btn{display:block;text-align:center;background:#0B5FC5;color:#fff;border-radius:8px;padding:14px;font-weight:600;text-decoration:none;margin-top:12px}
.sandbox{background:#FFF4E0;color:#B86E00;border-radius:8px;padding:10px 12px;font-size:13px;margin-bottom:12px}.ok{color:#13894F}.err{color:#D93025}
</style></head><body><main>${body}</main></body></html>`;

paymentPageRoutes.get('/:id', async (req, res) => {
  const b = await load(req);
  if (!b) {
    res.status(404).send(page('Payment link not valid', '<div class="card"><h1>Payment link not valid</h1><p class="muted">Open the booking again from the app.</p></div>'));
    return;
  }
  if (b.status !== 'Awaiting payment' || !b.paymentSecret) {
    res.redirect(`/pay/${b._id}/return?t=${encodeURIComponent(String(req.query.t))}`);
    return;
  }
  const returnUrl = `${publicOrigin(req)}/pay/${b._id}/return?t=${encodeURIComponent(String(req.query.t))}`;
  res.setHeader('Cache-Control', 'no-store');
  res.send(page(`Pay · ${b.hotelName}`, `
    <div class="card">
      <div class="muted">Secure payment</div>
      <h1>${esc(b.hotelName)}</h1>
      <div class="row"><span>${esc(b.roomName ?? 'Room')}</span><span>${esc(b.boardName ?? '')}</span></div>
      <div class="row"><span>Check-in</span><strong>${esc(b.checkin)}</strong></div>
      <div class="row"><span>Check-out</span><strong>${esc(b.checkout)}</strong></div>
      <div class="row"><span>Guest</span><span>${esc(b.holder?.firstName)} ${esc(b.holder?.lastName)}</span></div>
      <div class="row"><span>${b.refundable ? `<span class="ok">Free cancellation${b.freeCancelUntil ? ` until ${esc(b.freeCancelUntil.slice(0, 16).replace('T', ' '))}` : ''}</span>` : '<span class="err">Non-refundable</span>'}</span></div>
      <div class="row total"><span>Total</span><span>${esc(b.currency)} ${esc(Number(b.price).toFixed(2))}</span></div>
    </div>
    <div class="card"><div id="targetElement"></div></div>
    <p class="muted">Payment is processed by our booking partner. Your card details are never stored by us.</p>`,
  `<script src="https://payment-wrapper.liteapi.travel/dist/liteAPIPayment.js?v=a1"></script>
   <script>window.addEventListener('load',function(){
     var p=new LiteAPIPayment({publicKey:${js(isSandbox() ? 'sandbox' : 'live')},appearance:{theme:'flat'},options:{business:{name:'Azure Bay'}},
       targetElement:'#targetElement',secretKey:${js(b.paymentSecret)},returnUrl:${js(returnUrl)}});
     p.handlePayment();});</script>`));
});

/** LiteAPI sends the customer here after paying. Confirm the reservation, then hand back to the app. */
paymentPageRoutes.get('/:id/return', async (req, res) => {
  const b = await load(req);
  if (!b) {
    res.status(404).send(page('Link not valid', '<div class="card"><h1>Link not valid</h1></div>'));
    return;
  }
  const done = b.status === 'Awaiting payment' ? await finalizeBooking(req, String(b._id)) : b;
  const back = b.returnUrl ? `${b.returnUrl}${b.returnUrl.includes('?') ? '&' : '?'}id=${b._id}&status=${encodeURIComponent(done.status)}` : '';
  res.setHeader('Cache-Control', 'no-store');
  const ok = done.status === 'Confirmed';
  res.send(page(ok ? 'Booking confirmed' : 'Booking not completed', `
    <div class="card">
      <h1 class="${ok ? 'ok' : 'err'}">${ok ? 'Booking confirmed' : done.status === 'Awaiting payment' ? 'Payment not completed' : `Booking ${esc(done.status.toLowerCase())}`}</h1>
      <p>${esc(done.hotelName)} · ${esc(done.checkin)} → ${esc(done.checkout)}</p>
      ${ok ? `<p class="muted">Reference ${esc(done.supplierBookingId)}. A confirmation is in your trips.</p>` : `<p class="muted">${esc(done.error || 'You can try again from the app.')}</p>`}
      ${back ? `<a class="btn" href="${esc(back)}">Return to the app</a>` : ''}
    </div>`,
  back ? `<script>setTimeout(function(){location.href=${js(back)}},${ok ? 1200 : 2500});</script>` : ''));
});

// ---------------- Room bill (Stripe Checkout) ----------------
/** Stripe sends the guest here after paying (or cancelling). Record the result, then hand back to the app. */
paymentPageRoutes.get('/charges/:id/return', async (req, res) => {
  const id = String(req.params.id);
  const p = Types.ObjectId.isValid(id) ? await Payment.findById(id).select('+returnToken +appReturnUrl') : null;
  if (!p || !sameToken(String(req.query.t ?? ''), p.returnToken ?? '')) {
    res.status(404).send(page('Link not valid', '<div class="card"><h1>Link not valid</h1></div>'));
    return;
  }
  const before = p.status;
  const settled = req.query.cancelled ? p : (await settlePayment(p._id)) ?? p;
  if (before === 'Pending' && settled.status === 'Paid') {
    const [user, stay] = await Promise.all([User.findById(p.guest).lean(), HotelBooking.findById(p.hotelBooking).select('hotelName').lean()]);
    if (user) track(req, user, 'bill_paid', `Paid ${settled.currency} ${settled.amount} at ${stay?.hotelName ?? 'hotel'} (${settled.reference})`, { paymentId: String(p._id) });
  }
  const ok = settled.status === 'Paid';
  const back = p.appReturnUrl ? `${p.appReturnUrl}${p.appReturnUrl.includes('?') ? '&' : '?'}payment=${p._id}&status=${encodeURIComponent(settled.status)}` : '';
  res.setHeader('Cache-Control', 'no-store');
  res.send(page(ok ? 'Payment received' : 'Payment not completed', `
    <div class="card">
      <h1 class="${ok ? 'ok' : 'err'}">${ok ? 'Payment received' : req.query.cancelled ? 'Payment cancelled' : 'Payment not completed'}</h1>
      <div class="row total"><span>${esc(settled.currency)} ${esc(Number(settled.amount).toFixed(2))}</span><span class="muted">${esc(settled.reference)}</span></div>
      <p class="muted">${ok ? 'Your room bill is updated in the app.' : 'No money was taken. You can try again from the app.'}</p>
      ${back ? `<a class="btn" href="${esc(back)}">Return to the app</a>` : ''}
    </div>`,
  back ? `<script>setTimeout(function(){location.href=${js(back)}},${ok ? 1200 : 2000});</script>` : ''));
});
