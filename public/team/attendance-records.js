'use strict';

// Attendance flags, record editor, shift tables and summaries.
function attendanceFlags(a) {
  const bits = [];
  const duration = (m) => (m < 60 ? m + ' ' + tr('min') : attHrs(m));
  const flag = (text, amount, color) =>
    bits.push(
      `<small style="display:block;color:var(--${color});white-space:normal">${esc(text)}${amount ? '<wbr> <bdi dir="ltr" class="nowrap">' + esc(amount) + '</bdi>' : ''}</small>`
    );
  if (a.early_minutes) flag(duration(a.early_minutes) + ' ' + tr('early'), '', 'muted');
  if (a.late_minutes)
    flag(
      tr('Late') + ' ' + duration(a.late_minutes),
      a.late_deduction && '−' + money(a.late_deduction),
      'bad'
    );
  if (a.overtime_minutes)
    flag(
      tr('Overtime') + ' ' + duration(a.overtime_minutes),
      a.overtime_pay && '+' + money(a.overtime_pay),
      'ok'
    );
  return bits.join('');
}

const attReview = (a) => a.capped || (a.clock_out && utc(a.clock_out) - utc(a.clock_in) < 60000);
const attZeroTap = (a) => attReview(a) && !a.capped && !a.minutes && !a.late_minutes && !a.overtime_minutes;
const attLabel = (a) =>
  a.capped
    ? tr('Check clock-out')
    : attReview(a)
      ? tr('Under a minute')
      : a.open
        ? tr('Working now')
        : tr('Clocked out');
function attTable(labels, rows, summary = false) {
  return `<table class="at-table${summary ? ' at-totals' : ''}"><thead><tr>${labels.map((l) => '<th>' + l + '</th>').join('')}</tr></thead><tbody>${rows
    .map(
      (cells) =>
        '<tr>' +
        cells
          .map(
            (v, i) =>
              `<td data-label="${esc(labels[i])}" class="${i === labels.length - 1 ? 'right' : ''}">${v}</td>`
          )
          .join('') +
        '</tr>'
    )
    .join('')}</tbody></table>`;
}
function attRecord(a, history) {
  const multi = a.clock_out && attDay(a.clock_in) !== attDay(a.clock_out);
  const status = pill(attReview(a) ? 'unpaid' : a.open ? 'okk' : 'completed', attLabel(a));
  const start = !history && attDay(a.clock_in) !== today() ? attWhen(a.clock_in) : attTime(a.clock_in);
  const end = !a.clock_out ? '—' : multi ? attWhen(a.clock_out) : attTime(a.clock_out);
  return [
    `<b dir="auto">${esc(a.name)}</b>${history && a.edited_by_name ? '<br><small class="muted">' + tr('Edited by') + ' ' + esc(a.edited_by_name) + '</small>' : ''}`,
    status + (a.capped ? '<br><small>' + tr('Hours capped at 16') + '</small>' : ''),
    esc(start) + attendanceFlags({ ...a, overtime_minutes: 0 }),
    esc(end) + attendanceFlags({ ...a, late_minutes: 0, early_minutes: 0 }),
    attHrs(a.minutes),
    `<div class="row wrap at-actions">
      ${a.open && !a.capped ? `<button class="btn small" data-out="${a.id}">${tr('Clock out')}</button>` : ''}
      <button class="btn small" data-e="${a.id}" aria-label="${tr('Edit times')} · ${esc(a.name)}">${tr('Edit')}</button></div>`,
  ];
}
function attShifts(rows, staff, history) {
  const labels = [tr('Name'), tr('Status'), tr('Time in'), tr('Time out'), tr('Hours'), ''];
  const groups = new Map();
  if (!history) groups.set(today(), []);
  const seen = new Set();
  for (const a of rows) {
    const day = history ? attDay(a.clock_in) : today();
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(a);
    seen.add(a.user_id);
  }
  return [...groups]
    .map(([day, entries]) => {
      const records = entries
        .sort((a, b) => Number(b.open) - Number(a.open))
        .map((a) => attRecord(a, history));
      if (!history)
        for (const p of staff) {
          if (seen.has(p.id)) continue;
          records.push([
            `<b dir="auto">${esc(p.name)}</b>`,
            `<span class="muted">${tr('Not clocked in')}</span>`,
            '—',
            '—',
            '—',
            `<button class="btn small" data-missed="${p.id}">${tr('Add hours')}</button>`,
          ]);
        }
      return (history ? `<h3>${esc(attDayLabel(day))}</h3>` : '') + attTable(labels, records);
    })
    .join('');
}
const attHeading = () =>
  tr({ hours: 'Hours by employee', shifts: 'Shifts by employee', days: 'Days by employee' }[workUnit()]);
function attPeople(rows) {
  const people = new Map();
  for (const a of rows) {
    if (!people.has(a.user_id))
      people.set(a.user_id, {
        name: a.name,
        id: a.user_id,
        days: new Set(),
        work_shifts: 0,
        minutes: 0,
        late: 0,
        ot: 0,
      });
    const p = people.get(a.user_id);
    if (a.minutes > 0) {
      p.days.add(a.start_date || attDay(a.clock_in));
      p.work_shifts++;
    }
    p.minutes += a.minutes;
    p.late += a.late_minutes;
    p.ot += a.overtime_minutes;
  }
  return [...people.values()].map((p) => ({ ...p, work_days: p.days.size }));
}
function attSummary(people) {
  const labels = [
    tr('Name'),
    workHeading(),
    workUnit() === 'days' ? tr('Shifts') : tr('Days worked'),
    tr('Daily average'),
    tr('Late'),
    tr('Overtime'),
    '',
  ];
  return attTable(
    labels,
    people
      .sort((a, b) => b.minutes - a.minutes)
      .map((p) => [
        '<b dir="auto">' + esc(p.name) + '</b>',
        workTotal([p], attHrs),
        workUnit() === 'days' ? p.work_shifts : p.work_days,
        p.work_days ? attHrs(Math.round(p.minutes / p.work_days)) : '—',
        p.late ? attHrs(p.late) : '—',
        p.ot ? attHrs(p.ot) : '—',
        `<button class="btn small" data-person="${p.id}">${tr('Show shifts')}</button>`,
      ]),
    true
  );
}
