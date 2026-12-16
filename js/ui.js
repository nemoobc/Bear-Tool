// ═══════════════════════════════════════════════════════════════
// Bear Tool — ui.js
// Render helpers: modal (a11y: focus trap, Escape, restore focus),
// toast, spinner (unified helper + countdown), confirm dialogs,
// escaping, button loading state, animated counter.
// Original implementation — no copying.
// ═══════════════════════════════════════════════════════════════

import { explainError } from './errors.js';
import { get } from './state.js';

export function $(sel) { return document.querySelector(sel); }
export function $all(sel) { return document.querySelectorAll(sel); }

// ── XSS guard: escape any string before it enters innerHTML ──
// One capital letter at the front. The network modal had a "MAINNET" section
// header sitting directly above row badges reading "mainnet", so the same word
// appeared in two cases inside one dialog. Values stay lower-case in the data
// ("mainnet"/"testnet"); this is display-only and is never written back.
export function titleCase(s) {
  const t = String(s ?? '');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// A deterministic tile-mark for a dApp with no real logo: gradient tile +
// first letter, so a card is never bare text or a hollow emoji. Injected with
// the category colour inline (--mk) and used by the discovery grid (.dapp-icon)
// and the browser home cards (.dbr-card-ic).
export function dappMark(name, color, size = 40) {
  const letter = ((name || '?').trim().charAt(0) || '?').toUpperCase();
  const px = Math.max(16, Math.round(size * 0.52));
  return `<span class="dapp-mark" style="--mk:${escapeHtml(color || '#94A3B8')};width:${size}px;height:${size}px;font-size:${px}px" aria-hidden="true">${escapeHtml(letter)}</span>`;
}

// Real dApp logo, layered ON TOP of the tile-mark (dappMark above), which stays
// as the always-renders fallback underneath. The image comes from the SITE'S
// OWN HOST — its apple-touch-icon (usually 180px, crisp at the card size) with
// favicon.ico as a second try. Deliberately NOT an icon CDN: a third-party
// favicon proxy would learn which dApps a wallet user browsed, which is exactly
// the metadata a self-custody app must not leak. Loaded remotely because a
// bundled mark is a drawing, not the project's actual logo — the user asked for
// the real thing. On the second failure the <img> removes itself and the
// tile-mark the caller rendered behind it is what stays, so the card is never
// broken; `#dappGrid` cards therefore always paint something.
export function dappLogo(url) {
  let host = '';
  try { host = new URL(String(url || '')).hostname; } catch { return ''; }
  if (!host) return '';
  const h = escapeHtml(host);
  // Two chances, then hide — never remove. A removed <img> left the card
  // without ANY logo node, so the structural E2E gate ("every card carries a
  // logo <img>") failed on whichever icon host refused twice that run
  // (emulator run 38125240270: cards/img = 18/17). Hiding keeps the DOM
  // stable and looks identical: the tile-mark sits behind the overlay.
  return `<img class="dapp-logo-img" alt="" aria-hidden="true" loading="lazy" decoding="async" referrerpolicy="no-referrer" `
    + `src="https://${h}/apple-touch-icon.png" data-logo-fb="https://${h}/favicon.ico" `
    + `onerror="if(this.dataset.logoFb){this.src=this.dataset.logoFb;delete this.dataset.logoFb;}else{this.style.display='none';}">`;
}

// ── toast ──
// Three, then the oldest leaves. Chosen from the screenshot rather than taste: at
// six, the stack covered the whole screen on a 360px phone.
const MAX_TOASTS = 3;
const TOAST_MS = 3500;

export function toast(msg, type = 'info') {
  const wrap = $('#toast-wrap');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  // Errors pass through the translator on the way out, here rather than at each of
  // the 110 places that raise one. The alternative was a template string per call
  // site, which is how the same raw revert reached the user in six different
  // shapes. The translator is idempotent, so a message that is already a sentence
  // is left exactly as written — "Enter amount to swap" still arrives as itself.
  el.textContent = type === 'error' ? explainError(msg) : String(msg ?? '');

  // A repeated message REFRESHES the one already showing instead of stacking a
  // second copy. Toggling a switch twice in three seconds said "Testnets hidden"
  // and "Testnets hidden" in two identical cards, which reads like two events
  // happened when one did.
  // Both reads below are guarded. In the app the wrapper is a real element with
  // children, but #toast-wrap is reachable through a stub in a couple of dozen
  // tests that only model appendChild — and a cap that throws where it used to
  // work is worse than a cap that does nothing.
  const last = wrap.lastElementChild;
  if (last && last.dataset && last.dataset.toastText === el.textContent) {
    restartToast(last);
    return;
  }

  wrap.appendChild(el);
  el.dataset.toastText = el.textContent;
  // Cap the stack. Six notices stacked upward covered the entire Settings screen
  // on a phone — the emulator screenshot 43/44 shows the screen with only its
  // top and bottom bars visible. Notifications exist to be read while something
  // else is on screen; when they ARE the screen, they are in the way. Oldest
  // goes first: the newest one is the reason the user is looking.
  if (Array.isArray(wrap.children)) {
    while (wrap.children.length > MAX_TOASTS && wrap.firstElementChild) {
      wrap.firstElementChild.remove();
    }
  }

  restartToast(el);
}

// Restart an existing toast's disappearance. Re-arming the timer on a repeat is
// what makes "Testnets hidden" stay up for the moment the switch came back on.
function restartToast(el) {
  clearTimeout(el._toastTimer);
  clearTimeout(el._toastFade);
  el._toastTimer = setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s';
    el._toastFade = setTimeout(() => el.remove(), 300);
  }, TOAST_MS);
}

