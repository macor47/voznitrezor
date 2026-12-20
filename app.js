/* Drive Vault — Main Application Controller
   100% client-side, zero-server AES-GCM-256 encrypted local vault.
   Contains zero personal vehicle, location, or route identifiers. */
(() => {
  'use strict';

  let session = { key: null, salt: null, iterations: 310000 };
  let state = null;
  let activeView = 'overview';
  let overviewPeriod = 'month'; // week | month | year
  let selectedRouteId = '';
  let pendingRouteCoords = null;
  let autoLockTimer = null;
  let deferredInstallPrompt = null;
  let lastCalcEdited = 'price';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const fmtNum = (n, d = 1) => Number(n || 0).toLocaleString('hr-HR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtEur = (n) => Number(n || 0).toLocaleString('hr-HR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const todayIso = () => new Date().toISOString().slice(0, 10);
  const uid = (p = 'id') => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function isDarkActive() {
    const t = state?.settings?.theme || 'system';
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function applyTheme() {
    const t = state?.settings?.theme || 'system';
    if (t === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    if (activeView === 'map' && state) renderMapView(false);
  }

  function toast(msg, kind = 'info', undoAction = null) {
    const region = $('#toast-region');
    const el = document.createElement('div');
    el.className = `toast ${kind === 'error' ? 'is-error' : kind === 'good' ? 'is-good' : ''}`;
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);

    if (undoAction) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-amber';
      btn.textContent = 'Poništi';
      btn.addEventListener('click', () => { undoAction(); el.remove(); });
      el.appendChild(btn);
    }
    region.appendChild(el);
    setTimeout(() => el.remove(), undoAction ? 5500 : 3200);
  }

  function confirmDialog(title, message, okLabel = 'Potvrdi') {
    return new Promise(resolve => {
      const dlg = $('#confirm-dialog');
      $('#confirm-title').textContent = title;
      $('#confirm-message').textContent = message;
      $('#confirm-ok-btn').textContent = okLabel;
      const onClose = () => {
        dlg.removeEventListener('close', onClose);
        resolve(dlg.returnValue === 'confirm');
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
    });
  }

  async function persistState() {
    if (!session.key || !state) return;
    try {
      await LocalVault.save(session.key, session.salt, state, session.iterations);
    } catch {
      toast('Greška pri spremanju u lokalni trezor.', 'error');
    }
  }

  function resetAutoLockTimer() {
    clearTimeout(autoLockTimer);
    if (!state || !session.key) return;
    const min = Number(state.settings?.autoLockMin ?? 5);
    if (min > 0) autoLockTimer = setTimeout(() => lockApp('Zaključano zbog neaktivnosti.'), min * 60 * 1000);
  }

  function lockApp(reason = '') {
    session = { key: null, salt: null, iterations: 310000 };
    state = null;
    clearTimeout(autoLockTimer);
    DriveMap.cancelPick();
    $('#app-shell').hidden = true;
    $('#auth-screen').hidden = false;
    renderAuthMode();
    $('#auth-password').value = '';
    $('#auth-password-confirm').value = '';
    if (reason) toast(reason, 'info');
  }

  /* ── AUTHENTICATION ─────────────────────────────────────── */
  function renderAuthMode() {
    const exists = LocalVault.hasVault();
    const okCrypto = LocalVault.isSecureContextOk();
    $('#crypto-warning').hidden = okCrypto;
    $('#auth-submit').disabled = !okCrypto;

    if (exists) {
      $('#auth-title').textContent = 'Otključaj trezor';
      $('#auth-desc').textContent = 'Upiši šifru za dekriptiranje lokalnih podataka o vozilu, rutama i troškovima.';
      $('#auth-confirm-group').hidden = true;
      $('#auth-password').setAttribute('autocomplete', 'current-password');
      $('#auth-password').setAttribute('enterkeyhint', 'done');
      $('#auth-pw-hint').textContent = 'Šifra otključava AES-256 trezor isključivo na ovom uređaju.';
      $('#auth-submit').textContent = 'Otključaj';
      $('#btn-auth-reset').hidden = false;
    } else {
      $('#auth-title').textContent = 'Postavi svoju šifru';
      $('#auth-desc').textContent = 'Svi podaci o vozilu, rutama, gorivu i troškovima spremaju se isključivo na ovom uređaju i enkriptirani su AES-256 ključem. Ništa ne postoji na serveru ni repozitoriju.';
      $('#auth-confirm-group').hidden = false;
      $('#auth-password').setAttribute('autocomplete', 'new-password');
      $('#auth-password').setAttribute('enterkeyhint', 'next');
      $('#auth-pw-hint').textContent = 'Najmanje 4 znaka (može i PIN). Nikad se ne sprema u čistom tekstu.';
      $('#auth-submit').textContent = 'Kreiraj trezor i otvori';
      $('#btn-auth-reset').hidden = true;
    }
    $('#auth-error').hidden = true;
  }

  function showAuthError(msg) {
    const el = $('#auth-error');
    el.textContent = msg;
    el.hidden = false;
  }

  function enterApp(unlockedState) {
    state = unlockedState;
    const defaults = createInitialState();
    state.car = { ...defaults.car, ...(state.car || {}) };
    state.settings = { ...defaults.settings, ...(state.settings || {}) };
    state.routes = Array.isArray(state.routes) ? state.routes : [];
    state.refuels = Array.isArray(state.refuels) ? state.refuels : [];
    state.trips = Array.isArray(state.trips) ? state.trips : [];
    state.expenses = Array.isArray(state.expenses) ? state.expenses : [];

    selectedRouteId = state.routes[0]?.id || '';
    const defDir = state.settings.defaultRoundTrip ? 'round' : 'to';
    $$('input[name="trip-dir"]').forEach(i => { i.checked = i.value === defDir; });
    $$('input[name="adv-dir"]').forEach(i => { i.checked = i.value === (state.settings.defaultRoundTrip ? 'round' : 'one'); });

    applyTheme();
    $('#auth-screen').hidden = true;
    $('#app-shell').hidden = false;
    populateFormDefaults();
    syncSettingsUI();
    switchView('overview');
    resetAutoLockTimer();
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    if (!LocalVault.isSecureContextOk()) return;
    const pw = $('#auth-password').value;
    const exists = LocalVault.hasVault();
    const btn = $('#auth-submit');

    if (pw.length < 4) {
      showAuthError('Šifra mora imati barem 4 znaka.');
      $('#auth-password').focus();
      return;
    }

    $('#auth-error').hidden = true;
    btn.disabled = true;
    btn.textContent = exists ? 'Otključavam...' : 'Enkriptiram...';

    try {
      if (exists) {
        const res = await LocalVault.unlock(pw);
        session = { key: res.key, salt: res.salt, iterations: res.iterations };
        enterApp(res.payload);
      } else {
        const pw2 = $('#auth-password-confirm').value;
        if (pw !== pw2) {
          showAuthError('Šifre se ne podudaraju.');
          $('#auth-password-confirm').focus();
          return;
        }
        const initial = createInitialState();
        const res = await LocalVault.create(pw, initial);
        session = { key: res.key, salt: res.salt, iterations: res.iterations };
        enterApp(initial);
        toast('Enkriptirani trezor je spreman.', 'good');
      }
    } catch (err) {
      showAuthError(err.message || 'Otključavanje nije uspjelo.');
      $('#auth-password').focus();
    } finally {
      btn.disabled = false;
      btn.textContent = LocalVault.hasVault() ? 'Otključaj' : 'Kreiraj trezor i otvori';
    }
  }

  /* ── NAVIGATION ─────────────────────────────────────────── */
  const VIEW_TITLES = {
    overview: 'Pregled',
    map: 'Karta i rute',
    fuel: 'Troškovi',
    settings: 'Postavke'
  };

  function switchView(view) {
    activeView = view;
    $$('.view').forEach(v => {
      const show = v.id === `view-${view}`;
      v.hidden = !show;
      v.classList.toggle('is-active', show);
    });
    $$('.nav-item, .bnav-item').forEach(btn => {
      const active = btn.dataset.view === view;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    $('#mobile-title').textContent = VIEW_TITLES[view] || 'Vozni trezor';

    if (view === 'overview') renderOverview();
    if (view === 'map') renderMapView(true);
    if (view === 'fuel') renderFuelView();
    if (view === 'settings') syncSettingsUI();
  }

  /* ── OVERVIEW, PERIOD SWITCHER & CHARTS ─────────────────── */
  function renderSidebarTank() {
    const tank = DriveCalc.currentTankEstimate(state);
    $('#sidebar-car-name').textContent = state.car.name || 'Moje vozilo';
    $('#sidebar-engine').textContent = state.car.engineCode
      ? `${state.car.engineCode} · ${tank.capacity} L`
      : `${tank.capacity} L spremnik`;
    $('#side-tank-pct').textContent = `${tank.pct}%`;
    $('#side-tank-range').textContent = `${tank.rangeKm} km dometa · ${fmtNum(tank.liters, 1)} L`;
    const fill = $('#side-tank-fill');
    fill.style.width = `${Math.max(3, tank.pct)}%`;
    fill.classList.toggle('is-reserve', tank.isReserve);
    $('#side-tank-bar-wrap').setAttribute('aria-valuenow', String(tank.pct));
  }

  function renderOverview() {
    renderSidebarTank();
    const base = DriveCalc.effectiveBaseL100(state);
    const summary = DriveCalc.computePeriodSummary(state, overviewPeriod);
    const last = DriveCalc.lastRefuelInfo(state);
    const tank = DriveCalc.currentTankEstimate(state);
    const cur = summary.current;

    const periodLabels = {
      week: { kpi: 'Ovaj tjedan ukupno', title: 'Tjedni trošak (gorivo + pranje/ostalo)', meta: 'Zadnjih 8 tjedana' },
      month: { kpi: 'Ovaj mjesec ukupno', title: 'Mjesečni trošak (gorivo + pranje/ostalo)', meta: 'Zadnjih 6 mjeseci' },
      year: { kpi: 'Ova godina ukupno', title: 'Godišnji trošak (gorivo + pranje/ostalo)', meta: 'Zadnje 4 godine' }
    }[overviewPeriod];

    $('#overview-subtitle').textContent = `${state.car.name}${state.car.engineCode ? ` · ${state.car.engineCode}` : ''} · ${fmtEur(state.car.lastFuelPrice)} €/L`;
    $('#onboarding-banner').hidden = state.routes.length > 0;

    // Average consumption KPI
    $('#kpi-avg-l100').textContent = fmtNum(base.avgL100, 1);
    const avgNote = $('#kpi-avg-note');
    if (base.calibrated) {
      const n = base.intervals.length;
      const word = n === 1 ? 'punog tanka' : n < 5 ? 'puna tanka' : 'punih tankova';
      const diff = base.avgL100 - (Number(state.car.factoryCombined) || 5.7);
      avgNote.textContent = `Stvarno iz ${n} ${word} (${diff >= 0 ? '+' : ''}${fmtNum(diff, 1)} vs cilj)`;
      avgNote.className = `kpi-note ${diff <= 0.6 ? 'is-good' : 'is-warn'}`;
    } else {
      avgNote.textContent = `Procjena · unesi 2 puna tanka za kalibraciju`;
      avgNote.className = 'kpi-note';
    }

    // Period total KPI
    $('#kpi-period-label').textContent = periodLabels.kpi;
    $('#kpi-period-eur').textContent = fmtEur(cur.totalEur);
    const deltaTxt = summary.previous && summary.previous.totalEur > 0
      ? ` (${cur.totalEur >= summary.previous.totalEur ? '+' : ''}${fmtEur(cur.totalEur - summary.previous.totalEur)} € vs prošli)`
      : '';
    $('#kpi-period-note').textContent = `${fmtEur(cur.fuelEur)} € gorivo · ${fmtNum(cur.km, 0)} km${deltaTxt}`;

    // Car wash & other expenses KPI
    $('#kpi-expense-eur').textContent = fmtEur(cur.expenseEur);
    $('#kpi-expense-note').textContent = `Pranje: ${fmtEur(cur.washEur)} € · ukupno pranje ${fmtEur(summary.allWashTotal)} €`;

    // Tank KPI
    $('#kpi-tank-liters').textContent = fmtNum(tank.liters, 1);
    $('#kpi-tank-cap').textContent = `/ ${tank.capacity} L`;
    $('#kpi-tank-fill').style.width = `${Math.max(3, tank.pct)}%`;
    $('#kpi-tank-fill').classList.toggle('is-reserve', tank.isReserve);
    const tankNote = $('#kpi-tank-note');
    tankNote.textContent = tank.isReserve
      ? `Rezerva! Preostalo ~${tank.rangeKm} km — vrijeme za točenje.`
      : `~${tank.rangeKm} km dometa (${tank.pct}%)`;
    tankNote.className = `kpi-note ${tank.isReserve ? 'is-warn' : ''}`;

    // Last refuel + cost per km strip
    if (last) {
      const dayTxt = last.daysAgo === 0 ? 'danas' : last.daysAgo === 1 ? 'jučer' : `prije ${last.daysAgo} dana`;
      $('#kpi-last-summary').textContent = `${fmtEur(last.totalCost)} € · ${fmtNum(last.liters, 1)} L (${fmtEur(last.pricePerLiter)} €/L) · ${dayTxt}`;
    } else {
      $('#kpi-last-summary').textContent = 'Nema zapisa — upiši prvo točenje';
    }
    $('#kpi-cost-per-km').textContent = summary.costPerKm != null ? `${fmtEur(summary.costPerKm)} €/km` : '—';

    // Smart Advisor (hidden when no routes yet)
    const advisorPanel = $('#advisor-panel');
    if (state.routes.length) {
      advisorPanel.hidden = false;
      const curTraffic = state.settings.trafficOverride || 'auto';
      $$('input[name="traffic-mode"]').forEach(inp => { inp.checked = inp.value === curTraffic; });
      const advDir = document.querySelector('input[name="adv-dir"]:checked')?.value || 'round';
      const roundTrip = advDir === 'round';
      const rec = DriveCalc.recommendRoute(state.routes.slice(0, 4), state, { roundTrip });

      if (rec) {
        $('#advisor-heading').textContent = `Najpametnija ruta (${roundTrip ? 'povratno ×2' : '1 smjer'}): ${rec.best.route.name}`;
        $('#advisor-reason').textContent = `${rec.reason} (Promet: ${rec.trafficLabel})`;
        $('#advisor-routes').innerHTML = rec.all.map(item => {
          const isBest = item.route.id === rec.best.route.id;
          const badge = isBest
            ? '<span class="badge badge-teal">Preporučeno</span>'
            : item.route.id === rec.cheapest.route.id
              ? '<span class="badge badge-amber">Najjeftinije</span>'
              : '<span class="badge badge-muted">Opcija</span>';
          return `
            <button type="button" class="advisor-option ${isBest ? 'is-recommended' : ''}" data-pick-route="${esc(item.route.id)}">
              <div class="advisor-opt-top">
                <span class="advisor-opt-name">${esc(item.route.name)}</span>
                ${badge}
              </div>
              <div class="advisor-opt-stats">
                <span><strong>${fmtNum(item.est.km, 1)}</strong> km</span>
                <span><strong>${item.est.minutes}</strong> min</span>
                <span><strong>${fmtNum(item.est.liters, 2)}</strong> L</span>
                <span><strong>${fmtEur(item.est.cost)} €</strong></span>
              </div>
              <span class="advisor-opt-via">${esc(item.route.via || `${item.route.from} ↔ ${item.route.to}`)}</span>
            </button>`;
        }).join('');

        $$('#advisor-routes .advisor-option').forEach(btn => {
          btn.addEventListener('click', () => {
            selectedRouteId = btn.dataset.pickRoute;
            switchView('map');
          });
        });
      }
    } else {
      advisorPanel.hidden = true;
    }

    // Charts
    $('#chart-cost-title').textContent = periodLabels.title;
    $('#chart-cost-meta').textContent = periodLabels.meta;
    $('#chart-trend-meta').textContent = `Cilj ${fmtNum(state.car.factoryCombined || 5.7, 1)} L/100`;
    renderStackedCostChart(summary.series);
    renderTrendChart(base.intervals);
    renderCostBreakdown(cur);
    renderRecentActivities();
  }

  function renderStackedCostChart(series) {
    const el = $('#chart-cost');
    const maxVal = Math.max(...series.map(s => s.totalEur), 0);
    if (maxVal <= 0) {
      el.innerHTML = '<div class="chart-empty">Graf se automatski puni čim zabilježiš točenje, vožnju ili pranje auta.</div>';
      return;
    }

    const W = 500, H = 215, PL = 44, PR = 14, PT = 24, PB = 34;
    const cw = W - PL - PR, ch = H - PT - PB;
    const step = cw / series.length;
    const barW = Math.min(44, step * 0.56);
    const topVal = Math.ceil(maxVal / 20) * 20 || 20;

    const bars = series.map((s, i) => {
      const x = PL + step * i + (step - barW) / 2;
      const fuelH = (s.fuelEur / topVal) * ch;
      const expH = (s.expenseEur / topVal) * ch;
      const fuelY = PT + ch - fuelH;
      const expY = fuelY - expH;
      const totalY = Math.min(fuelY, expY);
      return `
        <g>
          ${fuelH > 0 ? `<rect x="${x.toFixed(1)}" y="${fuelY.toFixed(1)}" width="${barW.toFixed(1)}" height="${fuelH.toFixed(1)}" rx="${expH > 0 ? 0 : 4}" fill="#D97706"><title>${esc(s.label)} · Gorivo: ${fmtEur(s.fuelEur)} €</title></rect>` : ''}
          ${expH > 0 ? `<rect x="${x.toFixed(1)}" y="${expY.toFixed(1)}" width="${barW.toFixed(1)}" height="${expH.toFixed(1)}" rx="4" fill="#0F766E"><title>${esc(s.label)} · Pranje i ostalo: ${fmtEur(s.expenseEur)} €</title></rect>` : ''}
          ${s.totalEur > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(totalY - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="currentColor">${fmtNum(s.totalEur, 0)}€</text>` : ''}
          <text x="${(x + barW / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">${esc(s.label)}</text>
        </g>`;
    }).join('');

    el.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}">
        <line x1="${PL}" y1="${PT}" x2="${W - PR}" y2="${PT}" stroke="var(--line)" stroke-dasharray="3 3"/>
        <line x1="${PL}" y1="${PT + ch / 2}" x2="${W - PR}" y2="${PT + ch / 2}" stroke="var(--line)" stroke-dasharray="3 3"/>
        <line x1="${PL}" y1="${PT + ch}" x2="${W - PR}" y2="${PT + ch}" stroke="var(--line-strong)"/>
        <text x="${PL - 6}" y="${PT + 4}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${topVal}</text>
        <text x="${PL - 6}" y="${PT + ch / 2 + 4}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${Math.round(topVal / 2)}</text>
        <text x="${PL - 6}" y="${PT + ch + 4}" text-anchor="end" font-size="11" fill="var(--ink-muted)">0</text>
        ${bars}
      </svg>`;
  }

  function renderTrendChart(intervals) {
    const el = $('#chart-trend');
    if (!intervals || !intervals.length) {
      el.innerHTML = '<div class="chart-empty">Za graf stvarne potrošnje (L/100 km) unesi barem 2 puna točenja sa stanjem brojila.</div>';
      return;
    }

    const pts = intervals.slice(-10);
    const W = 500, H = 215, PL = 42, PR = 22, PT = 24, PB = 34;
    const cw = W - PL - PR, ch = H - PT - PB;
    const target = Number(state.car.factoryCombined) || 5.7;
    const minY = Math.max(3, Math.floor(Math.min(target, ...pts.map(p => p.l100)) - 0.8));
    const maxY = Math.ceil(Math.max(target, ...pts.map(p => p.l100)) + 0.8);
    const span = Math.max(1, maxY - minY);

    const px = (i) => pts.length === 1 ? PL + cw / 2 : PL + (i / (pts.length - 1)) * cw;
    const py = (v) => PT + ch - ((v - minY) / span) * ch;
    const targetY = py(target);
    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${px(i).toFixed(1)},${py(p.l100).toFixed(1)}`).join(' ');
    const areaD = pts.length > 1
      ? `${lineD} L${px(pts.length - 1).toFixed(1)},${(PT + ch).toFixed(1)} L${px(0).toFixed(1)},${(PT + ch).toFixed(1)} Z`
      : '';

    const dots = pts.map((p, i) => `
      <g>
        <circle cx="${px(i).toFixed(1)}" cy="${py(p.l100).toFixed(1)}" r="5" fill="#D97706" stroke="var(--surface)" stroke-width="2"/>
        <text x="${px(i).toFixed(1)}" y="${(py(p.l100) - 11).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="currentColor">${fmtNum(p.l100, 1)}</text>
        <text x="${px(i).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">${esc(p.date.slice(5))}</text>
      </g>`).join('');

    el.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}">
        <defs>
          <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#D97706" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="#D97706" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <line x1="${PL}" y1="${targetY.toFixed(1)}" x2="${W - PR}" y2="${targetY.toFixed(1)}" stroke="var(--teal)" stroke-dasharray="5 4" stroke-width="1.5"/>
        <text x="${PL + 4}" y="${(targetY + 14).toFixed(1)}" text-anchor="start" font-size="10.5" font-weight="600" fill="var(--teal-ink)">Cilj ${fmtNum(target, 1)} L/100</text>
        <line x1="${PL}" y1="${PT + ch}" x2="${W - PR}" y2="${PT + ch}" stroke="var(--line-strong)"/>
        <text x="${PL - 6}" y="${PT + 4}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${fmtNum(maxY, 0)}</text>
        <text x="${PL - 6}" y="${PT + ch + 4}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${fmtNum(minY, 0)}</text>
        ${areaD ? `<path d="${areaD}" fill="url(#trendGrad)"/>` : ''}
        ${pts.length > 1 ? `<path d="${lineD}" fill="none" stroke="#D97706" stroke-width="2.5" stroke-linejoin="round"/>` : ''}
        ${dots}
      </svg>`;
  }

  function renderCostBreakdown(cur) {
    const el = $('#cost-breakdown');
    const total = cur.totalEur || 0;
    $('#breakdown-total').textContent = `${fmtEur(total)} €`;
    if (total <= 0) {
      el.innerHTML = '<div class="chart-empty">Nema zabilježenih troškova za odabrani period.</div>';
      return;
    }

    const parts = [
      { label: 'Gorivo', val: cur.fuelEur, color: '#D97706' },
      { label: 'Pranje auta', val: cur.washEur, color: '#0F766E' },
      { label: 'Servis i tekućine', val: cur.serviceEur, color: '#2563EB' },
      { label: 'Parking i ostalo', val: cur.otherEur, color: '#64748B' }
    ].filter(p => p.val > 0);

    const bar = parts.map(p => `<div class="breakdown-seg" style="width:${((p.val / total) * 100).toFixed(1)}%;background:${p.color}" title="${esc(p.label)}: ${fmtEur(p.val)} €"></div>`).join('');
    const rows = parts.map(p => `
      <div class="breakdown-row">
        <span class="breakdown-row-left"><i class="legend-dot" style="background:${p.color}"></i>${esc(p.label)}</span>
        <span class="spacer"></span>
        <strong>${fmtEur(p.val)} €</strong>
        <span class="breakdown-pct">${Math.round((p.val / total) * 100)}%</span>
      </div>`).join('');

    el.innerHTML = `<div class="breakdown-stack">${bar}</div><div class="breakdown-list">${rows}</div>`;
  }

  function combinedActivities() {
    const items = [];
    (state.refuels || []).forEach(r => items.push({ kind: 'refuel', date: r.date, id: r.id, raw: r }));
    (state.expenses || []).forEach(e => items.push({ kind: 'expense', date: e.date, id: e.id, raw: e }));
    (state.trips || []).forEach(t => items.push({ kind: 'trip', date: t.date, id: t.id, raw: t }));
    return items.sort((a, b) => b.date.localeCompare(a.date) || (b.raw.createdAt || '').localeCompare(a.raw.createdAt || ''));
  }

  function renderRecentActivities() {
    const el = $('#recent-list');
    const items = combinedActivities().slice(0, 5);
    if (!items.length) {
      el.innerHTML = '<div class="chart-empty">Još nema aktivnosti. Zabilježi točenje, pranje ili vožnju.</div>';
      return;
    }
    el.innerHTML = items.map(it => {
      if (it.kind === 'refuel') {
        const r = it.raw;
        return `
          <div class="activity-row">
            <div class="activity-main">
              <span class="activity-tag tag-refuel">Gorivo</span>
              <div>
                <div class="activity-title">${esc(r.station || 'Točenje')} ${r.fullTank ? '· puni tank' : ''}</div>
                <div class="activity-sub">${esc(r.date)} · ${fmtNum(r.liters, 1)} L po ${fmtEur(r.pricePerLiter)} €/L</div>
              </div>
            </div>
            <div class="activity-val">${fmtEur(r.totalCost)} €<small>${r.odometerKm ? `${Number(r.odometerKm).toLocaleString('hr-HR')} km` : ''}</small></div>
          </div>`;
      }
      if (it.kind === 'expense') {
        const e = it.raw;
        const cat = EXPENSE_CATEGORIES[e.category]?.label || 'Trošak';
        const tagCls = e.category === 'wash' ? 'tag-wash' : 'tag-expense';
        return `
          <div class="activity-row">
            <div class="activity-main">
              <span class="activity-tag ${tagCls}">${esc(cat)}</span>
              <div>
                <div class="activity-title">${esc(e.note || cat)}</div>
                <div class="activity-sub">${esc(e.date)}</div>
              </div>
            </div>
            <div class="activity-val">${fmtEur(e.amount)} €</div>
          </div>`;
      }
      const t = it.raw;
      return `
        <div class="activity-row">
          <div class="activity-main">
            <span class="activity-tag tag-trip">Vožnja</span>
            <div>
              <div class="activity-title">${esc(t.routeName)}</div>
              <div class="activity-sub">${esc(t.date)} · ${fmtNum(t.distanceKm, 1)} km · ${esc(t.dirLabel || '')}</div>
            </div>
          </div>
          <div class="activity-val">${fmtEur(t.cost)} €<small>${fmtNum(t.liters, 2)} L</small></div>
        </div>`;
    }).join('');
  }

  /* ── MAP & ROUTE CHOOSER ────────────────────────────────── */
  function selectedDir() {
    return document.querySelector('input[name="trip-dir"]:checked')?.value || 'round';
  }

  function renderMapView(fit = true) {
    if (!state) return;
    const dir = selectedDir();
    const roundTrip = dir === 'round';
    const rec = DriveCalc.recommendRoute(state.routes, state, { roundTrip });

    const res = DriveMap.render(state.routes, selectedRouteId, {
      isDark: isDarkActive(),
      privacyOnly: Boolean(state.settings.privacyMapOnly),
      fit,
      onSelect: (id) => { selectedRouteId = id; renderMapView(false); }
    });

    $('#map-mode-label').textContent = res.mode === 'offline' ? 'Lokalna karta' : 'Online karta';
    $('#map-caption').textContent = res.mode === 'offline'
      ? 'Privatni / offline prikaz: nikakvi podaci ne napuštaju uređaj.'
      : 'Klikni na bilo koju rutu na karti za usporedbu potrošnje i troška.';

    const list = $('#route-list');
    if (!state.routes.length) {
      list.innerHTML = `<div class="chart-empty">Nema ruta. Klikni "Nova ruta" ili uvezi svoj lokalni profil u Postavkama.</div>`;
    } else {
      list.innerHTML = state.routes.map(r => {
        const est = DriveCalc.estimateRoute(r, state, { roundTrip });
        const isSel = r.id === selectedRouteId;
        const isBest = rec && rec.best.route.id === r.id;
        return `
          <div class="route-item ${isSel ? 'is-selected' : ''}" data-route-select="${esc(r.id)}" role="button" tabindex="0">
            <div class="route-item-head">
              <span class="route-item-name">
                <span class="route-swatch" style="background:${esc(r.color || '#D97706')}"></span>
                ${esc(r.name)}
              </span>
              ${isBest ? '<span class="badge badge-teal">Top</span>' : ''}
            </div>
            <div class="route-item-via">${esc(r.via || `${r.from} ↔ ${r.to}`)}</div>
            <div class="route-item-stats">
              <span>${fmtNum(est.km, 1)} km · ${est.minutes} min</span>
              <strong>${fmtNum(est.liters, 2)} L · ${fmtEur(est.cost)} €</strong>
            </div>
            <div class="route-item-actions">
              <button type="button" data-edit-route="${esc(r.id)}">Uredi</button>
              <button type="button" class="del" data-del-route="${esc(r.id)}">Obriši</button>
            </div>
          </div>`;
      }).join('');

      $$('#route-list .route-item').forEach(el => {
        el.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          selectedRouteId = el.dataset.routeSelect;
          renderMapView(true);
        });
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            selectedRouteId = el.dataset.routeSelect;
            renderMapView(true);
          }
        });
      });

      $$('[data-edit-route]').forEach(btn => btn.addEventListener('click', () => openRouteForm(btn.dataset.editRoute)));
      $$('[data-del-route]').forEach(btn => btn.addEventListener('click', async () => {
        const id = btn.dataset.delRoute;
        const rt = state.routes.find(x => x.id === id);
        if (!rt || !(await confirmDialog('Obriši rutu', `Želiš li obrisati rutu "${rt.name}"?`, 'Obriši'))) return;
        state.routes = state.routes.filter(x => x.id !== id);
        if (selectedRouteId === id) selectedRouteId = state.routes[0]?.id || '';
        await persistState();
        renderMapView(true);
        toast('Ruta je obrisana.');
      }));
    }

    const sel = state.routes.find(r => r.id === selectedRouteId) || state.routes[0];
    if (sel) {
      selectedRouteId = sel.id;
      const est = DriveCalc.estimateRoute(sel, state, { roundTrip });
      const dirTxt = dir === 'round' ? 'Povratno ×2' : dir === 'back' ? 'Povratak' : 'Odlazak';
      $('#route-log-summary').innerHTML = `<span>${esc(sel.name)} · ${dirTxt}</span><strong>${fmtNum(est.liters, 2)} L (${fmtEur(est.cost)} €)</strong>`;
      $('#btn-log-selected-trip').disabled = false;
    } else {
      $('#route-log-summary').textContent = 'Dodaj prvu rutu.';
      $('#btn-log-selected-trip').disabled = true;
    }
  }

  async function logSelectedTrip() {
    const sel = state.routes.find(r => r.id === selectedRouteId);
    if (!sel) return;
    const dir = selectedDir();
    const roundTrip = dir === 'round';
    const est = DriveCalc.estimateRoute(sel, state, { roundTrip });
    const dirLabel = dir === 'round' ? 'Povratno ×2' : dir === 'back' ? 'Povratak' : 'Odlazak';

    const trip = {
      id: uid('trip'),
      date: todayIso(),
      createdAt: new Date().toISOString(),
      routeId: sel.id,
      routeName: sel.name,
      routeType: sel.type,
      dirLabel,
      distanceKm: est.km,
      liters: est.liters,
      cost: est.cost,
      l100: est.l100
    };

    state.trips.push(trip);
    state.car.estimatedFuelInTank = Math.max(0, +(Number(state.car.estimatedFuelInTank || 0) - est.liters).toFixed(2));
    if (state.car.odometerKm != null) state.car.odometerKm = +(Number(state.car.odometerKm) + est.km).toFixed(1);

    await persistState();
    renderSidebarTank();
    toast(`Spremljeno: ${sel.name} (${dirLabel}, -${fmtNum(est.liters, 2)} L)`, 'good', async () => {
      state.trips = state.trips.filter(t => t.id !== trip.id);
      state.car.estimatedFuelInTank = Math.min(state.car.tankLiters, +(state.car.estimatedFuelInTank + est.liters).toFixed(2));
      await persistState();
      renderSidebarTank();
      if (activeView === 'fuel') renderFuelView();
      if (activeView === 'overview') renderOverview();
    });
  }

  function openRouteForm(editId = null) {
    const panel = $('#route-form-panel');
    panel.hidden = false;
    pendingRouteCoords = null;
    $('#route-form-status').textContent = '';

    if (editId) {
      const r = state.routes.find(x => x.id === editId);
      if (!r) return;
      $('#route-form-title').textContent = 'Uredi rutu';
      $('#route-edit-id').value = r.id;
      $('#route-name').value = r.name;
      $('#route-type').value = r.type;
      $('#route-from').value = r.from || '';
      $('#route-to').value = r.to || '';
      $('#route-distance').value = r.distanceKm;
      $('#route-duration').value = r.durationMin;
      $('#route-via').value = r.via || '';
      pendingRouteCoords = r.coords || null;
    } else {
      $('#route-form-title').textContent = 'Dodaj novu rutu';
      $('#route-edit-id').value = '';
      $('#route-form').reset();
      $('#route-from').value = state.routes[0]?.from || '';
    }
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('#route-name').focus();
  }

  async function saveRouteForm(e) {
    e.preventDefault();
    const name = $('#route-name').value.trim();
    const dist = Number($('#route-distance').value);
    const dur = Number($('#route-duration').value);
    if (!name || !(dist > 0) || !(dur > 0)) {
      toast('Upiši naziv, udaljenost i trajanje rute.', 'error');
      return;
    }

    const editId = $('#route-edit-id').value;
    const type = $('#route-type').value;
    const colorMap = { city: '#D97706', bypass: '#0F766E', mixed: '#2563EB', highway: '#0E7490' };
    const payload = {
      id: editId || uid('route'),
      name,
      type,
      from: $('#route-from').value.trim() || 'A',
      to: $('#route-to').value.trim() || 'B',
      via: $('#route-via').value.trim(),
      distanceKm: +dist.toFixed(2),
      durationMin: Math.round(dur),
      color: colorMap[type] || '#D97706',
      coords: pendingRouteCoords || []
    };

    if (editId) state.routes = state.routes.map(r => r.id === editId ? payload : r);
    else state.routes.push(payload);

    selectedRouteId = payload.id;
    await persistState();
    $('#route-form-panel').hidden = true;
    renderMapView(true);
    toast(editId ? 'Ruta je ažurirana.' : 'Nova ruta je dodana.', 'good');
  }

  function startMapPick() {
    if (DriveMap.getMode() !== 'online') {
      toast('Za označavanje točaka uključi online kartu.', 'error');
      return;
    }
    $('#pick-banner').hidden = false;
    $('#pick-banner-text').textContent = 'Klikni na kartu za POČETNU točku (A).';
    $('.map-stage').scrollIntoView({ behavior: 'smooth', block: 'center' });

    DriveMap.startPick(async ({ stage, points }) => {
      if (stage === 'second') {
        $('#pick-banner-text').textContent = 'Sad klikni na kartu za ODREDIŠTE (B).';
      } else if (stage === 'done') {
        $('#pick-banner').hidden = true;
        $('#route-form-status').textContent = 'Računam rutu cestom...';
        try {
          const rt = await DriveMap.calculateOsrmRoute(points[0], points[1]);
          pendingRouteCoords = rt.coords;
          $('#route-distance').value = rt.distanceKm;
          $('#route-duration').value = rt.durationMin;
          $('#route-form-status').textContent = `Pronađeno: ${rt.distanceKm} km, ~${rt.durationMin} min`;
          toast(`Ruta izračunata: ${rt.distanceKm} km`, 'good');
        } catch {
          $('#route-form-status').textContent = 'Nije uspjelo dohvaćanje ceste — upiši km ručno.';
          toast('Rutiranje nije dostupno. Upiši km ručno.', 'error');
        }
      }
    });
  }

  /* ── FUEL & EXPENSES ────────────────────────────────────── */
  function populateFormDefaults() {
    $('#refuel-date').value = todayIso();
    $('#expense-date').value = todayIso();
    $('#refuel-price').value = Number(state.car.lastFuelPrice || 1.70).toFixed(2);
    const sugOdo = DriveCalc.suggestedOdometer(state);
    if (sugOdo) {
      $('#refuel-odo').value = sugOdo;
      $('#expense-odo').value = sugOdo;
    }
    $('#refuel-auto-hint').textContent = `Zadnja cijena: ${fmtEur(state.car.lastFuelPrice || 1.70)} €/L`;
    $('#refuel-live-calc').textContent = '';
  }

  function autoCalcRefuel(changedField) {
    const pEl = $('#refuel-price'), lEl = $('#refuel-liters'), tEl = $('#refuel-total');
    const p = Number(pEl.value), l = Number(lEl.value), t = Number(tEl.value);

    if (changedField === 'liters' && p > 0 && l > 0) {
      tEl.value = (l * p).toFixed(2);
      lastCalcEdited = 'liters';
    } else if (changedField === 'total' && p > 0 && t > 0) {
      lEl.value = (t / p).toFixed(2);
      lastCalcEdited = 'total';
    } else if (changedField === 'price' && p > 0) {
      if (lastCalcEdited === 'total' && t > 0) lEl.value = (t / p).toFixed(2);
      else if (l > 0) tEl.value = (l * p).toFixed(2);
    }

    const lf = Number(lEl.value), tf = Number(tEl.value);
    const live = $('#refuel-live-calc');
    if (lf > 0 && tf > 0) {
      const estRange = Math.round((lf / Math.max(3.5, DriveCalc.effectiveBaseL100(state).avgL100)) * 100);
      live.textContent = `${fmtNum(lf, 2)} L = ${fmtEur(tf)} € (~${estRange} km)`;
    } else {
      live.textContent = '';
    }
  }

  async function saveRefuelForm(e) {
    e.preventDefault();
    const date = $('#refuel-date').value;
    const price = Number($('#refuel-price').value);
    const liters = Number($('#refuel-liters').value);
    const total = Number($('#refuel-total').value);
    const odoVal = $('#refuel-odo').value.trim();
    const odo = odoVal ? Number(odoVal) : null;
    const station = $('#refuel-station').value.trim();
    const fullTank = $('#refuel-full').checked;

    if (!date || !(price > 0) || !(liters > 0) || !(total > 0)) {
      toast('Upiši datum, cijenu, litre i ukupno €.', 'error');
      return;
    }

    const refuel = {
      id: uid('ref'),
      date,
      createdAt: new Date().toISOString(),
      pricePerLiter: +price.toFixed(3),
      liters: +liters.toFixed(2),
      totalCost: +total.toFixed(2),
      odometerKm: odo != null && Number.isFinite(odo) ? Math.round(odo) : null,
      station,
      fullTank
    };

    state.refuels.push(refuel);
    state.car.lastFuelPrice = refuel.pricePerLiter;
    state.car.estimatedFuelInTank = fullTank
      ? Number(state.car.tankLiters) || 60
      : Math.min(Number(state.car.tankLiters) || 60, +(Number(state.car.estimatedFuelInTank || 0) + refuel.liters).toFixed(2));
    if (refuel.odometerKm != null) state.car.odometerKm = refuel.odometerKm;

    await persistState();
    $('#refuel-form').reset();
    populateFormDefaults();
    renderFuelView();
    renderSidebarTank();

    const ft = DriveCalc.computeFullTankStats(state.refuels);
    const latestInterval = ft.intervals.find(x => x.refuelId === refuel.id);
    if (latestInterval) toast(`Spremljeno! Prosjek: ${fmtNum(latestInterval.l100, 2)} L/100 km (${fmtNum(latestInterval.km, 0)} km).`, 'good');
    else toast(`Točenje spremljeno: ${fmtNum(refuel.liters, 1)} L (${fmtEur(refuel.totalCost)} €).`, 'good');
  }

  async function addQuickWash(amount) {
    const exp = {
      id: uid('exp'),
      date: todayIso(),
      createdAt: new Date().toISOString(),
      category: 'wash',
      amount: +Number(amount).toFixed(2),
      odometerKm: state.car.odometerKm ? Math.round(state.car.odometerKm) : null,
      note: 'Pranje auta'
    };
    state.expenses.push(exp);
    await persistState();
    if (activeView === 'overview') renderOverview();
    if (activeView === 'fuel') renderFuelView();
    toast(`Dodano pranje auta: ${fmtEur(exp.amount)} €`, 'good', async () => {
      state.expenses = state.expenses.filter(x => x.id !== exp.id);
      await persistState();
      if (activeView === 'overview') renderOverview();
      if (activeView === 'fuel') renderFuelView();
    });
  }

  async function saveExpenseForm(e) {
    e.preventDefault();
    const date = $('#expense-date').value;
    const category = $('#expense-category').value;
    const amount = Number($('#expense-amount').value);
    const odoVal = $('#expense-odo').value.trim();
    const odo = odoVal ? Number(odoVal) : null;
    const note = $('#expense-note').value.trim();

    if (!date || !(amount > 0)) {
      toast('Upiši datum i iznos troška.', 'error');
      return;
    }

    const exp = {
      id: uid('exp'),
      date,
      createdAt: new Date().toISOString(),
      category,
      amount: +amount.toFixed(2),
      odometerKm: odo != null && Number.isFinite(odo) ? Math.round(odo) : null,
      note: note || EXPENSE_CATEGORIES[category]?.label || 'Trošak'
    };

    state.expenses.push(exp);
    if (exp.odometerKm != null) state.car.odometerKm = Math.max(Number(state.car.odometerKm || 0), exp.odometerKm);
    await persistState();
    $('#expense-form').reset();
    populateFormDefaults();
    renderFuelView();
    toast(`Spremljeno: ${exp.note} (${fmtEur(exp.amount)} €).`, 'good');
  }

  function renderFuelView() {
    renderSidebarTank();
    const washTotal = (state.expenses || []).filter(e => e.category === 'wash').reduce((s, e) => s + (Number(e.amount) || 0), 0);
    $('#wash-total-hint').textContent = `Pranje ukupno: ${fmtEur(washTotal)} €`;

    const months = [...new Set(combinedActivities().map(it => DriveCalc.monthKey(it.date)))].sort().reverse();
    const sel = $('#log-month-filter');
    const prev = sel.value;
    sel.innerHTML = `<option value="all">Svi mjeseci</option>` + months.map(m => `<option value="${esc(m)}">${esc(DriveCalc.monthLabel(m))}</option>`).join('');
    if (months.includes(prev)) sel.value = prev;

    const filterType = document.querySelector('input[name="log-filter"]:checked')?.value || 'all';
    const filterMonth = sel.value;

    const items = combinedActivities().filter(it => {
      if (filterType !== 'all' && it.kind !== filterType) return false;
      if (filterMonth !== 'all' && DriveCalc.monthKey(it.date) !== filterMonth) return false;
      return true;
    });

    const wrap = $('#ledger-container');
    if (!items.length) {
      wrap.innerHTML = '<div class="chart-empty">Nema zapisa za odabrani filter.</div>';
      return;
    }

    const rows = items.map(it => {
      if (it.kind === 'refuel') {
        const r = it.raw;
        return `
          <tr>
            <td>${esc(r.date)}</td>
            <td><span class="activity-tag tag-refuel">Gorivo</span></td>
            <td>${esc(r.station || 'Točenje')}${r.fullTank ? ' (puni tank)' : ''}</td>
            <td class="num">${r.odometerKm ? Number(r.odometerKm).toLocaleString('hr-HR') + ' km' : '—'}</td>
            <td class="num">${fmtNum(r.liters, 2)} L</td>
            <td class="num"><strong>${fmtEur(r.totalCost)} €</strong></td>
            <td class="num"><button type="button" class="row-del-btn" data-del-kind="refuel" data-del-id="${esc(r.id)}">Obriši</button></td>
          </tr>`;
      }
      if (it.kind === 'expense') {
        const e = it.raw;
        const cat = EXPENSE_CATEGORIES[e.category]?.label || 'Trošak';
        const tagCls = e.category === 'wash' ? 'tag-wash' : 'tag-expense';
        return `
          <tr>
            <td>${esc(e.date)}</td>
            <td><span class="activity-tag ${tagCls}">${esc(cat)}</span></td>
            <td>${esc(e.note || cat)}</td>
            <td class="num">${e.odometerKm ? Number(e.odometerKm).toLocaleString('hr-HR') + ' km' : '—'}</td>
            <td class="num">—</td>
            <td class="num"><strong>${fmtEur(e.amount)} €</strong></td>
            <td class="num"><button type="button" class="row-del-btn" data-del-kind="expense" data-del-id="${esc(e.id)}">Obriši</button></td>
          </tr>`;
      }
      const t = it.raw;
      return `
        <tr>
          <td>${esc(t.date)}</td>
          <td><span class="activity-tag tag-trip">Vožnja</span></td>
          <td>${esc(t.routeName)} · ${esc(t.dirLabel || '')}</td>
          <td class="num">${fmtNum(t.distanceKm, 1)} km</td>
          <td class="num">${fmtNum(t.liters, 2)} L</td>
          <td class="num"><strong>${fmtEur(t.cost)} €</strong></td>
          <td class="num"><button type="button" class="row-del-btn" data-del-kind="trip" data-del-id="${esc(t.id)}">Obriši</button></td>
        </tr>`;
    }).join('');

    wrap.innerHTML = `
      <table class="ledger-table">
        <thead>
          <tr>
            <th>Datum</th>
            <th>Tip</th>
            <th>Opis</th>
            <th class="num">Km / Brojilo</th>
            <th class="num">Litre</th>
            <th class="num">Iznos</th>
            <th class="num">Radnja</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;

    $$('[data-del-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const kind = btn.dataset.delKind;
        const id = btn.dataset.delId;
        const snap = JSON.stringify(state);
        if (kind === 'refuel') state.refuels = state.refuels.filter(r => r.id !== id);
        else if (kind === 'expense') state.expenses = state.expenses.filter(x => x.id !== id);
        else state.trips = state.trips.filter(t => t.id !== id);
        await persistState();
        renderFuelView();
        toast('Zapis obrisan.', 'info', async () => {
          state = JSON.parse(snap);
          await persistState();
          renderFuelView();
        });
      });
    });
  }

  function exportCsv() {
    const header = ['Datum', 'Tip', 'Opis', 'Km_ili_Brojilo', 'Litre', 'Iznos_EUR', 'Cijena_po_L', 'Puni_tank'].join(';');
    const lines = combinedActivities().map(it => {
      if (it.kind === 'refuel') {
        const r = it.raw;
        return [r.date, 'Gorivo', (r.station || 'Tocenje').replace(/;/g, ','), r.odometerKm ?? '', r.liters, r.totalCost, r.pricePerLiter, r.fullTank ? 'Da' : 'Ne'].join(';');
      }
      if (it.kind === 'expense') {
        const e = it.raw;
        const cat = EXPENSE_CATEGORIES[e.category]?.label || 'Trosak';
        return [e.date, cat, (e.note || cat).replace(/;/g, ','), e.odometerKm ?? '', '', e.amount, '', ''].join(';');
      }
      const t = it.raw;
      return [t.date, 'Voznja', `${t.routeName} (${t.dirLabel || ''})`.replace(/;/g, ','), t.distanceKm, t.liters, t.cost, '', ''].join(';');
    });
    downloadText(`evidencija-${todayIso()}.csv`, '\uFEFF' + [header, ...lines].join('\n'), 'text/csv;charset=utf-8');
    toast('CSV evidencija preuzeta.', 'good');
  }

  /* ── SETTINGS, PROFILE IMPORT & BACKUP ──────────────────── */
  function syncSettingsUI() {
    if (!state) return;
    $('#car-name').value = state.car.name || '';
    $('#car-engine').value = state.car.engineCode || '';
    $('#car-tank').value = state.car.tankLiters;
    $('#car-factory').value = state.car.factoryCombined || 5.7;
    $('#car-city').value = state.car.cityL100;
    $('#car-bypass').value = state.car.bypassL100;
    $('#car-price').value = state.car.lastFuelPrice;
    $('#car-fuel-now').value = state.car.estimatedFuelInTank;
    $('#setting-theme').value = state.settings.theme || 'system';
    $('#setting-default-round').checked = Boolean(state.settings.defaultRoundTrip);
    $('#setting-privacy-map').checked = Boolean(state.settings.privacyMapOnly);
    $('#setting-autolock').value = String(state.settings.autoLockMin ?? 5);
    $('#setting-lock-hide').checked = Boolean(state.settings.lockOnHide);
  }

  async function saveCarForm(e) {
    e.preventDefault();
    state.car.name = $('#car-name').value.trim() || 'Moje vozilo';
    state.car.engineCode = $('#car-engine').value.trim();
    state.car.tankLiters = Math.max(20, Number($('#car-tank').value) || 60);
    state.car.factoryCombined = Math.max(2, Number($('#car-factory').value) || 5.7);
    state.car.cityL100 = Math.max(3, Number($('#car-city').value) || 7.5);
    state.car.bypassL100 = Math.max(2.5, Number($('#car-bypass').value) || 5.2);
    state.car.mixedL100 = +((state.car.cityL100 + state.car.bypassL100) / 2).toFixed(2);
    state.car.lastFuelPrice = Math.max(0.5, Number($('#car-price').value) || 1.7);
    state.car.estimatedFuelInTank = Math.max(0, Math.min(state.car.tankLiters, Number($('#car-fuel-now').value) || 0));
    await persistState();
    renderSidebarTank();
    toast('Profil vozila spremljen.', 'good');
  }

  function downloadText(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportEncryptedBackup() {
    const env = LocalVault.getRawEnvelope();
    if (!env) return toast('Nema podataka za izvoz.', 'error');
    downloadText(`trezor-backup-${todayIso()}.json`, env, 'application/json');
    toast('Enkriptirana kopija je preuzeta.', 'good');
  }

  function handleImportProfileFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || (!parsed.car && !Array.isArray(parsed.routes))) {
          throw new Error('Neispravan format profila.');
        }
        if (parsed.car) state.car = { ...state.car, ...parsed.car };
        if (Array.isArray(parsed.routes) && parsed.routes.length) {
          state.routes = parsed.routes;
          selectedRouteId = parsed.routes[0].id;
        }
        await persistState();
        populateFormDefaults();
        syncSettingsUI();
        renderOverview();
        toast('Profil je uvezen i odmah enkriptiran u lokalni trezor.', 'good');
      } catch {
        toast('Datoteka profila nije ispravna.', 'error');
      }
    };
    reader.readAsText(file);
  }

  function handleImportVaultFile(file, fromAuthScreen = false) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || parsed.v !== 1 || !parsed.salt || !parsed.iv || !parsed.data) {
          throw new Error('Neispravna backup datoteka.');
        }
        localStorage.setItem(LocalVault.STORAGE_KEY, JSON.stringify(parsed));
        if (fromAuthScreen) {
          renderAuthMode();
          toast('Kopija uvezena. Upiši šifru za otključavanje.', 'good');
        } else {
          lockApp('Kopija uvezena. Otključaj je njezinom šifrom.');
        }
      } catch {
        toast('Uvoz nije uspio — datoteka nije valjana enkriptirana kopija.', 'error');
      }
    };
    reader.readAsText(file);
  }

  /* ── PWA ────────────────────────────────────────────────── */
  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isIosSafari() {
    const ua = navigator.userAgent;
    return /iPhone|iPad|iPod/i.test(ua) && /Safari/i.test(ua) && !/CriOS|FxiOS/i.test(ua);
  }

  function setupPwa() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    if (isStandalone()) return;
    const dismissed = sessionStorage.getItem('install_dismissed') === '1';

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (!dismissed) $('#install-banner').hidden = false;
      $('#btn-install-sidebar').hidden = false;
    });

    if (isIosSafari() && !dismissed) {
      $('#install-banner-text').textContent = 'Na iPhoneu: Dijeli → "Dodaj na početni zaslon" (bez Safari trake).';
      $('#btn-install-pwa').textContent = 'U redu';
      $('#install-banner').hidden = false;
    }

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      $('#install-banner').hidden = true;
      $('#btn-install-sidebar').hidden = true;
      toast('Aplikacija je instalirana.', 'good');
    });
  }

  async function triggerInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') $('#install-banner').hidden = true;
      deferredInstallPrompt = null;
    } else {
      $('#install-banner').hidden = true;
      sessionStorage.setItem('install_dismissed', '1');
    }
  }

  /* ── EVENTS ─────────────────────────────────────────────── */
  function bindEvents() {
    $('#auth-form').addEventListener('submit', handleAuthSubmit);

    $('#toggle-auth-pw').addEventListener('click', (e) => {
      const inp = $('#auth-password');
      const showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      e.currentTarget.setAttribute('aria-pressed', String(!showing));
      e.currentTarget.setAttribute('aria-label', showing ? 'Prikaži šifru' : 'Sakrij šifru');
    });

    $('#btn-auth-import').addEventListener('click', () => $('#auth-import-file').click());
    $('#auth-import-file').addEventListener('change', (e) => { handleImportVaultFile(e.target.files?.[0], true); e.target.value = ''; });

    $('#btn-auth-reset').addEventListener('click', async () => {
      if (await confirmDialog('Obriši lokalne podatke?', 'Bez šifre podaci se ne mogu oporaviti. Sve će se trajno obrisati s ovog uređaja.', 'Trajno obriši')) {
        LocalVault.wipe();
        renderAuthMode();
        toast('Trezor je obrisan.');
      }
    });

    $('#btn-install-pwa').addEventListener('click', triggerInstall);
    $('#btn-install-sidebar').addEventListener('click', triggerInstall);
    $('#btn-dismiss-install').addEventListener('click', () => { $('#install-banner').hidden = true; sessionStorage.setItem('install_dismissed', '1'); });

    $('#btn-lock-app').addEventListener('click', () => lockApp('Zaključano.'));
    $('#btn-lock-mobile').addEventListener('click', () => lockApp('Zaključano.'));

    $$('.nav-item, .bnav-item').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.view)));
    $$('[data-goto]').forEach(btn => btn.addEventListener('click', () => switchView(btn.dataset.goto)));
    $('#btn-quick-refuel-open').addEventListener('click', () => { switchView('fuel'); $('#refuel-total').focus(); });
    $('#btn-quick-wash').addEventListener('click', () => addQuickWash(5));
    $$('[data-quick-wash]').forEach(btn => btn.addEventListener('click', () => addQuickWash(Number(btn.dataset.quickWash))));

    // Overview period & advisor controls
    $$('input[name="overview-period"]').forEach(inp => inp.addEventListener('change', () => {
      overviewPeriod = inp.value;
      renderOverview();
    }));
    $$('input[name="adv-dir"]').forEach(inp => inp.addEventListener('change', renderOverview));
    $$('input[name="traffic-mode"]').forEach(inp => inp.addEventListener('change', async () => {
      state.settings.trafficOverride = inp.value;
      await persistState();
      renderOverview();
    }));

    // Map
    $$('input[name="trip-dir"]').forEach(inp => inp.addEventListener('change', () => renderMapView(false)));
    $('#btn-log-selected-trip').addEventListener('click', logSelectedTrip);
    $('#btn-open-route-form').addEventListener('click', () => openRouteForm(null));
    $('#btn-close-route-form').addEventListener('click', () => {
      $('#route-form-panel').hidden = true;
      DriveMap.cancelPick();
      $('#pick-banner').hidden = true;
    });
    $('#route-form').addEventListener('submit', saveRouteForm);
    $('#btn-pick-on-map').addEventListener('click', startMapPick);
    $('#btn-cancel-pick').addEventListener('click', () => { DriveMap.cancelPick(); $('#pick-banner').hidden = true; });
    $('#btn-toggle-map-privacy').addEventListener('click', async () => {
      state.settings.privacyMapOnly = !state.settings.privacyMapOnly;
      $('#setting-privacy-map').checked = state.settings.privacyMapOnly;
      await persistState();
      renderMapView(true);
    });

    // Fuel & Expense forms
    $('#refuel-price').addEventListener('input', () => autoCalcRefuel('price'));
    $('#refuel-liters').addEventListener('input', () => autoCalcRefuel('liters'));
    $('#refuel-total').addEventListener('input', () => autoCalcRefuel('total'));
    $('#refuel-form').addEventListener('submit', saveRefuelForm);
    $('#expense-form').addEventListener('submit', saveExpenseForm);

    $$('input[name="log-filter"]').forEach(inp => inp.addEventListener('change', renderFuelView));
    $('#log-month-filter').addEventListener('change', renderFuelView);
    $('#btn-export-csv').addEventListener('click', exportCsv);

    // Settings
    $('#car-form').addEventListener('submit', saveCarForm);
    $('#setting-theme').addEventListener('change', async (e) => { state.settings.theme = e.target.value; applyTheme(); await persistState(); });
    $('#setting-default-round').addEventListener('change', async (e) => { state.settings.defaultRoundTrip = e.target.checked; await persistState(); });
    $('#setting-privacy-map').addEventListener('change', async (e) => { state.settings.privacyMapOnly = e.target.checked; await persistState(); });
    $('#setting-autolock').addEventListener('change', async (e) => { state.settings.autoLockMin = Number(e.target.value); resetAutoLockTimer(); await persistState(); });
    $('#setting-lock-hide').addEventListener('change', async (e) => { state.settings.lockOnHide = e.target.checked; await persistState(); });

    $('#password-change-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = $('#new-pw-1').value, p2 = $('#new-pw-2').value;
      if (p1.length < 4) return toast('Nova šifra mora imati barem 4 znaka.', 'error');
      if (p1 !== p2) return toast('Nove šifre se ne podudaraju.', 'error');
      const res = await LocalVault.changePassword(p1, state);
      session = { key: res.key, salt: res.salt, iterations: res.iterations };
      $('#password-change-form').reset();
      toast('Šifra promijenjena i svi podaci ponovno enkriptirani.', 'good');
    });

    // Profile & Backup imports
    $('#btn-onboarding-import').addEventListener('click', () => $('#import-profile-file').click());
    $('#btn-import-profile').addEventListener('click', () => $('#import-profile-file').click());
    $('#import-profile-file').addEventListener('change', (e) => { handleImportProfileFile(e.target.files?.[0]); e.target.value = ''; });
    $('#btn-export-backup').addEventListener('click', exportEncryptedBackup);
    $('#btn-import-backup').addEventListener('click', () => $('#import-backup-file').click());
    $('#import-backup-file').addEventListener('change', (e) => { handleImportVaultFile(e.target.files?.[0], false); e.target.value = ''; });

    $('#btn-wipe-all').addEventListener('click', async () => {
      if (await confirmDialog('Trajno obriši sve podatke?', 'Svi zapisi, troškovi i rute bit će uklonjeni s ovog uređaja.', 'Obriši sve')) {
        LocalVault.wipe();
        lockApp('Svi lokalni podaci su obrisani.');
      }
    });

    ['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, resetAutoLockTimer, { passive: true }));
    document.addEventListener('visibilitychange', () => { if (document.hidden && state?.settings?.lockOnHide) lockApp(); });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state?.settings?.theme === 'system') applyTheme(); });
  }

  renderAuthMode();
  bindEvents();
  setupPwa();
})();
