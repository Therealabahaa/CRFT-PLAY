'use strict';

/* The customer's booking pages on crft.live/m/<name> (phone.js hands them over): ask for a room, see the prices, follow the answer. */
const { LOOK, PAD, THEME } = require('./guest-look.js');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const js = v => JSON.stringify(v).replace(/</g, '\\u003c');
const WORDS = {
  en: { book: 'Request a room', room: 'Room', name: 'Your name', phone: 'Mobile number', date: 'Date', time: 'Start time', hours: 'Duration (hours)', notes: 'Notes', submit: 'Send request', perHour: 'per hour', rooms: 'Rooms', packages: 'Packages', min: 'min', soldOut: 'Sold out', gone: 'This request was not found.',
    pending: 'Waiting for the shop to confirm', accepted: 'Reservation confirmed', rejected: 'Request declined', expired: 'Request expired', cancelled: 'Reservation cancelled', no_show: 'Marked as a no-show', arrived: 'Checked in',
    retry: 'Could not send your request. Try again.', invalid_phone: 'Enter a valid mobile number.', invalid_time: 'Choose a future time within 60 days.', reservation_conflict: 'This room is already booked for that time.', too_many_requests: 'Too many requests. Try again later.', console_not_found: 'This room is unavailable.', name_required: 'Enter your name.' },
  ar: { book: 'احجز أوضتك', room: 'الأوضة', name: 'اسمك', phone: 'رقم الموبايل', date: 'التاريخ', time: 'وقت البداية', hours: 'المدة بالساعات', notes: 'ملاحظات', submit: 'إرسال الطلب', perHour: 'في الساعة', rooms: 'الأوض', packages: 'الباقات', min: 'دقيقة', soldOut: 'نفد', gone: 'الطلب ده مش موجود.',
    pending: 'في انتظار تأكيد المحل', accepted: 'تم تأكيد الحجز', rejected: 'تم رفض الطلب', expired: 'انتهت صلاحية الطلب', cancelled: 'تم إلغاء الحجز', no_show: 'لم يحضر الضيف', arrived: 'تم تسجيل الحضور',
    retry: 'تعذر إرسال الطلب. حاول مرة أخرى.', invalid_phone: 'اكتب رقم موبايل صحيح.', invalid_time: 'اختار وقت في المستقبل خلال ٦٠ يوم.', reservation_conflict: 'الأوضة محجوزة في الوقت ده.', too_many_requests: 'طلبات كثيرة. حاول لاحقًا.', console_not_found: 'الأوضة مش متاحة.', name_required: 'اكتب اسمك.' },
};
const STYLE = `${LOOK}
*{box-sizing:border-box}body{max-width:38rem;margin:auto;padding:1.25rem;font:1rem/1.6 system-ui,"Segoe UI",Tahoma,sans-serif;color:var(--ink);min-height:100vh}h1{font-size:2rem;line-height:1.15;font-weight:900;text-align:center;overflow-wrap:anywhere;text-shadow:var(--glow);margin:.6rem 0 .7rem}.pad{margin:0 0 1.1rem}h2{font-size:1.2rem;font-weight:900;margin:0 0 .5rem}
form,section{padding:1.1rem;background:var(--card);border:1px solid var(--line);border-radius:20px;box-shadow:var(--shadow);margin:0 0 1rem}label{display:block;margin:.6rem 0;font-weight:600}input,button,select{font:inherit;width:100%;padding:.55rem .7rem;border:1.5px solid var(--line);border-radius:12px;background:var(--soft);color:inherit}input:focus,select:focus{outline:2px solid var(--brand);outline-offset:1px}
button{margin-top:.8rem;padding:.8rem;border:0;border-radius:999px;background:var(--fill);color:#fff;font-weight:800;box-shadow:var(--glow)}[role=status]{color:var(--bad);margin:.6rem 0 0}button:disabled{opacity:.5}ul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;gap:1rem;padding:.35rem 0;border-top:1px solid var(--line)}li b{color:var(--c);white-space:nowrap}li:first-child{border:0}small{color:var(--mute)}`;