// ── modal (a11y: aria-labelledby, focus trap, Escape, restore focus) ──
let lastFocused = null;
// Whether THIS open sheet may be dismissed by backdrop / Escape. One modal
// at a time, so a single flag is the truth. The lock sheet flips it off —
// closing that sheet with a stray click dropped a locked user onto the shell.
let currentDismissible = true;
// Set by the dialogs that are really a promise in disguise (confirmTx,
// promptPassword). closeModal() invokes it so every exit path — buttons, ✕,
// backdrop, Escape — resolves the awaiting caller instead of stranding it.
let onClose = null;

// A queue, not a mutex. confirmTx awaits totalPriceRow() (up to an 8s gas
// estimate) BEFORE it paints anything, so two requests arriving together always
// interleave: A suspends, B suspends, A paints, B then rewrites the sheet —
// detaching A's buttons and overwriting the single onClose slot. A's promise then
// has no way to settle — a dApp doing Promise.all([sign(x), sign(y)]) hangs on
// x for ever, and one security prompt vanishes with no trace and no user ever
// asked. That is ordinary dApp code, not an edge case.
//
// Queueing instead: the second request waits for the first to be answered. Both
// get shown, in order, and neither can silently destroy the other.
let modalQueue = [];
let modalBusy = false;

function getFocusable(box) {
  if (!box) return [];
  return [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(el => el.offsetParent !== null && !el.classList.contains('modal-close'));
}

// A wallet modal renders in THIS webview. The native dApp browser, when open,
// is a sibling native view drawn OVER it (BearDappBrowserPlugin stacks its
// WebView on the activity root), so a modal opened while a dApp is browsing
// sits underneath: invisible and unclickable. Whoever knows how to move that
// browser aside registers here — native-dapp.js does exactly that, and ui.js
// stays bridge-free (inert on the plain web build, where there is no overlay).
// STATE, not a counter: openModal fires again while a sheet is already up (the
// WC pair sheet hands off to the unlock prompt), and a counter would drift and
// leave the browser hidden for good.
let modalVisibilityHook = null;
export function setModalVisibilityHook(fn) {
  modalVisibilityHook = typeof fn === 'function' ? fn : null;
}
function notifyModalVisibility(open) {
  // A visibility hint must never be the reason a modal fails to open or close.
  try { modalVisibilityHook?.(open); } catch { /* hook is best-effort */ }
}

export function openModal(html, { fullscreen = false, wide = false, dismissible = true } = {}) {
  const overlay = $('#modalOverlay');
  const box = $('#modalBox');
  if (!overlay || !box) return null; // no modal shell in this DOM
  currentDismissible = dismissible;
  box.classList.toggle('welcome-screen', fullscreen);
  box.classList.toggle('modal-wide', wide);
  overlay.classList.toggle('welcome-screen', fullscreen);
  // The overlay keeps its own 20px inset, so a `wide` sheet — which is already
  // full-bleed below 768px — still floated with a visible gap around it and read
  // as a card sitting on a page rather than a full screen. Mark the overlay so
  // the mobile media query can drop that inset for exactly these sheets.
  overlay.classList.toggle('modal-overlay-wide', wide);
  // Capture the opener BEFORE the innerHTML rewrite below. That rewrite detaches
  // whatever held focus, so reading document.activeElement afterwards always
  // returned <body> — and closeModal() then called body.focus(), a no-op that
  // dumped focus at the top of the document. This is what broke the Back chain
  // (WCAG 2.4.3).
  lastFocused = document.activeElement;
  box.innerHTML = html;
  // aria-labelledby → first heading (WCAG 4.1.2)
  const heading = box.querySelector('h1, h2, h3');
  if (heading) {
    if (!heading.id) heading.id = 'modalTitle';
    box.setAttribute('aria-labelledby', heading.id);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
  }
  overlay.classList.add('open');
  // The sheet is now on screen — if a native dApp browser covers this webview,
  // it must step aside (see setModalVisibilityHook).
  notifyModalVisibility(true);
  // scroll lock
  document.body.style.overflow = 'hidden';
  // move focus inside the dialog
  box.tabIndex = -1;
  const first = getFocusable(box)[0];
  (first || box).focus();
  // Close on backdrop click, and on anything inside carrying data-close-modal.
  // This is an ASSIGNMENT, not addEventListener: #modalOverlay is one persistent
  // node in index.html, so a listener added here would stack on every open and
  // one ✕ click would run closeModal() N times.
  overlay.onclick = (e) => {
    if (e.target?.closest?.('[data-close-modal]')) { closeModal(); return; }
    // A non-dismissible sheet ignores backdrop clicks — the lock screen has
    // no other way in than the password, and a stray tap is not a logout.
    if (e.target === overlay && currentDismissible) closeModal();
  };
  return box;
}

export function closeModal() {
  const overlay = $('#modalOverlay');
  if (!overlay) return;
  // Every exit path funnels through here — buttons, ✕, backdrop, Escape — so
  // this is the ONE place that hands the sheet back to the queue. Releasing
  // inside settle() instead would leave the queue held for ever whenever a
  // sheet was closed by anything but its own buttons, and every later confirm
  // would wait on a busy flag that never cleared.
  const wasBusy = modalBusy;
  modalBusy = false;
  if (wasBusy) {
    // Deferred so the sheet's own DOM teardown finishes before the next one is
    // painted — two sheets in one frame read as a flicker, not as two prompts.
    setTimeout(drainModalQueue, 0);
  }
  overlay.classList.remove('open', 'welcome-screen');
  // Nothing wallet-side is on screen any more: let the native browser come back
  // (a no-op when none was ever opened — see setModalVisibilityHook).
  notifyModalVisibility(false);
  document.body?.classList?.remove('modal-open');
  $('#modalBox')?.classList.remove('welcome-screen', 'modal-wide');
  document.body.style.overflow = '';
  // Settle whatever promise this modal was holding, BEFORE the focus restore.
  // confirmTx/promptPassword resolved only from their own buttons, so closing
  // with ✕, the backdrop or Escape left the promise pending forever and the
  // caller's await never returned — with a button left spinning on setBtnDots.
  // Escape is the only keyboard route out, and a phone has no Escape.
  if (onClose) {
    const fn = onClose;
    onClose = null;
    fn();
  }
  // restore focus to opener (WCAG 2.4.3)
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  lastFocused = null;
}

// Delegated listeners — guarded so module import works in test stubs
// (tests/e2e-probe.test.js uses a minimal document without addEventListener).
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('keydown', (e) => {
    const overlay = document.getElementById('modalOverlay');
    if (!overlay || !overlay.classList.contains('open')) return;
    if (e.key === 'Escape') {
      // The lock sheet does not answer Escape either (same rule as the
      // backdrop); the press passes through and dapp-browser's own guard
      // keeps the browser underneath alive.
      if (!currentDismissible) return;
      // The modal consumed this press. The browser's own Escape handler is
      // ANOTHER document-level listener: without this it ran right after
      // closeModal() dropped the 'open' class — so its "is a modal open?"
      // guard saw false and closed the whole browser underneath the sheet
      // (measured 2026-10-07: WC pair sheet → Escape → overlayOpen:false).
      // Stop the press here; dapp-browser.js keeps its guard for the case
      // where its listener registered first.
      e.stopImmediatePropagation();
      closeModal();
      return;
    }
    if (e.key === 'Tab') {
      const box = document.getElementById('modalBox');
      const items = getFocusable(box);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  // safety net: any .modal-close click closes (legacy inline onclick still works)
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.modal-close')) closeModal();
  });
}

// ── spinner (unified helper) ──
// spinner(size, label) → HTML string.
// size: wrap diameter in px (default 64). label: status text.
export function spinner(size = 64, label = 'Loading...') {
  return `<div class="spinner-wrap" role="status" aria-live="polite">
    <span class="spinner-bear-wrap" style="width:${size}px;height:${size}px;">
      <span class="ring" aria-hidden="true"></span>
      <img src="assets/bear.svg" alt="" class="spinner-bear">
    </span>
    <span class="spinner-info">
      <span class="spinner-label">${escapeHtml(label)}</span>
      <span class="spinner-dots" aria-hidden="true"><span></span><span></span><span></span></span>
    </span>
  </div>`;
}

// Live countdown for a spinner already inserted in the DOM.
// container: element containing .spinner-count. seconds: total to count down.
// Returns the interval id (caller may clearInterval early).
export function startSpinnerCountdown(container, seconds) {
  const el = container && container.querySelector('.spinner-count');
  if (!el) return null;
  let left = seconds;
  el.textContent = left + 's';
  const id = setInterval(() => {
    left -= 1;
    if (left <= 0) { el.textContent = '0s'; clearInterval(id); return; }
    el.textContent = left + 's';
  }, 1000);
  return id;
}

// ── legacy spinner variants (kept for swap.js / bridge.js) ──
export function spinnerBear() {
  return `<div class="spinner-wrap" role="status" aria-label="Loading">
    <img src="assets/bear.svg" alt="loading" class="spinner-bear">
    <span>Loading...</span>
  </div>`;
}

export function spinnerDots() {
  return `<div class="spinner-dots" role="status" aria-label="Loading"><span></span><span></span><span></span></div>`;
}

export function spinnerHoney() {
  return `<div class="spinner-honey" role="status" aria-label="Loading"></div>`;
}

// ── button loading state (double-submit visual lock) ──
export function setBtnLoading(btn, loading, label = 'Loading...') {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.classList.add('is-loading');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span> ${escapeHtml(label)}`;
  } else {
    btn.classList.remove('is-loading');
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

// ── button loading state with animated THREE DOTS (tools/deploy wizard) ──
// Same double-submit lock as setBtnLoading, but shows the bouncing dots
// (spinner-dots) instead of a ring — matches the "titik tiga" loading style.
export function setBtnDots(btn, loading, label = '') {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="spinner-dots" aria-hidden="true"><span></span><span></span><span></span></span>${label ? ' ' + escapeHtml(label) : ''}`;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

// ── animated number counter (respects prefers-reduced-motion) ──
export function animateValue(el, target, { duration = 800, formatter = v => v } = {}) {
  if (!el) return;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) { el.textContent = formatter(target); return; }
  const start = performance.now();
  const from = 0;
  const tick = (now) => {
    const p = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - p, 3); // ease-out cubic
    el.textContent = formatter(from + (target - from) * eased);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ── total price (USD) ───────────────────────────────────────────────────
// Every signing dialog answers "how much is this in money?" in one row
// (user, 2026-10-06: "setiap deploy kontrak itu ga ada total price $ bikin
// user bingung"). Total = spend (caller amount or tx value) + gas at the
// worst-case fee, converted with the native token's cached USD price.
// Unreadable pieces stay honest — '(excl. gas)' when gas could not be read,
// '(USD ?)' when there is no rate: a made-up $0 is worse than a dash.
// Best effort: a confirm must never fail to open because an estimate did
// not come back.
function fmtEth(wei) {
  const n = Number(wei) / 1e18;
  if (!Number.isFinite(n) || n <= 0) return null;
  return `${(n >= 1 ? n.toFixed(4) : n.toFixed(7)).replace(/\.?0+$/, '')} ETH`;
}
export async function totalPriceRow({ tx, valueWei, gasWei, spendUsd, totalNote } = {}) {
  // Gas: the caller's exact number first (many already estimated it once
  // for a preview row — do not pay for a second estimate); otherwise
  // estimate the tx here, bounded at 8s so a dead node cannot hold the
  // dialog hostage.
  let gas = null;
  if (gasWei != null && gasWei !== '') {
    try { gas = BigInt(gasWei); } catch { gas = null; }
  } else if (tx) {
    try {
      const provider = get('provider');
      if (provider) {
        const from = get('address') || undefined;
        const est = Promise.all([
          provider.estimateGas({ ...tx, from }),
          provider.getFeeData(),
        ]).then(([limit, fee]) => BigInt(limit) * BigInt(fee.maxFeePerGas ?? fee.gasPrice ?? 0n));
        gas = await Promise.race([est, new Promise((r) => setTimeout(() => r(null), 8000))]);
      }
    } catch { gas = null; }
  }
  let value = 0n;
  try { value = BigInt(valueWei ?? tx?.value ?? 0); } catch { value = 0n; }

  const nativeUsd = Number((get('tokens') || []).find((t) => !t.address)?.usd);
  const rate = Number.isFinite(nativeUsd) && nativeUsd > 0 ? nativeUsd : null;
  const spendNum = spendUsd != null && Number.isFinite(Number(spendUsd)) ? Number(spendUsd) : null;

  const knownSpend = spendNum != null || value > 0n;
  // 0 gas is not real gas (an unknown price multiplies out to 0n) — treat
  // it as unreadable rather than printing a confident $0.00.
  const knownGas = gas != null && gas > 0n;
  if (!knownSpend && !knownGas) return null;

  const notes = totalNote ? [String(totalNote)] : [];
  let usd = null;
  if (rate != null) {
    const spend = spendNum != null ? spendNum : (Number(value) / 1e18) * rate;
    usd = spend + (knownGas ? (Number(gas) / 1e18) * rate : 0);
    if (!knownGas) notes.push('excl. gas');
  } else if (spendNum != null) {
    // Dollars were given but there is no native rate → gas cannot join.
    usd = spendNum;
    notes.push('excl. gas');
  }
  const noteStr = notes.length ? ` (${notes.join(' · ')})` : '';
  if (usd != null) {
    // A real cost that ROUNDS to $0.00 reads as "free": the emulator's
    // deploy confirm showed ≈ $0.00 for 0.0286 POL of gas because POL's
    // rate × that gas lands under half a cent (2026-10-22 screenshots).
    // Sub-cent keeps magnitude honest — same doctrine as the "(USD ?)"
    // line below: never print a confident number the data can't carry.
    const label = usd > 0 && usd < 0.01 ? '< $0.01' : `$${usd.toFixed(2)}`;
    return { k: 'Total price', v: `≈ ${label}${noteStr}` };
  }

  // No rate, no spendUsd: the native parts are still worth showing.
  const parts = [];
  const vPart = fmtEth(value);
  if (vPart) parts.push(vPart);
  if (knownGas) { const g = fmtEth(gas); if (g) parts.push(`gas ${g}`); }
  if (!parts.length) return null;
  return { k: 'Total price', v: `${parts.join(' + ')} (USD ?)` };
}

// ── confirm dialog with bear ──
// Cancel, and a button that says what it does. That is the whole dialog.
//
// There used to be a second gate here: "type YA to confirm", enabled app-wide
// across seventeen call sites. It was put there for a real reason - a silent
// switch had once made a mainnet transfer of the entire balance a single click -
// but it is the wrong shape of protection. Every irreversible action in this app
// already asks twice, once to approve and once to sign, and both dialogs show
// the decoded details. Adding a third step that only tests whether the user can
// type a word trains people to type the word: it measures typing, not intent, and
// it makes the safe paths feel as heavy as the dangerous ones.
//
// Danger is still expressed - the bear's question is prefixed, the button turns
// red, and the rows say what is about to happen. What is gone is the puzzle.
export async function confirmTx({ title, rows, confirmText = 'Confirm', cancelText = 'Cancel', danger = false, headline = null, subhead = null, ...money }) {
  // The money row is built BEFORE the modal opens — a row appearing later
  // would push the buttons out from under the cursor. Extra keys (tx,
  // valueWei, gasWei, spendUsd, totalNote) go to totalPriceRow; a confirm
  // with no money keys adds no row.
  let list = rows || [];
  try {
    const total = await totalPriceRow(money);
    if (total) list = [...list, total];
  } catch { /* total is informational — never block the confirm */ }
  return new Promise((resolve) => {
    // Enqueued, not opened. resolveOnce below is what guarantees the first
    // caller's answer survives even if the UI is torn down underneath it.
    let done = false;
    const resolveOnce = (v) => { if (!done) { done = true; resolve(v); } };
    modalQueue.push(() => openConfirmNow({ title, list, confirmText, cancelText, danger, headline, subhead, resolve: resolveOnce }));
    drainModalQueue();
  });
}

function drainModalQueue() {
  if (modalBusy) return;
  const next = modalQueue.shift();
  if (!next) return;
  modalBusy = true;
  // The sheet releases the queue when it closes, whichever way it closed.
  next();
}

function openConfirmNow({ title, list, confirmText, cancelText, danger, headline, subhead, resolve }) {
  {
    const rowsHtml = list.map(r =>
      `<div class="row"><span class="k">${escapeHtml(r.k)}</span><span class="v">${escapeHtml(r.v)}</span></div>`
    ).join('');
    openModal(`
      <button class="modal-close" type="button" data-close-modal>✕</button>
      <div class="tx-confirm">
        <img src="assets/bear.svg" alt="Bear asks">
        <div class="question">${danger ? '⚠️ ' : ''}${escapeHtml(title)}</div>
        ${headline ? `<div class="tx-headline">${escapeHtml(headline)}</div>` : ''}
        ${subhead ? `<div class="tx-subhead">${escapeHtml(subhead)}</div>` : ''}
        <div class="tx-detail">${rowsHtml}</div>
        <div>
          <button class="btn btn-ghost btn-block" id="confirmNo">${escapeHtml(cancelText)}</button>
          <button class="btn btn-block mt-8 ${danger ? 'btn-danger' : 'btn-primary'}" id="confirmYes">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `);
    const yes = $('#confirmYes');
    const no = $('#confirmNo');
    // Cancelled is the answer to every question, not an unanswered one. Any
    // close path that is not "Yes" resolves false.
    const settle = (v) => { onClose = null; closeModal(); resolve(v); };
    onClose = () => settle(false);
    yes.onclick = () => settle(true);
    no.onclick = () => settle(false);
  }
}

// ── password prompt ──
export function promptPassword(title = 'Enter password') {
  return new Promise((resolve) => {
    openModal(`
      <button class="modal-close" type="button" data-close-modal>✕</button>
      <h2>🔒 ${escapeHtml(title)}</h2>
      <div class="field">
        <label for="pwInput">Password</label>
        <input class="input" id="pwInput" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off">
      </div>
      <div>
        <button class="btn btn-ghost btn-block" id="pwCancel">Cancel</button>
        <button class="btn btn-primary btn-block mt-8" id="pwOk">Unlock</button>
      </div>
    `);
    const input = $('#pwInput');
    input.focus();
    const done = (val) => { onClose = null; closeModal(); resolve(val); };
    onClose = () => done(null);
    $('#pwOk').onclick = () => done(input.value);
    $('#pwCancel').onclick = () => done(null);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value); });
  });
}

