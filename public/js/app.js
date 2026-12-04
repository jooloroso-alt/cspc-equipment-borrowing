// app.js (browser) - small behaviours. No inline scripts, because the
// Content-Security-Policy only allows scripts loaded from our own files.

// 0. Mobile navigation: slide the sidebar in from the left, close it after a link tap.
const navToggle = document.querySelector('[data-nav-toggle]');
const nav = document.getElementById('app-sidebar');
const navScrim = document.querySelector('[data-nav-close]');
function setNav(open) {
  if (!nav || !navToggle) return;
  nav.classList.toggle('is-open', open);
  document.body.classList.toggle('nav-open', open);
  navToggle.setAttribute('aria-expanded', String(open));
  navToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  if (navScrim) navScrim.hidden = !open;
}
if (navToggle) navToggle.addEventListener('click', () => setNav(!nav.classList.contains('is-open')));
if (navScrim) navScrim.addEventListener('click', () => setNav(false));
if (nav) nav.addEventListener('click', (e) => {
  if (e.target.closest('a')) setNav(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNav(false); });
window.addEventListener('resize', () => { if (window.innerWidth > 760) setNav(false); });

// 1. Selects marked data-autosubmit submit their form when changed
document.querySelectorAll('[data-autosubmit]').forEach((el) =>
  el.addEventListener('change', () => el.form.submit()));

// 2. Forms marked data-confirm ask "Are you sure?" first
document.querySelectorAll('form[data-confirm]').forEach((form) =>
  form.addEventListener('submit', (e) => { if (!confirm(form.dataset.confirm)) e.preventDefault(); }));


// 3. Kebab (⋮) menus: open one, close the others
const closeMenus = () => document.querySelectorAll('.menu-list').forEach((m) => {
  m.hidden = true;
  const b = m.parentElement.querySelector('.kebab');
  if (b) b.setAttribute('aria-expanded', 'false');
});
document.querySelectorAll('.kebab').forEach((btn) =>
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const list = btn.parentElement.querySelector('.menu-list');
    const wasHidden = list.hidden;
    closeMenus();
    list.hidden = !wasHidden;
    btn.setAttribute('aria-expanded', String(wasHidden));
  }));
document.addEventListener('click', closeMenus);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

// 4. Full-screen button
document.querySelectorAll('[data-fullscreen]').forEach((btn) =>
  btn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  }));

// 5. Booking form: "Indefinite return" disables the return time
const indefinite = document.getElementById('indefinite');
const due = document.getElementById('due');
if (indefinite && due) {
  const sync = () => { due.disabled = indefinite.checked; };
  indefinite.addEventListener('change', sync);
  sync();
}

// 6. Calendar: click (or press Enter on) a day to fill the form with that date
const startInput = document.getElementById('start');
document.querySelectorAll('.cal-day[data-date]').forEach((cell) => {
  const pick = () => {
    if (!startInput || !due) return;
    startInput.value = cell.dataset.date + 'T09:00';
    due.value = cell.dataset.date + 'T17:00';
    document.getElementById('asset_id').focus();
  };
  cell.addEventListener('click', pick);
  cell.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
});

// 7. If the CSPC logo file is missing, hide the broken-image icon instead of showing it
document.querySelectorAll('img[data-fallback]').forEach((img) => {
  const hide = () => { img.hidden = true; };
  img.addEventListener('error', hide);
  if (img.complete && img.naturalWidth === 0) hide();
});


// 8. Booking form: the Quantity box can never go above the units that exist for the chosen asset
const assetSelect = document.getElementById('asset_id');
const qtyInput = document.getElementById('qty');
if (assetSelect && qtyInput) {
  const hint = document.getElementById('qty-hint');
  const sync = () => {
    const total = Number(assetSelect.selectedOptions[0] && assetSelect.selectedOptions[0].dataset.qty);
    if (total) {
      qtyInput.max = total;
      if (Number(qtyInput.value) > total) qtyInput.value = total;
      if (hint) hint.textContent = `Up to ${total} unit${total === 1 ? '' : 's'} (the office checks what is free for your dates).`;
    } else if (hint) hint.textContent = 'How many units do you need?';
  };
  assetSelect.addEventListener('change', sync);
  sync();
}


document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-password-toggle]').forEach(toggle => {
        toggle.addEventListener('click', () => {
            const passwordId = toggle.dataset.passwordToggle;
            const password = document.getElementById(passwordId);

            if (!password) return;

            const isHidden = password.type === 'password';

            password.type = isHidden ? 'text' : 'password';
            toggle.textContent = isHidden ? 'Hide' : 'Show';
        });
    });
});

// 9. Printable slip.
const printBtn = document.querySelector('[data-print]');
if (printBtn) printBtn.addEventListener('click', () => window.print());

// 11. Bulk selection toolbar on the reservations table.
const bulkForm = document.getElementById('bulk-form');
if (bulkForm) {
  const boxes = () => Array.from(document.querySelectorAll('input[name="ids"][form="bulk-form"]'));
  const count = bulkForm.querySelector('[data-bulk-count]');
  const checkAll = document.querySelector('[data-check-all]');
  const sync = () => {
    const selected = boxes().filter((b) => b.checked).length;
    if (count) count.textContent = `${selected} selected`;
    if (checkAll) checkAll.checked = boxes().length > 0 && selected === boxes().length;
  };
  boxes().forEach((b) => b.addEventListener('change', sync));
  if (checkAll) checkAll.addEventListener('change', () => {
    boxes().forEach((b) => { b.checked = checkAll.checked; });
    sync();
  });
  bulkForm.addEventListener('submit', (e) => {
    if (!boxes().some((b) => b.checked)) {
      e.preventDefault();
      alert('Select at least one reservation first.');
    }
  });
  sync();
}

// 10. Stop double-clicks from sending the same POST twice.
//     Registered after the confirm / bulk checks above, so a cancelled form is not left disabled.
document.querySelectorAll('form[method="post"]').forEach((form) => {
  form.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    if (form.dataset.submitting === '1') { e.preventDefault(); return; }
    form.dataset.submitting = '1';
    const btn = e.submitter || form.querySelector('button[type="submit"], button:not([type])');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-busy');
      if (!btn.dataset.originalText) btn.dataset.originalText = btn.textContent;
      btn.textContent = btn.dataset.busyText || 'Working…';
    }
  });
});

// 11. Booking form: show how many units are free for the chosen dates.
const availBox = document.getElementById('availability-preview');
if (availBox && assetSelect && startInput) {
  let timer = null;
  const check = () => {
    const assetId = assetSelect.value;
    const start = startInput.value;
    const dueInput = document.getElementById('due');
    const due = dueInput && !dueInput.disabled ? dueInput.value : '';
    if (!assetId || !start) { availBox.textContent = ''; return; }
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ asset_id: assetId, start, due });
        const res = await fetch('/api/availability?' + params.toString(), {
          headers: { 'Accept': 'application/json' }
        });
        const data = await res.json();
        if (!data.ok) { availBox.textContent = ''; return; }
        availBox.textContent = `${data.free} of ${data.usable} unit${data.usable === 1 ? '' : 's'} free for those dates.`;
        availBox.className = 'availability-preview ' + (data.free > 0 ? 'ok' : 'full');
      } catch (e) { availBox.textContent = ''; }
    }, 250);
  };
  [assetSelect, startInput, document.getElementById('due'), document.getElementById('indefinite')]
    .filter(Boolean).forEach((el) => el.addEventListener('change', check));
  check();
}
