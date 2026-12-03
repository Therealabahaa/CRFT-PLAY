const express = require('express');
const crypto = require('crypto');
const booking = require('../bookings');
const { settings } = require('../db');
const { menu } = require('../online');
const { HttpError, h } = require('../util');

const router = express.Router();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const words = {
  en: {book:'Request a room', room:'Room', name:'Your name', phone:'Mobile number', date:'Date', time:'Start time', hours:'Duration (hours)', notes:'Notes', submit:'Send request', pending:'Waiting for staff confirmation', accepted:'Reservation confirmed', rejected:'Request declined', expired:'Request expired', cancelled:'Reservation cancelled', no_show:'Marked as a no-show', arrived:'Checked in', retry:'Could not send your request. Try again.', invalid_phone:'Enter a valid Egyptian mobile number.', invalid_time:'Choose a future time within 60 days.', reservation_conflict:'This room is already booked for that time.', too_many_requests:'Too many requests. Try again later.', console_not_found:'This room is unavailable.', name_required:'Enter your name.'},
  ar: {book:'طلب حجز غرفة',room:'الغرفة',name:'اسمك',phone:'رقم الموبايل',date:'التاريخ',time:'وقت البداية',hours:'المدة بالساعات',notes:'ملاحظات',submit:'إرسال الطلب',pending:'في انتظار تأكيد الموظف',accepted:'تم تأكيد الحجز',rejected:'تم رفض الطلب',expired:'انتهت صلاحية الطلب',cancelled:'تم إلغاء الحجز',no_show:'لم يحضر الضيف',arrived:'تم تسجيل الحضور',retry:'تعذر إرسال الطلب. حاول مرة أخرى.',invalid_phone:'اكتب رقم موبايل مصري صحيح.',invalid_time:'اختار وقت في المستقبل خلال ٦٠ يوم.',reservation_conflict:'الغرفة محجوزة في الوقت ده.',too_many_requests:'طلبات كثيرة. حاول لاحقاً.',console_not_found:'الغرفة غير متاحة.',name_required:'اكتب اسمك.'}
};
function page(res, lang, title, body, script = '') {
  const nonce = crypto.randomBytes(16).toString('hex');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type('html').send(`<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl':'ltr'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
    <style>*{box-sizing:border-box}body{max-width:38rem;margin:auto;padding:1.5rem;font:1rem/1.6 system-ui;color:#19242a;background:#faf9f6}form,section{padding:1rem;background:white;border:1px solid #ddd;border-radius:12px;margin:1rem 0}label{display:block;margin:.6rem 0}input,button,select{font:inherit;width:100%;padding:.5rem;border:1px solid #aaa;border-radius:6px}button{margin-top:1rem;background:#193b37;color:white}li{margin:.3rem 0}</style>
    <main><h1>${esc(title)}</h1>${body}</main><script nonce="${nonce}">${script}</script></html>`);
}
router.use((req,res,next) => {
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  if (!booking.enabled()) return res.sendStatus(404);
  next();
});
router.get('/menu.json',(req,res) => res.json({booking: !!booking.rooms().length}));
router.get('/',h((req,res) => {
  const m = menu(), w = words[m.lang], rooms = booking.rooms();
  if (!rooms.length) return res.sendStatus(404);
  const base = req.get('x-crft-guest') ? '/m/' + encodeURIComponent(settings().online_slug) : '/guest';
  const field = (label, input) => '<label>' + label + input + '</label>';
  const form = `<form id="form"><h2>${w.book}</h2>${field(w.room,'<select name="room">' + rooms.map(r => '<option value="'+r.id+'">'+esc(r.name)+'</option>').join('')+'</select>')}
    ${field(w.date,'<input type="date" name="date" required>')}${field(w.time,'<input type="time" name="time" required>')}
    ${field(w.hours,'<select name="hours">'+booking.hours.map(n=>'<option '+(n===1?'selected':'')+'>'+n+'</option>').join('')+'</select>')}
    ${field(w.name,'<input name="name" minlength="2" maxlength="40" autocomplete="name" required>')}${field(w.phone,'<input name="phone" type="tel" autocomplete="tel" required>')}
    ${field(w.notes,'<input name="notes" maxlength="200">')}<button>${w.submit}</button><p role="status" id="msg"></p></form>`;
  const currency = esc(settings().currency);
  const sections = m.sections.filter(s=>s.items.length).map(s=>'<section><h2>'+esc(s.title)+'</h2><ul>'+s.items.map(i=>'<li>'+esc(i.name)+' · '+esc(i.price)+' '+currency+' '+esc(i.description)+(i.soldOut?(m.lang==='ar'?' · نفد':' · Sold out'):'')+'</li>').join('')+'</ul></section>').join('');
  page(res,m.lang,m.name,form+sections,`const base=${JSON.stringify(base)},w=${JSON.stringify(w)};
    const form=document.querySelector('form'),button=form.querySelector('button'),msg=document.getElementById('msg');
    form.onsubmit=async e=>{e.preventDefault();button.disabled=true;try{
      let device=localStorage.getItem('crft.booking.device');
      if(!device){device=Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');localStorage.setItem('crft.booking.device',device)}
      const response=await fetch(base+'/order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...Object.fromEntries(new FormData(form)),kind:'book',device})});
      const out=await response.json();if(!response.ok){msg.textContent=w[out.error]||out.error||w.retry;return}location.assign(base+'/t/'+out.token)
    }catch{msg.textContent=w.retry}finally{button.disabled=false}};`);
}));
router.post('/order',h((req,res) => {
  if (!req.is('application/json') || req.body?.kind !== 'book') throw new HttpError(400,'bad_request');
  const ip = req.socket.remoteAddress;
  const relay = ['::1','::ffff:127.0.0.1','127.0.0.1'].includes(ip);
  res.json(booking.request(req.body,(relay && req.get('x-crft-guest')) || ip));
}));
router.get('/t/:code',h((req,res) => {
  const match = /^([0-9a-f]{16})(\.json)?$/.exec(req.params.code);
  if (!match) return res.sendStatus(404);
  const state = booking.track(match[1]);
  if (match[2]) return res.json(state);
  const lang = settings().language === 'en' ? 'en' : 'ar', w = words[lang];
  const date = n => new Date(n).toLocaleString(lang);
  page(res,lang,w[state.step],`<section>${esc(state.room)}<p>${esc(date(state.start_at))} – ${esc(date(state.end_at))}</p>${esc(state.reason)}</section>`,
    ['pending','accepted'].includes(state.step) ? 'setTimeout(()=>location.reload(),10000)' : '');
}));
module.exports = router;