// ── format helpers ──
// Shown when a value exists but cannot be read. A dash, deliberately NOT "0.00":
// the two claims are completely different, and only one of them is true.
//
// Nine call sites render balances through here — the token list, the send
// dropdown, the token modal, the allowance rows. This function used to answer
// '0.00' to every failure, so a token whose `decimals` could not be parsed was
// shown as an empty balance. A user holding funds was told they held none, with
// nothing on screen to say the number was unreadable. That is invented data, and
// the input is attacker-shaped: addCustomNetwork in network.js stores `decimals`
// with no validation at all, so 2.5, -1 and NaN all arrive from localStorage.
// max-amount.js already treats that as worth a RangeError; this path swallowed it.
const UNREADABLE = '\u2014';

export function fmtAmount(wei, decimals = 18, max) {
  // Validate before calling ethers, so the reason is the number and not whatever
  // formatUnits happens to say about it.
  const d = Number(decimals);
  if (!Number.isSafeInteger(d) || d < 0 || d > 255) return UNREADABLE;
  if (wei === null || wei === undefined || wei === '') return UNREADABLE;
  let v;
  try {
    v = ethers.formatUnits(wei, d);
  } catch {
    return UNREADABLE;
  }
  const num = parseFloat(v);
  if (!Number.isFinite(num)) return UNREADABLE;
  // A genuine zero keeps looking like a zero — the coin list depends on it.
  if (num === 0) return '0.00';
  // Auto precision: big numbers = fewer decimals, small numbers = more
  if (max === undefined) {
    if (num >= 1000) max = 2;
    else if (num >= 1) max = 4;
    else if (num >= 0.001) max = 6;
    else max = 8;
  }
  const out = num.toLocaleString('en-US', { maximumFractionDigits: max });
  // A balance too small for the chosen precision used to render as "0", which says
  // the account is empty. 1 wei at 60 decimals is a real balance, so report it as
  // present rather than rounding it out of existence.
  if (parseFloat(String(out).replace(/,/g, '')) === 0) return UNREADABLE;
  return out;
}

