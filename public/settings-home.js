'use strict';
// The settings index only changes visibility. The existing cards own all application data and saves.
function settingsHome(el, initial) {
  const ar = document.documentElement.lang === 'ar';
  const t = (en, arabic) => (ar ? arabic : en);
  const paths = {
    rooms:
      'M7 7h10a5 5 0 0 1 5 6l-1 4a2 2 0 0 1-4 1l-2-3H9l-2 3a2 2 0 0 1-4-1l-1-4a5 5 0 0 1 5-6M8 9v4M6 11h4M16 10h.01M18 12h.01',
    power: 'M12 3v9M7 6a8 8 0 1 0 10 0',
    account: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 7 0 0 1 16 0',
    owner: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
    devices: 'M14 17H3V4h18v5M6 21h7M10 17v4M16 11h6v10h-6z',
    telegram: 'M3 11 21 4l-4 16-6-5-4 2 1-5 9-5-7 7',
    printer: 'M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h1',
    wallet: 'M20 8V6H5a2 2 0 0 1 0-4h13v4M3 4v15a2 2 0 0 0 2 2h15V8M21 11h-6a2 2 0 0 0 0 5h6z',
    cloud: 'M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 8.6 4.7 4.7 0 0 1 17.5 18z',
    building: 'M3 21h18M5 21V9M19 21V9M3 9l2-6h14l2 6Q19 13 15 9Q12 13 9 9Q5 13 3 9M10 21v-7h4v7',
    alerts: 'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 21h4M12 2v1',
    pos: 'M3 4h18v12H3zM7 21h10m-5-5v5M6 8h4m-4 4h2m8-3v3m-2-1h4',
    team: 'M15 21v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M16 4a3 3 0 0 1 0 6m1 4q5 1 4 7',
    stock: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
    expenses: 'M5 3h14v18l-4-2-3 2-3-2-4 2zM9 8h6M9 12h6',
    backups: 'M3 5h18v14H3zM3 10h18M8 15h1m4 0h3',
    catalog: 'M3 4h5q4 0 4 3 0-3 4-3h5v15h-5q-4 0-4 2-1-2-4-2H3zM12 7v14',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
  };
  const icon = (k) =>
    `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
  const sections = [
    [
      'rooms',
      'rooms',
      'Rooms & time',
      'الأوض والوقت',
      'Rooms, price per hour, packages and bookings',
      'الأوض وسعر الساعة والباقات والحجز',
      'playstation ps5 console billiards ping pong price hour package minutes rounding sound reservation table أوض بلايستيشن جهاز ترابيزة سعر ساعة باقة دقايق تقريب صوت حجز بلياردو',
    ],
    [
      'consoles',
      'power',
      'PlayStation control',
      'التحكم في البلايستيشن',
      'On and off by themselves with the room’s clock',
      'تشتغل وتقفل لوحدها مع وقت الأوضة',
      'ps4 ps5 console turn on off remote play link lock online بلايستيشن جهاز يقفل يشتغل ربط',
    ],
    [
      'general',
      'building',
      'General',
      'عام',
      'Name, language and currency',
      'الاسم واللغة والعملة',
      'startup barcode scanner باركود اسم المحل',
    ],
    [
      'sales',
      'pos',
      'Sales',
      'المبيعات',
      'Buffet screen, customers, tabs and offers',
      'شاشة البوفيه والعملاء والحسابات الآجلة والعروض',
      'customers customer name phone buffet board drinks ticket scheduled discounts promotions service charge العملاء بيانات العميل اسم تليفون رقم الهاتف الزبائن عروض رسوم الخدمة بوفيه شاشة الطلبات تحضير',
    ],
    [
      'staff',
      'team',
      'Staff & shifts',
      'الموظفون والورديات',
      'Attendance, shift times and free drinks',
      'الحضور ومواعيد الورديات والمشروبات المجانية',
      'payroll hours days order numbers allowances clock in موظفين رواتب مواعيد ساعات حصص ترقيم الطلبات',
    ],
    [
      'stock',
      'stock',
      'Products & inventory',
      'المنتجات والمخزون',
      'When an item runs out',
      'لما صنف يخلص',
      'variance shortage stock out sold out negative نفاد مخزون جرد',
    ],
    [
      'expenses',
      'expenses',
      'Expenses',
      'المصروفات',
      'Monthly bills and daily costs',
      'الفواتير الشهرية والتكاليف اليومية',
      'monthly recurring rent مصاريف مصروف إيجار',
    ],
    [
      'tax',
      'wallet',
      'Payments & tax',
      'الدفع والضرائب',
      'Payment methods, discounts and e-invoices',
      'طرق الدفع والخصومات والفاتورة الإلكترونية',
      'VAT card cash instapay wallet vodafone fees ضريبة كاش فيزا محفظة انستا باي',
    ],
    [
      'receipts',
      'printer',
      'Receipts & printer',
      'الإيصالات والطابعة',
      'Receipt design and printing',
      'تصميم الإيصال والطباعة',
      'logo drawer ask receipt paper automatic printing درج الشعار ورق طباعة إيصال تلقائي',
    ],
    [
      'online',
      'catalog',
      'Online menu',
      'القائمة الإلكترونية',
      'Menu, phone orders and tracking',
      'القائمة وطلبات الهاتف والتتبع',
      'QR',
    ],
    [
      'alerts',
      'telegram',
      'Telegram',
      'تيليجرام',
      'Owner alerts, bot commands and activity',
      'تنبيهات المالك وأوامر البوت وسجل التغييرات',
      'notifications waste إشعارات هالك تليجرام',
    ],
    [
      'cloud',
      'cloud',
      'Cloud & branches',
      'السحابة والفروع',
      'Your lounge on any PC, and all your branches',
      'المحل على أي جهاز، وكل فروعك',
      'cloud copy branch branches phone owner new pc restore account backup online always on tablet نسخة سحابية فرع فروع موبايل المالك جهاز جديد استرجاع حساب تابلت',
    ],
    [
      'devices',
      'devices',
      'Linked devices',
      'الأجهزة المرتبطة',
      'Pair another cashier PC or tablet',
      'اربط جهاز كاشير آخر أو تابلت',
      'wifi LAN network شبكة ربط',
    ],
    [
      'data',
      'backups',
      'Data & backup',
      'البيانات والنسخ الاحتياطي',
      'Automatic copies and recovery',
      'النسخ التلقائي واستعادة البيانات',
      'restore',
    ],
    [
      'account',
      'account',
      'CRFT account',
      'حساب CRFT',
      'Subscription, activation and updates',
      'الاشتراك والتفعيل والتحديثات',
      'license ترخيص renewal تجديد log out logout sign out switch branch خروج تسجيل الخروج تبديل الفرع',
    ],
    [
      'owner',
      'owner',
      'Owner & security',
      'المالك والأمان',
      'Staff tab prices and permissions',
      'أسعار حسابات الموظفين والصلاحيات',
      'access حماية discounts خصومات tabs',
    ],
  ].filter(([key]) => el.querySelector(`[data-spage="${key}"]`) && !Twin.hidesPage(key));
  const groups = [
    [t('Orders & checkout', 'الطلبات والدفع'), ['rooms', 'consoles', 'sales', 'tax', 'receipts']],
    [t('Daily operations', 'التشغيل اليومي'), ['staff', 'stock', 'expenses', 'online']],
    [t('Business & access', 'النشاط والصلاحيات'), ['general', 'owner', 'account']],
    [t('Connections & data', 'الاتصال والبيانات'), ['cloud', 'devices', 'alerts', 'data']],
  ];
  const host = el.querySelector('#settings-home');
  el.classList.add('settings-view');
  const find = t('Find a setting', 'بحث في الإعدادات');
  host.innerHTML = `<div class="cp-home"><h2>${esc(tr('Settings'))}</h2>
    <label class="cp-search">${icon('search')}<input type="search" placeholder="${find}" aria-label="${find}"></label>
    <div id="set-tabs"></div></div><div class="cp-heading" hidden>
    <button type="button" class="cp-back">${icon('arrow')}${t('All settings', 'كل الإعدادات')}</button><h2 tabindex="-1"></h2></div>`;
  const get = (q) => host.querySelector(q);
  const search = get('input'),
    home = get('.cp-home'),
    heading = get('.cp-heading'),
    tabs = get('#set-tabs');
  const label = (row) => t(row[2], row[3]);
  const normalize = (s) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\u064b-\u065f]/g, '')
      .replace(/[أإآ]/g, 'ا');
  const draw = () => {
    const q = normalize(search.value.trim());
    const matches = sections.filter((row) =>
      q.split(/\s+/).every((word) => normalize(row.join(' ')).includes(word))
    );
    const group = (title, rows) =>
      !rows.length
        ? ''
        : `<section><h3>${title}</h3><div class="cp-list">${rows
            .map(
              (row) =>
                `<button type="button" data-stab="${row[0]}"><span class="cp-icon">${icon(row[1])}</span><span><b>${label(row)}</b><small>${t(row[4], row[5])}</small></span>${icon('arrow')}</button>`
            )
            .join('')}</div></section>`;
    tabs.innerHTML =
      groups
        .map(([title, keys]) =>
          group(title, keys.map((k) => matches.find((row) => row[0] === k)).filter(Boolean))
        )
        .join('') ||
      `<p class="muted" role="status">${t('No matching settings', 'لا توجد إعدادات مطابقة')}</p>`;
  };
  function open(key, focus) {
    const row = sections.find((s) => s[0] === key);
    el.dataset.settingsPart = row ? key : '';
    for (const page of el.querySelectorAll('[data-spage]')) page.hidden = !row || page.dataset.spage !== key;
    home.hidden = !!row;
    heading.hidden = !row;
    if (row) heading.querySelector('h2').innerHTML = icon(row[1]) + label(row);
    if (row) el.querySelector(`[data-spage="${key}"]`).dispatchEvent(new Event('settings-open'));
    if (focus) {
      const target = row ? heading.querySelector('h2') : get(`[data-stab="${focus}"]`) || search;
      target.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'start' });
      if (!row) target.scrollIntoView({ block: 'nearest' });
    }
  }
  search.oninput = draw;
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      tabs.querySelector('button')?.click();
    }
  };
  tabs.onclick = (e) => {
    const b = e.target.closest('[data-stab]');
    if (b) open(b.dataset.stab, true);
  };
  get('.cp-back').onclick = () => open('', el.dataset.settingsPart);
  el.querySelectorAll('[data-setting-link]').forEach(
    (b) => (b.onclick = () => open(b.dataset.settingLink, true))
  );
  const account = el.querySelector('#crft-account');
  if (account) {
    const line = (name, value) =>
      `<p class="row" style="justify-content:space-between"><span class="muted">${name}</span><b>${esc(value)}</b></p>`;
    const render = (info) => {
      if (!account.isConnected) return;
      account.innerHTML =
        `<h3>${t('Subscription', 'الاشتراك')}</h3>` +
        line(t('Plan', 'الباقة'), PLAN_NAMES[state.plan] || '—') +
        (info
          ? line(
              t('Activation', 'التفعيل'),
              !info.packaged
                ? t('Development', 'تطوير')
                : info.ok
                  ? t('Active', 'نشط')
                  : t('Inactive', 'غير نشط')
            )
          : '') +
        (info?.endsOn ? line(t('Ends', 'الانتهاء'), info.endsOn) : '') +
        (info?.checkBy ? line(t('Reconnect by', 'الاتصال قبل'), info.checkBy) : '') +
        `<a class="btn" href="https://crft.live/account/" target="_blank" rel="noopener noreferrer">${t('Manage CRFT account', 'إدارة حساب CRFT')}</a>` +
        (info?.version ? line('crft Play', info.version) : '') +
        (info?.packaged
          ? `<button type="button" id="cp-update" class="btn">${t('Check for updates', 'البحث عن تحديثات')}</button>`
          : `<p class="muted">${t('Updates are managed on the installed main PC.', 'تُدار التحديثات من النسخة المثبتة على الجهاز الرئيسي.')}</p>`);
      const update = account.querySelector('#cp-update');
      if (update)
        update.onclick = safe(async () => {
          update.disabled = true;
          try {
            await window.kurDesktop.checkUpdates();
          } finally {
            update.disabled = false;
          }
        });
    };
    render();
    if (window.kurDesktop?.licenseState)
      window.kurDesktop
        .licenseState()
        .then(render)
        .catch(() => {});
  }
  safe(() => crftAccountCard(el.querySelector('#crft-account-here')))();
  draw();
  open(initial, false);
}
