'use strict';

// 📝 What the owner changed away from the lounge (on crft.live/owner, or in the lounge's cloud copy on crft's server), done here through crft Play's own routes, as the owner: the same checks and side effects as on this screen, and only if what it changes is still what
// the owner saw. The answer goes back in both languages.
module.exports = function ownerChanges({
  db,
  routes,
  twinKit,
  num,
  roundMoney,
  waNotify,
  arMoney,
  waWhen,
  afterChangeset,
}) {
  const no = (en, ar) => ({ ok: false, message_en: en, message_ar: ar });
  const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.0005;
  const flag = (v) => (Number(v) ? 1 : 0);

  function owner() {
    const u = db
      .prepare("SELECT id, name FROM users WHERE role = 'owner' AND active = 1 ORDER BY id LIMIT 1")
      .get();
    if (!u) throw new Error('This lounge has no owner account');
    return { ...u, name: u.name + ' (crft.live)', role: 'admin', owner: true, title: 'owner' };
  }
  async function run(method, p, body) {
    for (const r of routes) {
      const m = r.method === method && p.match(r.re);
      if (m)
        return await r.handler({
          params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])),
          query: {},
          body,
          user: owner(),
        });
    }
    throw new Error('no route for ' + p);
  }

  async function changeset(c, bases) {
    const r = await twinKit.applyHere(db, c, { bases, replay: (p, body) => run('POST', p, body) });
    if (r.ok) afterChangeset();
    waNotify(
      'important',
      `☁️ تغيير من النسخة السحابية — ${c.label_ar || 'تغيير'}${c.user_name ? ' (' + c.user_name + ')' : ''}\n${r.ok ? '✅ اتنفّذ على جهاز المحل' : '❌ ' + r.message_ar}\n${waWhen()}`
    );
    return r;
  }

  async function item(c, id) {
    const it = db.prepare('SELECT id, name, price, active FROM items WHERE id = ?').get(id);
    if (!it) return no('This item is no longer on the lounge PC', 'الصنف ده مبقاش موجود على جهاز المحل');
    const by = `\nبواسطة صاحب المكان · ${waWhen()}`;
    if (c.op === 'price') {
      const to = roundMoney(num(c.to, NaN));
      if (!(to > 0 && to < 1e7))
        return no('That price is not a number above zero', 'السعر ده مش رقم أكبر من صفر');
      if (!same(it.price, c.from))
        return no(
          `The price was changed on the lounge PC since (now ${it.price})`,
          `السعر اتغيّر على جهاز المحل بعد ما شفته (دلوقتي ${arMoney(it.price)})`
        );
      await run('PUT', `/api/items/${id}`, { price: to });
      waNotify(
        'important',
        `🌐 تغيير من crft.live — سعر ${it.name}: ${arMoney(it.price)} ← ${arMoney(to)}${by}`
      );
      return {
        ok: true,
        message_en: `${it.name}: ${it.price} → ${to}`,
        message_ar: `${it.name}: ${arMoney(it.price)} ← ${arMoney(to)}`,
      };
    }
    if (flag(c.from) !== it.active)
      return no(
        `It was already ${it.active ? 'on' : 'off'} the menu on the lounge PC`,
        `كان ${it.active ? 'ظاهر في' : 'متشال من'} المنيو على جهاز المحل أصلًا`
      );
    const to = flag(c.to);
    await run('PUT', `/api/items/${id}`, { active: !!to });
    waNotify('important', `🌐 تغيير من crft.live — ${it.name} ${to ? 'رجع للمنيو' : 'اتشال من المنيو'}${by}`);
    return {
      ok: true,
      message_en: `${it.name} is ${to ? 'back on' : 'off'} the menu`,
      message_ar: `${it.name} ${to ? 'رجع للمنيو' : 'اتشال من المنيو'}`,
    };
  }

  async function staff(c, id) {
    const u = db.prepare('SELECT id, name, role, active FROM users WHERE id = ?').get(id);
    if (!u) return no('This person is no longer on the lounge PC', 'الشخص ده مبقاش موجود على جهاز المحل');
    if (u.role === 'owner')
      return no(
        'An owner account is changed on the lounge PC only',
        'حساب صاحب المكان بيتغيّر من جهاز المحل بس'
      );
    if (flag(c.from) !== u.active)
      return no(
        `${u.name} was already ${u.active ? 'on' : 'off'} on the lounge PC`,
        `${u.name} كان ${u.active ? 'شغال' : 'متوقف'} على جهاز المحل أصلًا`
      );
    const to = flag(c.to);
    await run('PUT', `/api/users/${id}`, { active: !!to });
    waNotify(
      'important',
      `🌐 تغيير من crft.live — حساب ${u.name} ${to ? 'اتفعّل' : 'اتوقف (واتقفلت جلساته)'}\nبواسطة صاحب المكان · ${waWhen()}`
    );
    return {
      ok: true,
      message_en: `${u.name} can ${to ? 'sign in again' : 'no longer sign in'}`,
      message_ar: to ? `${u.name} يقدر يدخل تاني` : `${u.name} مبقاش يقدر يدخل`,
    };
  }

  return async function apply(c, bases) {
    if (!c || typeof c !== 'object') return no('This change could not be read', 'التغيير ده مش مقروء');
    if (c.op === 'changeset') return changeset(c, bases);
    if (c.op === 'price' || c.op === 'item_active') return item(c, Number(c.id));
    if (c.op === 'staff_active') return staff(c, Number(c.id));
    return no(
      'This kind of change needs a newer crft Play on the lounge PC',
      'النوع ده من التغييرات محتاج نسخة أحدث من البرنامج على جهاز المحل'
    );
  };
};
