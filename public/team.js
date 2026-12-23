'use strict';
/* crft Play — Staff: the people, their attendance and their pay in one tab, one part shown at a time.
   Each part is still its own screen (views.staff in staff.js, views.attendance in attendance.js, views.payroll in payroll.js),
   drawn inside this one; a manager sees only the parts the owner allows them. The part used last is remembered on this PC. */

const TEAM_PARTS = [['staff', tr('👥 People')], ['attendance', tr('📋 Attendance')], ['payroll', tr('💼 Payroll')]];
const TEAM_KEY = 'crft.cafe.team.part';

views.team = {
  title: tr('Staff'), icon: '👥', roles: [], anyOf: TEAM_PARTS.map(([k]) => k),
  part: null, // set by go('payroll') etc., so an old link or button still lands on the right part
  parts() { return TEAM_PARTS.filter(([k]) => views[k] && canView(views[k])); },
  async render(el) {
    const parts = this.parts();
    let name = this.part; this.part = null;
    if (!name) try { name = localStorage.getItem(TEAM_KEY); } catch { /* use the first part */ }
    if (!parts.some(([k]) => k === name)) name = parts[0]?.[0];
    if (!name) { el.innerHTML = ui('<div class="empty">Nothing here for you.</div>'); return; }
    el.innerHTML = ui`<div class="page-head"><h2>Staff</h2>${parts.length > 1 ? `<div class="seg team-tabs" id="team-tabs">${parts.map(([k, l]) => `<button type="button" data-tpart="${k}">${l}${planOk(VIEW_PLAN[k]) ? '' : ' 🔒'}</button>`).join('')}</div>` : ''}</div>
      <div id="team-body"></div>`;
    $('#team-tabs', el)?.addEventListener('click', e => { const b = e.target.closest('[data-tpart]'); if (b && b.dataset.tpart !== this.current) this.show(b.dataset.tpart); });
    this.box = $('#team-body', el);
    await this.show(name);
  },
  async show(name) {
    views[this.current]?.stop?.();
    this.current = name;
    $$('#team-tabs [data-tpart]').forEach(b => b.classList.toggle('on', b.dataset.tpart === name));
    try { localStorage.setItem(TEAM_KEY, name); } catch { /* not kept, still shown */ }
    // a fresh container per part, like go() does: a part still loading can't draw over the one now shown
    const box = document.createElement('div'); box.innerHTML = ui('<div class="empty">Loading…</div>');
    this.box.replaceChildren(box);
    if (!planOk(VIEW_PLAN[name])) return lockedNote(box, (TEAM_PARTS.find(([k]) => k === name)?.[1] || name).replace(/^\S+\s/, ''), VIEW_PLAN[name]); // Attendance and Payroll are in Pro
    try { await views[name].render(box); }
    catch (e) { if (this.current === name && box.isConnected) box.innerHTML = ui`<div class="empty">Something went wrong: ${esc(e.message)}</div>`; }
  },
  refresh(type) { return views[this.current]?.refresh?.(type); },
  stop() { views[this.current]?.stop?.(); }
};
// the box a part redraws itself into: inside Staff when it is open, else the whole screen
const teamBox = () => $('#team-body > div') || $('#main');
