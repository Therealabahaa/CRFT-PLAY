'use strict';

module.exports = function monthly({
  db,
  tx,
  attendanceDetails,
  utcMs,
  MAX_SHIFT_HOURS,
  roundMoney,
  round2,
  cafe,
  PAY_ADD,
  PAY_DED,
  HttpError,
  messageText,
  tabOwed,
  staffTab,
  tabRules,
  tabGroup,
  tabDrinks,
  paidSoFar,
  arMoney,
  waNotify,
  waWhen,
  broadcast,
  num,
  str,
}) {
  // the minutes Payroll pays for one person in one month (by the day they clocked in)
  function attMonth(uid, month) {
    const rows = db
      .prepare(
        `SELECT * FROM attendance WHERE user_id = ? AND strftime('%Y-%m', clock_in, 'localtime') = ? ORDER BY clock_in`
      )
      .all(uid, month)
      .map(attendanceDetails);
    return { rows, minutes: rows.reduce((t, a) => t + a.minutes, 0), capped: rows.some((a) => a.capped) };
  }

  const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));

  function payShifts(uid, month) {
    const now = Date.now();
    return db
      .prepare(
        `SELECT s.id, s.opened_at, s.closed_at, s.difference,
      (SELECT COALESCE(SUM(o.paid_total), 0) FROM orders o WHERE o.shift_id = s.id AND o.payment_status = 'paid') AS sales
    FROM shifts s WHERE s.user_id = ? AND strftime('%Y-%m', s.opened_at, 'localtime') = ? ORDER BY s.id`
      )
      .all(uid, month)
      .map((s) => {
        const raw = Math.max(0, ((s.closed_at ? utcMs(s.closed_at) : now) - utcMs(s.opened_at)) / 60000),
          capped = raw > MAX_SHIFT_HOURS * 60;
        return {
          ...s,
          sales: roundMoney(s.sales),
          minutes: Math.round(Math.min(raw, MAX_SHIFT_HOURS * 60)),
          capped,
          open: !s.closed_at,
        };
      });
  }
  function payCompute(u, month) {
    const p = db.prepare('SELECT * FROM payroll_profiles WHERE user_id = ?').get(u.id) || {
      pay_type: 'monthly',
      rate: 0,
      allowance: 0,
      insurance: 0,
    };
    const shifts = payShifts(u.id, month),
      att = attMonth(u.id, month),
      fromAtt = att.rows.length > 0;
    const minutes = fromAtt ? att.minutes : shifts.reduce((a, s) => a + s.minutes, 0),
      hours = round2(minutes / 60);
    const items = db
      .prepare(
        'SELECT id, kind, label, amount, on_date FROM payroll_items WHERE user_id = ? AND month = ? ORDER BY on_date, id'
      )
      .all(u.id, month);
    const sum = (set) => roundMoney(items.filter((i) => i.kind in set).reduce((a, i) => a + i.amount, 0));
    const late_minutes = att.rows.reduce((n, a) => n + a.late_minutes, 0);
    const late_deduction = roundMoney(att.rows.reduce((n, a) => n + a.late_deduction, 0));
    const overtime_minutes = att.rows.reduce((n, a) => n + a.overtime_minutes, 0);
    const overtime_pay = roundMoney(att.rows.reduce((n, a) => n + a.overtime_pay, 0));
    const regular_minutes = minutes - overtime_minutes;
    const base =
      p.pay_type === 'hourly'
        ? roundMoney(att.rows.some((a) => a.ends) ? (regular_minutes * p.rate) / 60 : hours * p.rate)
        : roundMoney(p.rate);
    const captain_pay = cafe.commission(u.id, month);
    const additions = roundMoney(sum(PAY_ADD) + overtime_pay + captain_pay),
      deductions = roundMoney(sum(PAY_DED) + late_deduction);
    const closed = shifts.filter((s) => !s.open);
    return {
      id: u.id,
      name: u.name,
      role: u.role,
      active: !!u.active,
      pay_type: p.pay_type,
      rate: p.rate,
      allowance: p.allowance,
      insurance: p.insurance,
      shifts: shifts.length,
      minutes,
      hours,
      sales: roundMoney(shifts.reduce((a, s) => a + s.sales, 0)),
      cash_short: roundMoney(closed.reduce((a, s) => a + Math.max(0, -(s.difference || 0)), 0)),
      short_shifts: closed.filter((s) => (s.difference || 0) < 0).length,
      open_shift: shifts.some((s) => s.open),
      capped: fromAtt ? att.capped : shifts.some((s) => s.capped),
      hours_from: fromAtt ? 'attendance' : 'shifts',
      att_list: att.rows,
      base,
      additions,
      deductions,
      ...(captain_pay ? { captain_pay } : {}),
      late_minutes,
      late_deduction,
      regular_minutes,
      overtime_minutes,
      overtime_pay,
      items,
      gross: roundMoney(base + p.allowance + additions),
      net: roundMoney(base + p.allowance + additions - p.insurance - deductions),
      shift_list: shifts,
    };
  }
  function payFor(u, month) {
    const pay = payrollRecord(u, month);
    // Use the same source as paid minutes, including the frozen entries on old payslips.
    const entries = pay.hours_from === 'attendance' ? pay.att_list : pay.shift_list;
    const worked = entries?.filter((a) => a.minutes > 0);
    pay.work_shifts = worked?.length ?? null;
    pay.work_days = worked
      ? new Set(worked.map((a) => new Date(utcMs(a.clock_in || a.opened_at)).toLocaleDateString('sv'))).size
      : null;
    return pay;
  }
  function payrollRecord(u, month) {
    // the frozen figures of a paid month, otherwise the live ones
    const run = db.prepare('SELECT * FROM payroll_runs WHERE user_id = ? AND month = ?').get(u.id, month);
    if (!run) return { ...payCompute(u, month), paid: null };
    return {
      ...JSON.parse(run.snapshot),
      name: u.name,
      role: u.role,
      active: !!u.active,
      paid: { at: run.paid_at, method: run.method, net: run.net },
    };
  }
  function payUsers(month) {
    // active staff, plus anyone who worked or was paid that month
    return db
      .prepare(
        `SELECT id, name, role, active FROM users WHERE active = 1
    OR id IN (SELECT captain_id FROM orders o JOIN captain_rates c ON c.order_id=o.id WHERE strftime('%Y-%m',o.paid_at,'localtime')=? AND o.payment_status='paid')
    OR id IN (SELECT user_id FROM attendance WHERE strftime('%Y-%m', clock_in, 'localtime') = ?)
    OR id IN (SELECT user_id FROM shifts WHERE strftime('%Y-%m', opened_at, 'localtime') = ?) OR id IN (SELECT user_id FROM payroll_runs WHERE month = ?) ORDER BY name`
      )
      .all(month, month, month, month);
  }

  const payOpen = (uid, month) => {
    if (db.prepare('SELECT 1 FROM payroll_runs WHERE user_id = ? AND month = ?').get(uid, month))
      throw new HttpError(400, messageText('This month is already paid — reopen it first to change it'));
  };

  function monthlyPayroll({ query }) {
    const month = isMonth(query.month) ? query.month : new Date().toLocaleDateString('sv').slice(0, 7);
    const rows = payUsers(month).map((u) => {
      const r = payFor(u, month);
      delete r.shift_list;
      delete r.att_list;
      if (!r.paid) r.tab_owed = tabOwed(u.id);
      return r;
    });
    const t = (k) => roundMoney(rows.reduce((a, r) => a + (r[k] || 0), 0));
    return {
      month,
      employees: rows,
      kinds: { add: PAY_ADD, ded: PAY_DED },
      totals: {
        net: t('net'),
        gross: t('gross'),
        hours: round2(rows.reduce((sum, row) => sum + row.hours, 0)),
        additions: t('additions'),
        deductions: roundMoney(t('deductions') + rows.reduce((a, r) => a + (r.insurance || 0), 0)),
        unpaid: rows.filter((r) => !r.paid).length,
        paid_net: roundMoney(rows.filter((r) => r.paid).reduce((a, r) => a + r.net, 0)),
      },
    };
  }

  function payrollDetail({ query }) {
    const u = db.prepare('SELECT id, name, role, active FROM users WHERE id = ?').get(Number(query.user_id));
    if (!u || !isMonth(query.month)) throw new HttpError(400, messageText('Choose a person and a month'));
    const r = payFor(u, query.month),
      tab = r.paid ? null : staffTab(u.id);
    return {
      ...r,
      tab: tab ? { id: tab.id, pricing: tabRules()[tabGroup(u.role)], drinks: tabDrinks(tab.id) } : null,
      kinds: { add: PAY_ADD, ded: PAY_DED },
    };
  }

  // Settle at the recorded tab price. The payroll operator cannot override the owner's rule.
  function settleStaffTab({ body, user }) {
    const u = db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(Number(body.user_id));
    if (!u || !isMonth(body.month)) throw new HttpError(400, messageText('Choose a person and a month'));
    const ids = [
      ...new Set((Array.isArray(body.order_ids) ? body.order_ids : []).map(Number).filter(Number.isInteger)),
    ];
    if (!ids.length) throw new HttpError(400, messageText('Choose the drinks to take off the pay'));
    const rule = tabRules()[tabGroup(u.role)],
      atCost = rule.mode === 'cost',
      pct = rule.pct;
    const out = tx(() => {
      payOpen(u.id, body.month);
      const tab = staffTab(u.id);
      if (!tab) throw new HttpError(400, messageText`${u.name} has no tab`);
      const open = new Map(tabDrinks(tab.id).map((o) => [o.id, o]));
      const rows = ids.map((id) => {
        const o = open.get(id);
        if (!o)
          throw new HttpError(400, messageText`That drink is no longer open on ${u.name}'s tab — reload`);
        return o;
      });
      for (const o of rows)
        if (paidSoFar(o.id) > 0)
          throw new HttpError(
            400,
            messageText`Part of #${o.number} is already paid — settle the rest on the Tabs screen`
          );
      const charge = (o) => o.charge;
      const amount = roundMoney(rows.reduce((s, o) => s + charge(o), 0)),
        full = roundMoney(rows.reduce((s, o) => s + o.total, 0));
      const label = `${rows.length} drink${rows.length > 1 ? 's' : ''} on tab (${arMoney(full)}) — ${atCost ? 'at cost' : pct ? pct + '% off' : 'full price'}`;
      const today = new Date().toLocaleDateString('sv'),
        when = today.slice(0, 7) === body.month ? today : body.month + '-01';
      const itemId = Number(
        db
          .prepare(
            'INSERT INTO payroll_items(user_id, month, kind, label, amount, created_by, on_date) VALUES (?,?,?,?,?,?,?)'
          )
          .run(u.id, body.month, 'tab', label.slice(0, 80), amount, user.id, when).lastInsertRowid
      );
      const upd =
        db.prepare(`UPDATE orders SET payment_status = 'paid', payment_method = 'payroll', loyalty_discount = ?, paid_total = ?, tip = 0, tendered = ?, change_given = 0,
      paid_at = datetime('now'), cashier_id = ?, payroll_item_id = ? WHERE id = ?`);
      for (const o of rows) {
        const c = charge(o);
        upd.run(0, c, c, user.id, itemId, o.id);
      }
      return { amount, full, count: rows.length };
    });
    waNotify(
      'important',
      `🧾 حساب ${u.name} اتخصم من مرتبه — ${arMoney(out.amount)} عن ${out.count} مشروب (سعر المنيو ${arMoney(out.full)}${atCost ? '، بسعر التكلفة' : pct ? `، خصم ${pct}%` : ''})\nمرتبات ${body.month} · بواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('orders');
    return out;
  }

  // Read the current profile even if the selected month's payslip is frozen.
  function payrollProfile({ params }) {
    const profile = db
      .prepare(
        `SELECT u.name, COALESCE(p.pay_type,'monthly') pay_type,
    COALESCE(p.rate,0) rate, COALESCE(p.allowance,0) allowance, COALESCE(p.insurance,0) insurance
    FROM users u LEFT JOIN payroll_profiles p ON p.user_id=u.id WHERE u.id=?`
      )
      .get(Number(params.id));
    if (!profile) throw new HttpError(404, messageText('Choose who'));
    return profile;
  }

  function savePayrollProfile({ params, body }) {
    const u = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(params.id));
    if (!u) throw new HttpError(404, messageText('Not found'));
    const money = (v, name) => {
      const n = num(v, 0);
      if (!(n >= 0 && n <= 1e7)) throw new HttpError(400, messageText`${name} must be a number from 0 up`);
      return roundMoney(n);
    };
    db.prepare(
      `INSERT INTO payroll_profiles(user_id, pay_type, rate, allowance, insurance) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET pay_type = excluded.pay_type, rate = excluded.rate, allowance = excluded.allowance, insurance = excluded.insurance`
    ).run(
      u.id,
      body.pay_type === 'hourly' ? 'hourly' : 'monthly',
      money(body.rate, 'Pay'),
      money(body.allowance, 'Allowance'),
      money(body.insurance, 'Insurance')
    );
    return { ok: true };
  }

  function addPayrollItem({ body, user }) {
    const uid = Number(body.user_id),
      kind = String(body.kind || '');
    // an advance (سلفة) is recorded on the day it was taken and comes off the pay of THAT month
    const onDate = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : null;
    if (onDate && !isMonth(onDate.slice(0, 7)))
      throw new HttpError(400, messageText('That date is not valid'));
    const month = onDate ? onDate.slice(0, 7) : body.month;
    body = { ...body, month };
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid) || !isMonth(body.month))
      throw new HttpError(400, messageText('Choose a person and a month'));
    if ((!(kind in PAY_ADD) && !(kind in PAY_DED)) || kind === 'tab')
      throw new HttpError(400, messageText('Choose what this is'));
    const amount = roundMoney(num(body.amount));
    if (!(amount > 0 && amount <= 1e7)) throw new HttpError(400, messageText('Enter an amount above 0'));
    payOpen(uid, body.month);
    const today = new Date().toLocaleDateString('sv'),
      when = onDate || (today.slice(0, 7) === body.month ? today : body.month + '-01');
    const id = Number(
      db
        .prepare(
          'INSERT INTO payroll_items(user_id, month, kind, label, amount, created_by, on_date) VALUES (?,?,?,?,?,?,?)'
        )
        .run(uid, body.month, kind, str(body.label, 80), amount, user.id, when).lastInsertRowid
    );
    if (kind === 'advance')
      waNotify(
        'important',
        `💸 سلفة — ${db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name}: ${arMoney(amount)}\nبتاريخ ${when}${str(body.label, 80) ? ' · ' + str(body.label, 80) : ''}\nسجّلها ${user.name} · ${waWhen()}`
      );
    return { id };
  }

  function removePayrollItem({ params }) {
    const it = db.prepare('SELECT * FROM payroll_items WHERE id = ?').get(Number(params.id));
    if (!it) throw new HttpError(404, messageText('Not found'));
    payOpen(it.user_id, it.month);
    tx(() => {
      // drinks that were taken off the pay go back on the tab, unpaid (0 = never auto-deducted again)
      db.prepare(
        `UPDATE orders SET payment_status = 'unpaid', payment_method = NULL, loyalty_discount = 0, paid_total = 0, tendered = 0, change_given = 0,
      paid_at = NULL, cashier_id = NULL, payroll_item_id = 0 WHERE payroll_item_id = ?`
      ).run(it.id);
      db.prepare('DELETE FROM payroll_items WHERE id = ?').run(it.id);
    });
    if (it.kind === 'tab') broadcast('orders');
    return { ok: true };
  }

  function payMonth({ body, user }) {
    const u = db.prepare('SELECT id, name, role, active FROM users WHERE id = ?').get(Number(body.user_id));
    if (!u || !isMonth(body.month)) throw new HttpError(400, messageText('Choose a person and a month'));
    const method = ['cash', 'transfer'].includes(body.method) ? body.method : 'cash';
    return tx(() => {
      payOpen(u.id, body.month);
      const c = payCompute(u, body.month);
      if (c.att_list.some((a) => a.open && a.ends))
        throw new HttpError(400, messageText('Clock out before paying so overtime can be calculated'));
      if (c.open_shift)
        throw new HttpError(
          400,
          messageText`${u.name}'s shift is still open — end it before paying the month`
        );
      if (c.net < 0)
        throw new HttpError(400, messageText('The net pay is below zero — reduce the deductions first'));
      let exp = null;
      if (c.net > 0)
        exp = Number(
          db
            .prepare(
              'INSERT INTO expenses(date, category, amount, note, user_id, payroll_id, method, recorded_name) VALUES (?,?,?,?,?,?,?,?)'
            )
            .run(
              new Date().toLocaleDateString('sv'),
              'Salaries',
              c.net,
              `Salary — ${u.name} — ${body.month}`,
              user.id,
              u.id,
              method === 'transfer' ? 'bank' : 'cash',
              user.name
            ).lastInsertRowid
        );
      db.prepare(
        'INSERT INTO payroll_runs(user_id, month, method, net, snapshot, expense_id, paid_by) VALUES (?,?,?,?,?,?,?)'
      ).run(u.id, body.month, method, c.net, JSON.stringify(c), exp, user.id);
      waNotify(
        'important',
        `💼 تم صرف المرتب — ${u.name} (${body.month})\nالصافي ${arMoney(c.net)} ${method === 'transfer' ? 'تحويل' : 'كاش'}\nالساعات ${Math.floor(c.minutes / 60)} س ${String(c.minutes % 60).padStart(2, '0')} د · الأساسي ${arMoney(c.base)}${c.additions + c.allowance ? ' · إضافات ' + arMoney(c.additions + c.allowance) : ''}${c.deductions + c.insurance ? ' · خصومات ' + arMoney(c.deductions + c.insurance) : ''}\nبواسطة ${user.name} · ${waWhen()}`
      );
      return { ok: true, net: c.net };
    });
  }

  function reopenPayroll({ body }) {
    const run = db
      .prepare('SELECT * FROM payroll_runs WHERE user_id = ? AND month = ?')
      .get(Number(body.user_id), String(body.month || ''));
    if (!run) throw new HttpError(404, messageText('This month is not paid'));
    tx(() => {
      if (run.expense_id) db.prepare('DELETE FROM expenses WHERE id = ?').run(run.expense_id);
      db.prepare('DELETE FROM payroll_runs WHERE user_id = ? AND month = ?').run(run.user_id, run.month);
    });
    return { ok: true };
  }

  return {
    monthlyPayroll,
    payrollDetail,
    settleStaffTab,
    payrollProfile,
    savePayrollProfile,
    addPayrollItem,
    removePayrollItem,
    payMonth,
    reopenPayroll,
  };
};