module.exports = function guestPages({ enabled, rooms, HOURS, request, track, getSettings, publicMenu }) {
  const lang = () => (getSettings().language === 'ar' ? 'ar' : 'en');
  const page = (l, title, body, script = '') => nonce => `<!doctype html><html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="${THEME}">
    <title>${esc(title)}</title><style>${STYLE}</style></head><body><main><h1>${esc(title)}</h1>${PAD}${body}</main><script nonce="${nonce}">${script}</script></body></html>`;
  // the prices customers see: rooms per hour, packages. Also the first sections of the online menu.
  function sections(db) {
    const w = WORDS[lang()], list = rooms();
    const packs = db.prepare('SELECT name, minutes, price FROM play_packages WHERE active = 1 ORDER BY minutes, id').all();
    return [{ title: w.rooms, items: list.map(r => ({ name: r.name, description: w.perHour, price: r.rate })) },
      { title: w.packages, items: packs.map(p => ({ name: p.name, description: p.minutes + ' ' + w.min, price: p.price })) }].filter(s => s.items.length);
  }
  function bookingPage(base, db) {
    const l = lang(), w = WORDS[l], m = publicMenu(), field = (label, input) => `<label>${label}${input}</label>`;
    const line = i => `<li><span>${esc(i.name)}${i.description ? ` <small>${esc(i.description)}</small>` : ''}</span><b>${esc(i.price)} ${esc(m.currency)}${i.sold_out ? ' · ' + w.soldOut : ''}</b></li>`;
    const menu = [...sections(db), ...m.categories.map(c => ({ title: c.name, items: m.items.filter(i => i.category_id === c.id) }))].map(s => `<section><h2>${esc(s.title)}</h2><ul>${s.items.map(line).join('')}</ul></section>`).join('');
    const form = `<form><h2>${w.book}</h2>${field(w.room, `<select name="room">${rooms().map(r => `<option value="${r.id}">${esc(r.name)} · ${esc(r.rate)} ${esc(m.currency)} ${w.perHour}</option>`).join('')}</select>`)}
      ${field(w.date, '<input type="date" name="date" required>')}${field(w.time, '<input type="time" name="time" required>')}${field(w.hours, `<select name="hours">${HOURS.map(n => `<option${n === 1 ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}
      ${field(w.name, '<input name="name" minlength="2" maxlength="40" autocomplete="name" required>')}${field(w.phone, '<input name="phone" type="tel" autocomplete="tel" required>')}${field(w.notes, '<input name="notes" maxlength="200">')}
      <button>${w.submit}</button><p role="status"></p></form>`;
    return page(l, m.cafe, form + menu, `const base=${js(base)},w=${js(w)},form=document.querySelector('form'),button=form.querySelector('button'),msg=form.querySelector('[role=status]');
      form.onsubmit=async e=>{e.preventDefault();button.disabled=true;msg.textContent='';try{
        let device=localStorage.getItem('crft.booking.device');
        if(!device){device=Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');localStorage.setItem('crft.booking.device',device)}
        const r=await fetch(base+'/order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...Object.fromEntries(new FormData(form)),kind:'book',device})});
        const out=await r.json();if(!r.ok){msg.textContent=w[out.error]||w.retry;return}location.assign(base+'/t/'+out.token)
      }catch{msg.textContent=w.retry}finally{button.disabled=false}};`);
  }
  function trackingPage(b) {
    const l = lang(), w = WORDS[l], date = n => new Date(n).toLocaleString(l === 'ar' ? 'ar-EG' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    return page(l, w[b.step] || w.pending, `<section><h2>${esc(b.room)}</h2><p>${esc(date(b.start_at))} – ${esc(date(b.end_at))}</p>${b.reason ? `<p>${esc(b.reason)}</p>` : ''}</section>`,
      ['pending', 'accepted'].includes(b.step) ? 'setTimeout(()=>location.reload(),10000)' : '');
  }
  return { enabled, request, track, bookingPage, trackingPage, sections, bookLabel: () => WORDS[lang()].book };
};