// ── money ────────────────────────────────────────────────────────
// Prices are stored in USD everywhere: one canonical unit, so a cache entry
// means the same thing whichever source filled it and whichever currency the
// user happens to be looking at. This holds the USD→display rate and the symbol,
// pushed in once by price.js, and fmtUsd converts on the way out.
//
// It used to print a hard "$" over whatever number it was handed, and the
// number it was handed was whatever currency the price source had been asked
// for.
// Choosing Indonesian rupiah fetched 48,172,840 and printed "$48,172,840" — a
// wrong number wearing the right symbol, which is worse than showing nothing at
// all. The DexScreener fallback made it worse rather than better: that path is
// USD-only, so a single asset list could hold rupiah in one row and dollars in
// the next and nothing about it looked wrong.
//
// ui.js imports nothing, deliberately — it is included by half the app and a
// cycle here would be everyone's problem. price.js owns the fetch and calls
// setMoneyRate, so the rate lives in exactly one place.
const MONEY = { cur: 'usd', rate: 1, sym: '$' };

/**
 * @param {string} cur  ISO code from Settings
 * @param {number} rate how many units of `cur` one USD buys
 */
export function setMoneyRate(cur, rate) {
  const c = /^[a-z]{3}$/i.test(cur || '') ? cur.toLowerCase() : 'usd';
  const r = Number(rate);
  MONEY.cur = c;
  // A missing, zero, negative or non-finite rate must fall back to 1:1, because
  // the alternative is printing every balance in the app as zero because a
  // currency lookup failed. Wrong-looking is recoverable; an empty wallet is not.
  MONEY.rate = Number.isFinite(r) && r > 0 ? r : 1;
  MONEY.sym = { usd: '$', eur: '€', idr: 'Rp ', cny: '¥' }[MONEY.cur] || (MONEY.cur.toUpperCase() + ' ');
}

