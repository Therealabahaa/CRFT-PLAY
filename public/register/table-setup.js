'use strict';

// Management of dining tables.
// manager: add, rename and remove tables (also opened from Settings → Sales → Tables)
async function tablesSetupModal() {
  const m = modal({
    wide: true,
    title: tr('🍽 Set up tables'),
    body: '<div id="ts-body"><div class="empty">…</div></div>',
    footer: ui('<button class="btn" data-close>Done</button>'),
  });
  const draw = async () => {
    const list = await api('/api/tables');
    $('#ts-body', m.el).innerHTML = ui`${
      list.length
        ? `<div class="tbl-wrap"><table><thead><tr><th>${tr('Name')}</th><th style="width:110px">${tr('Seats')}</th><th></th></tr></thead><tbody>
      ${list
        .map(
          (
            t
          ) => `<tr data-id="${t.id}"><td><input name="n" maxlength="40" value="${esc(t.name)}"></td><td><input name="s" type="number" min="1" max="99" value="${t.seats}"></td>
        <td class="right nowrap"><button class="btn small" data-save="${t.id}">${tr('Save')}</button> <button class="btn small danger" data-del="${t.id}" title="${tr('Remove')}">×</button></td></tr>`
        )
        .join('')}</tbody></table></div>`
        : ui(
            '<p class="muted" style="margin-top:0">No tables yet. Add them one by one, or several at once.</p>'
          )
    }
      <div class="row wrap" style="margin-top:14px;gap:8px;align-items:flex-end">
        <div class="field" style="margin:0"><label>New table</label><input name="new" maxlength="40" placeholder="e.g. Window 1"></div><button class="btn primary" id="ts-add">＋ Add</button>
        <span class="grow"></span>
        <div class="field" style="margin:0;max-width:110px"><label>How many</label><input name="count" type="number" min="1" max="60" value="10"></div><button class="btn" id="ts-bulk">＋ Add Table 1 … N</button></div>`;
  };
  await draw();
  const changed = async () => {
    await draw();
    await loadTables();
    views.tables.refresh();
  };
  m.el.addEventListener(
    'click',
    safe(async (e) => {
      if (e.target.id === 'ts-add') {
        await api('/api/tables', 'POST', { name: val(m.el, 'new') });
        toast(tr('Saved'));
        return changed();
      }
      if (e.target.id === 'ts-bulk') {
        const r = await api('/api/tables/bulk', 'POST', { count: val(m.el, 'count'), prefix: tr('Table') });
        toast(r.added ? ui`${r.added} tables added` : tr('Those tables are already there'));
        return changed();
      }
      const sv = e.target.closest('[data-save]');
      if (sv) {
        const rowEl = sv.closest('tr');
        await api('/api/tables/' + sv.dataset.save, 'PUT', {
          name: rowEl.querySelector('[name=n]').value,
          seats: rowEl.querySelector('[name=s]').value,
        });
        toast(tr('Saved'));
        return changed();
      }
      const del = e.target.closest('[data-del]');
      if (del && (await confirmBox(tr('Remove this table? Old sales keep its name.'), tr('Remove')))) {
        await api('/api/tables/' + del.dataset.del, 'DELETE');
        toast(tr('Table removed'));
        return changed();
      }
    })
  );
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.name === 'new') $('#ts-add', m.el).click();
  });
}
