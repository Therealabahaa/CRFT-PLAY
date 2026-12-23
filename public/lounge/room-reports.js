'use strict';

// The report pages about the rooms (summary, rooms and time, customers) and the "playing now" line of the owner's dashboard.
const loungeReports = (() => {
  const { t, icon, kindName, short } = loungeUI;
  const nobody = () => t('No playtime in this period', 'مفيش وقت لعب في الفترة دي');
  const perHour = (n) => (n.minutes ? n.revenue / (n.minutes / 60) : 0);
  const percent = (n) => (n === null || n === undefined ? '—' : n + '%');
  const roomName = (r) => `${icon(r.kind)} ${esc(r.name)}`;

  // head: column names, a leading ">" = a number
  function table(title, head, rows) {
    if (!rows.length) return '';
    const cls = head.map((h) => (h[0] === '>' ? ' class="right nowrap"' : ''));
    return `<section class="card rp-table"><h3>${title}</h3><div class="tbl-wrap"><table><thead><tr>${head.map((h, i) => `<th${cls[i]}>${h.replace(/^>/, '')}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((c, i) => `<td${cls[i]}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
  }

  /* ---------- Summary ---------- */
  function incomeRows(r) {
    if (r.from !== r.to) return groupSales(fillDays(r.from, r.to, r.byDay, r.play.days));
    const sold = new Map(r.byHour.map((x) => [x.h, x]));
    return {
      unit: 'hour',
      rows: openHours([...sold.keys()]).map((h) => {
        const x = sold.get(h) || { sales: 0, play: 0 };
        return {
          label: hLabel(h),
          title: hourSpan(h),
          value: x.sales,
          parts: [x.play, roundMoney(x.sales - x.play)],
        };
      }),
    };
  }
  // how many rooms were in use at each hour, on an average day
  function busyRows(r) {
    const days = Math.max(1, weekdaysIn(r.from, r.to).reduce((a, n) => a + n, 0));
    return openHours(r.play.hours.flatMap((n, h) => (n ? [h] : []))).map((h) => ({
      label: hLabel(h),
      title: hourSpan(h),
      value: Math.round((r.play.hours[h] / 60 / days) * 100) / 100,
      sub: t('in use on average', 'شغالة في المتوسط'),
    }));
  }
  const busyChart = (r) => colChart(busyRows(r), { fmt: roomsWord, empty: nobody() });

  function chart(r) {
    const one = r.from === r.to,
      { unit, rows } = incomeRows(r);
    const names = {
      hour: t('Hour', 'الساعة'),
      day: t('Day', 'اليوم'),
      week: t('Week', 'الأسبوع'),
      month: t('Month', 'الشهر'),
    };
    const series = [t('Playtime', 'وقت اللعب'), t('Drinks & snacks', 'المشروبات والسناكس')];
    const views = {
      main: [t('Income', 'الإيراد'), t('What came in, by when it was paid', 'اللي دخل، حسب وقت الدفع')],
      ...(one ? {} : { hours: [t('Hours played', 'ساعات اللعب'), t('All rooms together', 'كل الأوض مع بعض')] }),
      busy: [
        t('Busy times', 'أوقات الزحمة'),
        one
          ? t('How many rooms were in use at each hour', 'كام أوضة كانت شغالة في كل ساعة')
          : t('Darker = more rooms in use at that time', 'الأغمق = أوض أكتر شغالة في الوقت ده'),
      ],
      table: [t('List', 'قائمة'), ''],
    };
    if (!views[rep.trend]) rep.trend = 'main';
    const open = rows.filter((x) => x.value > 0);
    const draw = {
      main: () =>
        colChart(rows, {
          series,
          avg: !one && open.length > 1 ? open.reduce((a, x) => a + x.value, 0) / open.length : 0,
          avgLabel: t('average', 'المتوسط'),
          empty: t('Nothing was paid in this period', 'مفيش حاجة اتدفعت في الفترة دي'),
        }),
      hours: () =>
        colChart(
          rows.map((x) => ({ ...x, value: x.minutes / 60 })),
          { fmt: (n) => short(n * 60), empty: nobody() }
        ),
      busy: () => (one ? busyChart(r) : heatmap(r)),
      table: () =>
        `<div class="tbl-wrap rp-scroll"><table><thead><tr><th>${names[unit]}</th><th class="right">${series[0]}</th><th class="right">${series[1]}</th><th class="right">${tr('Total')}</th>${one ? '' : `<th class="right">${t('Hours played', 'ساعات اللعب')}</th>`}</tr></thead><tbody>
        ${rows.map((x) => `<tr><td>${esc(x.title)}</td><td class="right">${money(x.parts[0])}</td><td class="right">${money(x.parts[1])}</td><td class="right"><b>${money(x.value)}</b></td>${one ? '' : `<td class="right">${x.minutes ? short(x.minutes) : '—'}</td>`}</tr>`).join('')}</tbody></table></div>`,
    };
    return `<section class="card rp-main"><div class="row spread wrap"><h3>${views[rep.trend][0]}</h3>
      <div class="seg" id="rp-tabs">${Object.entries(views)
        .map(([k, [name]]) => `<button data-v="${k}" class="${rep.trend === k ? 'on' : ''}">${name}</button>`)
        .join('')}</div></div>
      <p class="muted rp-hint">${views[rep.trend][1]}</p>${draw[rep.trend]()}</section>`;
  }

  function summary(r) {
    const { current: c, previous: p, play, previous_play: before } = r;
    const fact = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;
    const found = insightsFor(r, rep.preset),
      sign = { good: '▲', warn: '⚠', info: '●' };
    const rooms = play.rooms
      .map((x) => ({ label: x.name, value: roundMoney(x.revenue + x.drinks) }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);
    return `<div class="rp-grid">
      ${reportTile(t('Total income', 'إجمالي الإيراد'), money(c.sales), deltaChip(c.sales, p.sales), '', 'rp-lead')}
      ${reportTile(t('Playtime', 'وقت اللعب'), money(play.revenue), deltaChip(play.revenue, before.revenue), c.sales > 0 ? pct(play.revenue, c.sales) + t('% of income', '% من الإيراد') : '')}
      ${reportTile(t('Drinks & snacks', 'المشروبات والسناكس'), money(play.drinks), deltaChip(play.drinks, before.drinks), c.sales > 0 ? pct(play.drinks, c.sales) + t('% of income', '% من الإيراد') : '')}
      ${profitTile(r)}</div>
      <section class="card rp-facts" aria-label="${t('The rooms', 'الأوض')}">
        ${fact(t('Hours played', 'ساعات اللعب'), short(play.minutes))}${fact(t('Rooms in use', 'إشغال الأوض'), percent(play.used_pct))}
        ${fact(t('Earned per hour', 'دخل الساعة'), money(play.per_hour))}${fact(t('Groups', 'المجموعات'), play.sessions)}</section>
      ${chart(r)}
      <div class="rp-two even">${
        found.length
          ? `<section class="card rp-ins"><h3>${tr('What stands out')}</h3>${found.map((x) => `<div class="in ${x.tone}"><span class="ic" aria-hidden="true">${sign[x.tone]}</span><span>${esc(x.text)}</span></div>`).join('')}</section>`
          : ''
      }<section class="card"><div class="row spread wrap"><h3>${t('Income by room', 'إيراد كل أوضة')}</h3><button class="btn small" data-report="rooms">${t('All rooms', 'كل الأوض')}</button></div>
        <p class="muted rp-hint">${t('Playtime and the drinks taken in the room', 'وقت اللعب والمشروبات اللي اتطلبت في الأوضة')}</p>${rooms.length ? hBars(rooms.slice(0, 6)) : `<div class="empty">${nobody()}</div>`}</section></div>`;
  }

  /* ---------- Rooms and time ---------- */
  function rooms(r) {
    const play = r.play,
      before = r.previous_play;
    if (!play.sessions && !play.revenue && !play.cancelled) return `<div class="card empty">${nobody()}</div>`;
    const time = t('Time', 'الوقت'),
      groups = t('Groups', 'المجموعات'),
      income = t('Playtime', 'وقت اللعب'),
      hour = t('Per hour', 'في الساعة');
    const fact = (label, value) => `<div class="wt"><span>${label}</span><b>${value}</b></div>`;
    const lost = [
      play.owed && fact(t('Played but not paid yet', 'وقت لعب لسه مدفعش'), money(play.owed)),
      play.cancelled &&
        fact(
          t('Clocks cancelled', 'وقت اتلغى'),
          `${play.cancelled} · ${short(play.cancelled_minutes)}`
        ),
    ].filter(Boolean);
    const kinds = table(
      t('By kind of room', 'حسب نوع الأوضة'),
      [t('Kind', 'النوع'), '>' + groups, '>' + time, '>' + income, '>' + hour],
      play.kinds
        .filter((x) => x.kind)
        .map((x) => [
          `${icon(x.kind)} ${kindName(x.kind)}`,
          x.sessions,
          short(x.minutes),
          money(x.revenue),
          money(x.per_hour),
        ])
    );
    const packages = table(
      t('Packages', 'الباقات'),
      [tr('Name'), '>' + t('Sold', 'اتباعت'), '>' + time, '>' + income],
      play.packages.map((x) => [esc(x.name), x.sessions, short(x.minutes), money(x.revenue)])
    );
    return `<div class="rp-grid">
      ${reportTile(t('Hours played', 'ساعات اللعب'), short(play.minutes), deltaChip(play.minutes, before.minutes, true, short), t(`${play.sessions} group${play.sessions === 1 ? '' : 's'}`, `${play.sessions} مجموعة`), 'rp-lead')}
      ${reportTile(t('Rooms in use', 'إشغال الأوض'), percent(play.used_pct), '', t('of the time you were open', 'من وقت ما المكان مفتوح'))}
      ${reportTile(t('Earned per hour', 'دخل الساعة'), money(play.per_hour), deltaChip(play.per_hour, perHour(before)), t('playtime only', 'وقت اللعب بس'))}
      ${reportTile(t('Average visit', 'متوسط الزيارة'), short(play.average), deltaChip(play.average, before.average, true, short), money(play.per_group) + ' ' + t('with drinks', 'بالمشروبات'))}</div>
      ${table(
        t('Rooms', 'الأوض'),
        [t('Room', 'الأوضة'), '>' + groups, '>' + time, '>' + t('In use', 'الإشغال'), '>' + income, '>' + hour, '>' + t('Drinks & snacks', 'المشروبات والسناكس')],
        play.rooms.map((x) => [
          roomName(x),
          x.sessions,
          x.minutes ? short(x.minutes) : '—',
          percent(x.used_pct),
          money(x.revenue),
          x.per_hour ? money(x.per_hour) : '—',
          money(x.drinks),
        ])
      )}
      <section class="card rp-main"><h3>${t('Busy hours', 'ساعات الزحمة')}</h3><p class="muted rp-hint">${t('Rooms in use at each hour, on an average day', 'الأوض الشغالة في كل ساعة في اليوم العادي')}</p>${busyChart(r)}</section>
      <div class="rp-two even">${kinds}${packages}${lost.length ? `<section class="card"><h3>${t('Time that brought no money', 'وقت مجابش فلوس')}</h3>${lost.join('')}</section>` : ''}</div>`;
  }

  /* ---------- Customers ---------- */
  function customers(r) {
    const { customers: who, sessions, per_group } = r.play;
    const list = who.top.length
      ? table(
          t('Best customers', 'أحسن العملاء'),
          [tr('Name'), tr('Phone'), '>' + t('Visits', 'الزيارات'), '>' + t('Time', 'الوقت'), '>' + tr('Total spent')],
          who.top.map((c) => [
            `<button class="profile-open" data-customer="${c.id}" aria-haspopup="dialog"><bdi>${esc(c.name)}</bdi></button>`,
            `<bdi dir="ltr">${esc(c.phone || '—')}</bdi>`,
            c.visits,
            short(c.minutes),
            money(c.spent),
          ])
        )
      : `<div class="card empty">${t('No saved customer played in this period. Add a name when you start a room.', 'مفيش عميل مسجل لعب في الفترة دي. اكتب الاسم وانت بتبدأ الأوضة.')}</div>`;
    return `<div class="rp-grid">
      ${reportTile(t('Customers who played', 'عملاء لعبوا'), who.total, '', t('with a saved name', 'باسم مسجل'), 'rp-lead')}
      ${reportTile(t('Came back', 'رجعوا تاني'), who.returning, '', who.total ? pct(who.returning, who.total) + '%' : '')}
      ${reportTile(t('Groups with no details', 'مجموعات من غير بيانات'), who.unknown, '', t(`of ${sessions} group${sessions === 1 ? '' : 's'}`, `من ${sessions} مجموعة`))}
      ${reportTile(t('Average per group', 'متوسط المجموعة'), money(per_group), '', t('playtime and drinks', 'وقت ومشروبات'))}</div>
      ${list}<button class="btn" data-go="customers">${t('All customers', 'كل العملاء')}</button>`;
  }

  // the rooms as they are this minute, at the top of the dashboard. The clocks and the money are kept going by loungeUI, every second.
  function now() {
    const all = loungeUI.data.rooms.filter((r) => r.kind),
      live = all.filter((r) => r.session),
      free = all.filter((r) => !r.session && r.status === 'active');
    if (!all.length) return '';
    const tile = (r) => `<button class="dash-room" data-jump="rooms" data-status="${loungeUI.status(r)}">
      <span>${roomName(r)}</span><b data-clock="${r.id}">${loungeUI.long(loungeUI.price(r.session).minutes)}</b>
      <small><i data-amount="${r.id}" data-plus="${r.total}">${money(loungeUI.price(r.session).amount + r.total)}</i> · <i data-left="${r.id}">${loungeUI.leftText(r.session)}</i></small></button>`;
    return `<section class="card dash-now"><div class="row spread wrap"><h3>${t('Playing now', 'شغال دلوقتي')} <bdi dir="ltr" class="dash-badge">${live.length} / ${all.length}</bdi></h3>
      <button class="btn small" data-jump="rooms">${t('All rooms', 'كل الأوض')}</button></div>
      ${live.length ? `<div class="dash-rooms">${live.map(tile).join('')}</div>` : ''}
      ${free.length ? `<p class="muted">${t('Free', 'فاضية')}: ${free.map((r) => `<bdi>${esc(r.name)}</bdi>`).join(' · ')}</p>` : live.length ? `<p class="muted">${t('No room is free', 'مفيش أوضة فاضية')}</p>` : ''}</section>`;
  }
  // what each room brought in and how long it was played, the best first
  function roomBars(play, most = 6) {
    const list = play.rooms.filter((r) => r.revenue || r.minutes).slice(0, most),
      top = Math.max(1, ...list.map((r) => r.revenue));
    return (
      list
        .map(
          (r) => `<div class="dash-bar"><span>${roomName(r)}</span><i><u style="width:${Math.max(1.5, (r.revenue / top) * 100)}%"></u></i>
        <small>${short(r.minutes)}</small><b>${money(r.revenue)}</b></div>`
        )
        .join('') || `<p class="muted">${nobody()}</p>`
    );
  }
  return { summary, rooms, customers, now, roomBars, busyChart };
})();
