'use strict';

// Attendance dates, clock access and schedule rules.
/* crft Play Café — ⏰ Attendance (the owner, and managers the owner allows).
   Staff use their password to clock in from ⏰ Clock in / out in the side menu and tap their name again when they leave.
   This page shows who is here now, how many hours each person worked in a period, and every entry — and fixes a forgotten clock-out or adds a
   day someone forgot to clock. Payroll pays hourly staff from these hours. */

const attUI = { preset: 'today', from: today(), to: today() };
const attHrs = (m) => ui`${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
const ATT_PRESETS = [
  ['today', tr('Today')],
  ['yesterday', tr('Yesterday')],
  ['week', tr('Last 7 days')],
  ['month', tr('This month')],
  ['lastmonth', tr('Last month')],
];
function attRange(k) {
  const d = new Date(),
    iso = (x) => x.toLocaleDateString('sv'),
    back = (n) => {
      const x = new Date();
      x.setDate(x.getDate() - n);
      return iso(x);
    };
  if (k === 'yesterday') return [back(1), back(1)];
  if (k === 'week') return [back(6), iso(d)];
  if (k === 'month') return [iso(new Date(d.getFullYear(), d.getMonth(), 1)), iso(d)];
  if (k === 'lastmonth')
    return [
      iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)),
      iso(new Date(d.getFullYear(), d.getMonth(), 0)),
    ];
  return [iso(d), iso(d)];
}
// a local date + time from the inputs → the UTC "YYYY-MM-DD HH:MM:SS" the server stores; and back for the inputs
const attToUtc = (date, time) =>
  date && time ? new Date(`${date}T${time}`).toISOString().slice(0, 19).replace('T', ' ') : '';
const attLocal = (s) => {
  if (!s) return ['', ''];
  const d = utc(s);
  return [d.toLocaleDateString('sv'), d.toTimeString().slice(0, 5)];
};
// how times read on the page: "1:05 PM", "Sat 17 Oct, 1:05 PM", "Today" / "Yesterday" / "Saturday 17 Oct"
const attDay = (s) => utc(s).toLocaleDateString('sv');
const attTime = (s) =>
  utc(s).toLocaleTimeString(document.documentElement.lang, { hour: 'numeric', minute: '2-digit' });
const attWhen = (s) =>
  `${utc(s).toLocaleDateString(document.documentElement.lang, { weekday: 'short', day: 'numeric', month: 'short' })}, ${attTime(s)}`;

function attDayLabel(k) {
  const back = (n) => {
    const x = new Date();
    x.setDate(x.getDate() - n);
    return x.toLocaleDateString('sv');
  };
  const name = new Date(k + 'T12:00').toLocaleDateString(document.documentElement.lang, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });
  return k === back(0) ? ui`Today · ${name}` : k === back(1) ? ui`Yesterday · ${name}` : name;
}
const attRangeLabel = () => {
  const f = (k) =>
    new Date(k + 'T12:00').toLocaleDateString(document.documentElement.lang, {
      day: 'numeric',
      month: 'short',
    });
  return attUI.from === attUI.to ? attDayLabel(attUI.from) : `${f(attUI.from)} – ${f(attUI.to)}`;
};
// ⏰ Clock in / out — the shared clock screen (see clockBoard in app.js)
views.clock = {
  title: tr('Clock in / out'),
  icon: '⏰',
  roles: ['owner', 'admin', 'cashier', 'waiter', 'staff'],
  async render(el) {
    el.innerHTML = ui`<div class="page-head"><div><h2>Clock in / out</h2><div class="muted">Tap your name and enter your password to clock in. Tap your name again to clock out. Your hours go to Payroll.</div></div></div><div id="ck-page"></div>`;
    await this.refresh();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh(), 60000); // keep the "here for 2h 15m" times moving
  },
  async refresh() {
    const box = $('#ck-page');
    if (box) await clockBoard(box);
  },
  stop() {
    clearInterval(this.timer);
  },
};

// The rule is optional. Clock-ins keep the times and rates in effect when they were recorded.
function clockRulesModal(staff, refresh, selected) {
  const m = modal({
    title: tr('Clock-in rules'),
    body: `
    <div class="field"><label for="rule-person">${tr('Employee')}</label>
      <select id="rule-person">${staff.map((u) => `<option value="${u.id}">${esc(u.name)}${u.rule ? ' · ' + u.rule.opens + ' – ' + u.rule.ends : ''}</option>`).join('')}</select></div>
    <label class="check"><input type="checkbox" id="rule-enabled"> ${tr('Use a daily schedule for this employee')}</label>
    <div id="rule-fields"></div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="save-rule">Save</button>`,
  });
  const who = $('#rule-person', m.el),
    enabled = $('#rule-enabled', m.el),
    fields = $('#rule-fields', m.el);
  const person = () => staff.find((u) => u.id === Number(who.value));
  function draw() {
    const rule = person().rule;
    enabled.checked = !!rule;
    fields.hidden = !rule;
    fields.innerHTML = `<div class="grid2" style="margin-top:14px">
      <div class="field"><label for="rule-opens">${tr('Clock-in from')}</label><input type="time" id="rule-opens" name="opens" value="${rule?.opens || '08:45'}"></div>
      <div class="field"><label for="rule-due">${tr('On time through')}</label><input type="time" id="rule-due" name="due" value="${rule?.due || '09:00'}"></div>
    </div>
    <p class="muted" style="margin:0 0 14px;font-size:13px">${tr('Early arrivals are allowed. On Max, enable important Telegram alerts in Notifications to notify the owner.')}</p>
    <div class="grid2">
      <div class="field"><label for="rule-mode">${tr('Late deduction')}</label><select name="mode" id="rule-mode"><option value="fixed">${tr('Per late arrival')}</option><option value="minute" ${rule?.mode === 'minute' ? 'selected' : ''}>${tr('Per minute late')}</option></select></div>
      <div class="field"><label for="rule-rate">${tr('Amount')} (${currency()})</label><input id="rule-rate" name="rate" type="number" min="0" step="${moneyStep()}" inputmode="decimal" value="${rule?.rate ?? 0}"></div>
      <div class="field"><label for="rule-ends">${tr('Shift ends')}</label><input id="rule-ends" type="time" name="ends" value="${rule?.ends || '17:00'}"></div>
      <div class="field"><label for="rule-ot">${tr('Overtime per hour')} (${currency()})</label><input id="rule-ot" name="overtime" type="number" min="${moneyStep()}" step="${moneyStep()}" inputmode="decimal" required value="${rule?.overtime ?? ''}"></div>
    </div>
    <div class="existing" id="rule-preview" aria-live="polite"></div>
    <p class="muted" style="margin-bottom:0;font-size:13px">${tr('Only the first arrival counts for lateness. After shift end, each minute worked is paid at the overtime rate. Changes apply to new entries.')}</p>`;
    preview();
  }
  function preview() {
    const late = Number(val(fields, 'rate')) * (val(fields, 'mode') === 'minute' ? 10 : 1);
    $('#rule-preview', fields).innerHTML =
      `<b>${tr('Example')}</b> · ${tr('10 minutes late')} −${money(late)} · ${tr('30 minutes overtime')} +${money(Number(val(fields, 'overtime')) / 2)}`;
  }
  if (staff.some((u) => u.id == selected)) who.value = selected;
  who.onchange = draw;
  enabled.onchange = () => {
    fields.hidden = !enabled.checked;
  };
  fields.oninput = preview;
  draw();
  $('#save-rule', m.el).onclick = safe(async () => {
    if (enabled.checked && !$$('input', fields).every((input) => input.reportValidity())) return;
    const body = { enabled: enabled.checked };
    if (body.enabled)
      for (const key of ['opens', 'due', 'ends', 'mode', 'rate', 'overtime']) body[key] = val(fields, key);
    await api('/api/attendance/rules/' + who.value, 'PUT', body);
    m.close();
    toast(tr('Saved'));
    await refresh();
  });
}
