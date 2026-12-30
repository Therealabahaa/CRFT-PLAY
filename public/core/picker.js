'use strict';

// A box that chooses one of a list, by scrolling or by searching: the supplier of a delivery. What is typed only
// searches; the last row makes a new one.
const Picker = (() => {
  const plain = (s) => String(s).trim().toLowerCase();
  const html = (id, name) =>
    `<div class="combo pick-box"><input id="${id}" name="${name}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" autocomplete="off" maxlength="80" placeholder="${loungeUI.t('🔍 Choose or search…', '🔍 اختار أو ابحث…')}"><div class="combo-list hidden" id="${id}-list" role="listbox"></div></div>`;

  // list: [{ id, name, active, … }]; value: the one that is chosen already.
  // words(x): what a search looks in. side(x): the small text at the end of a row. none, missing: what to say with nobody there, or nobody found.
  // add: { label(typed), make(typed, done) }, the last row (label '' = no such row now); done(x) puts the new one in the list and chooses it.
  // changed(x): told whenever somebody else is chosen, null = nobody. → { get, start }
  function bind(
    root,
    id,
    { list, value, words = (x) => x.name, side = () => '', none, missing, add, changed }
  ) {
    const input = $('#' + id, root),
      box = $(`#${id}-list`, root);
    let chosen = value || null,
      at = 0;
    const name = () => chosen?.name || '';
    const set = (x) => {
      const other = x !== chosen;
      chosen = x;
      input.value = name();
      if (other) changed?.(x);
    };
    input.value = name();
    const open = () => !box.classList.contains('hidden');
    // next to its box for as long as it is open: the window may still be moving, be scrolled or make room for the phone's keyboard
    const place = () => {
      if (!input.isConnected || !open()) return;
      const r = input.getBoundingClientRect(),
        under = innerHeight - r.bottom,
        up = under < 220 && r.top > under;
      Object.assign(box.style, {
        position: 'fixed',
        left: r.left + 'px',
        width: r.width + 'px',
        top: up ? 'auto' : r.bottom + 2 + 'px',
        bottom: up ? innerHeight - r.top + 2 + 'px' : 'auto',
        maxHeight: Math.max(120, Math.min(260, (up ? r.top : under) - 12)) + 'px',
      });
      requestAnimationFrame(place);
    };
    const rows = () => $$('.combo-it[role=option]', box);
    const mark = (n) => {
      const all = rows();
      at = Math.min(all.length - 1, n); // below 0 = none: Enter chooses nobody by accident
      all.forEach((x, i) => {
        x.classList.toggle('on', i === at);
        x.setAttribute('aria-selected', String(i === at));
      });
      if (all[at]) input.setAttribute('aria-activedescendant', all[at].id);
      else input.removeAttribute('aria-activedescendant');
      all[at]?.scrollIntoView({ block: 'nearest' });
    };
    const draw = () => {
      const typed = input.value.trim(),
        q = typed === name() ? '' : plain(typed), // opened again with one chosen: everyone is shown
        hits = list.filter((x) => (x.active || x === chosen) && (!q || plain(words(x)).includes(q))),
        fresh = q && list.some((x) => plain(x.name) === q) ? '' : add?.label(q && typed) || '';
      box.innerHTML = `${hits
        .map(
          (x, i) =>
            `<div class="combo-it" role="option" id="${id}-o${i}" data-pick="${i}"><b dir="auto">${esc(x.name)}</b><small class="muted nowrap">${side(x)}</small></div>`
        )
        .join(
          ''
        )}${hits.length ? '' : `<div class="combo-it muted" aria-live="polite">${q ? missing : none}</div>`}${fresh ? `<div class="combo-it pick-new" role="option" id="${id}-new">＋ ${fresh}</div>` : ''}`;
      box.hits = hits;
      if (!open()) {
        box.classList.remove('hidden');
        input.setAttribute('aria-expanded', 'true');
        place();
      }
      mark(q ? 0 : hits.indexOf(chosen));
    };
    const shut = () => {
      box.classList.add('hidden');
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };
    // left without choosing: the box shows who is really chosen; emptied = nobody
    const settle = () => {
      set(input.value.trim() ? chosen : null);
      shut();
    };
    const choose = (x) => {
      set(x);
      shut();
    };
    const take = (row) => {
      if (!row) return;
      if (row.dataset.pick) return choose(box.hits[row.dataset.pick]);
      const typed = input.value.trim(),
        before = name();
      settle();
      add.make(typed === before ? '' : typed, (x) => {
        list.push(x);
        choose(x);
      });
    };
    input.onclick = () => {
      if (open()) return;
      input.select();
      draw();
    };
    input.oninput = draw;
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (open()) mark(Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
        else draw();
      } else if (e.key === 'Enter' && open()) {
        e.preventDefault();
        e.stopPropagation();
        take(rows()[at]);
      } else if (e.key === 'Escape' && open()) {
        e.stopPropagation(); // only the list closes, not the window it is in
        settle();
      }
    };
    input.onblur = settle;
    box.onmousedown = (e) => e.preventDefault(); // the box keeps the focus while the list is scrolled or pressed
    box.onclick = (e) => take(e.target.closest('[role=option]'));
    // it closes when something else is pressed (on a touch screen the box may not have the focus)
    const outside = (e) => {
      if (!input.isConnected) document.removeEventListener('pointerdown', outside, true);
      else if (open() && !input.parentElement.contains(e.target)) settle();
    };
    document.addEventListener('pointerdown', outside, true);
    return {
      get: () => {
        if (plain(input.value) !== plain(name())) settle(); // typed and not chosen
        return chosen;
      },
      // the question matters now: nobody is chosen yet, so the list is shown
      start() {
        if (chosen) return;
        if (!TOUCH()) input.focus({ preventScroll: true });
        input.scrollIntoView({ block: 'center' }); // room for the list under it
        draw();
      },
    };
  }
  return { html, bind };
})();
