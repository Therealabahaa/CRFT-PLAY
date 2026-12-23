'use strict';

/* 🎮 Reports → Rooms: how much each room worked and earned; and the "playing now" line at the top of the owner's dashboard. */
const loungeReports = (() => {
  const { t, icon, kindName, short } = loungeUI;
  const tile = (label, value, sub) => `<div class="card rp-tile"><div class="l">${label}</div><div class="v">${value}</div><div class="rp-foot"><small class="muted">${sub || ''}</small></div></div>`;
  const table = (title, head, rows) => rows.length ? `<section class="card"><h3>${title}</h3><div class="tbl-wrap"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>` : '';
  // the shared report page draws at once; this section fills itself in when its own numbers arrive
  function page(from, to) {
    setTimeout(safe(async () => {
      const r = await api(`/api/reports/rooms?from=${from}&to=${to}`), box = $('#lg-report');
      if (!box || rep.from !== from || rep.to !== to) return;
      const top = Math.max(1, ...r.hours), n = r.totals;
      box.innerHTML = !n.sessions && !n.cancelled ? `<div class="card empty">${t('No playtime in this period', 'مفيش وقت لعب في الفترة دي')}</div>` : `<div class="rp-grid">
        ${tile(t('Playtime sales', 'إيراد الوقت'), money(n.revenue), n.owed ? t(`${money(n.owed)} not paid yet`, `${money(n.owed)} لم تُدفع بعد`) : '')}
        ${tile(t('Hours played', 'ساعات اللعب'), short(n.minutes), t(`${n.sessions} groups`, `${n.sessions} مرة`))}
        ${tile(t('Average', 'المتوسط'), short(n.average), t('per group', 'في المرة'))}
        ${tile(t('Cancelled', 'ملغي'), n.cancelled, t('clocks cancelled', 'وقت اتلغى'))}</div>
        <section class="card" style="margin:14px 0"><h3>${t('Busy hours', 'ساعات الزحمة')}</h3><div class="lg-hours" role="img" aria-label="${t('Minutes played in each hour of the day', 'دقايق اللعب في كل ساعة')}">${r.hours.map((m, h) => `<div title="${h}:00 · ${short(m)}"><i style="height:${Math.round((m / top) * 100)}px"></i><span>${h}</span></div>`).join('')}</div></section>
        <div class="rp-two even">${table(t('Rooms', 'الأوض'), [t('Room', 'الأوضة'), t('Groups', 'المرات'), t('Time', 'الوقت'), t('Sales', 'الإيراد')], r.rooms.map(x => [`${icon(x.kind)} ${esc(x.name)}`, x.sessions, short(x.minutes), money(x.revenue)]))}
        <div class="rp-stack">${table(t('Kinds', 'الأنواع'), [t('Kind', 'النوع'), t('Groups', 'المرات'), t('Time', 'الوقت'), t('Sales', 'الإيراد')], r.kinds.map(x => [`${icon(x.kind)} ${kindName(x.kind)}`, x.sessions, short(x.minutes), money(x.revenue)]))}
        ${table(t('Packages', 'الباقات'), [tr('Name'), t('Sold', 'اتباعت'), t('Sales', 'الإيراد')], r.packages.map(x => [esc(x.name), x.sessions, money(x.revenue)]))}</div></div>`;
    }));
    return `<div id="lg-report"><div class="empty">${tr('Loading…')}</div></div>`;
  }
  function now() {
    const rooms = loungeUI.data.rooms.filter(r => r.kind), live = rooms.filter(r => r.session);
    if (!rooms.length) return '';
    const due = live.reduce((sum, r) => sum + loungeUI.price(r.session).amount + r.total, 0);
    return `<button class="dash-link card" data-jump="rooms" style="margin-bottom:12px"><span><strong>🎮 ${t('Playing now', 'شغال دلوقتي')}</strong><small>${live.length ? live.map(r => esc(r.name)).join(' · ') : t('No room is in use', 'مفيش أوضة شغالة')}</small></span><b>${live.length} / ${rooms.length}${due ? ' · ' + money(due) : ''}</b></button>`;
  }
  return { page, now };
})();