export function moneyCurrency() { return { ...MONEY }; }

/** USD amount → the user's currency, formatted. */
export function fmtUsd(num) {
  if (num === null || num === undefined || isNaN(num)) return MONEY.sym + '0.00';
  const v = Number(num) * MONEY.rate;
  return MONEY.sym + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** The same conversion without formatting — for chart axes and tooltips. */
export function usdToDisplay(num) {
  const n = Number(num);
  if (!Number.isFinite(n)) return 0;
  return n * MONEY.rate;
}

// Activity rows call this with whatever the record carries. It used to be
// `new Date(ts).toLocaleString()`: undefined printed the browser's own
// "Invalid Date" into the list, and a bigint threw "Cannot convert a BigInt value
// to a number" — and a throw inside a render loop takes the view with it rather
// than the one field. Both now degrade to a dash.
export function fmtTime(ts) {
  if (ts === null || ts === undefined || ts === '') return UNREADABLE;
  let ms;
  try {
    // A wei counter or a block number is a bigint; new Date() rejects those.
    ms = typeof ts === 'bigint' ? Number(ts) : ts;
  } catch { return UNREADABLE; }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return UNREADABLE;
  return d.toLocaleString();
}

// Short form for list rows: full toLocaleString made every Activity row run
// long on a phone (live report, 2026-10-03). Today is just HH:MM; older
// entries get a compact date + time; anything unreadable defers to fmtTime.
export function fmtTimeShort(ts) {
  if (ts === null || ts === undefined || ts === '') return fmtTime(ts);
  let ms;
  try {
    ms = typeof ts === 'bigint' ? Number(ts) : ts;
  } catch { return fmtTime(ts); }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return fmtTime(ts);
  const pad = (n) => String(n).padStart(2, '0');
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  const day = d.getDate() + ' ' + d.toLocaleDateString(undefined, { month: 'short' });
  return d.getFullYear() === now.getFullYear()
    ? `${day} ${hm}`
    : `${day} ${d.getFullYear()} ${hm}`;
}
