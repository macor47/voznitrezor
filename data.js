/* Generic local fuel, route, and vehicle expense calculation engine.
   Contains zero personal vehicle, city, address, or route data. */
const EXPENSE_CATEGORIES = {
  wash: { label: 'Pranje auta', color: '#0F766E' },
  fluid: { label: 'Tekućine i aditivi', color: '#2563EB' },
  service: { label: 'Održavanje i servis', color: '#64748B' },
  parking: { label: 'Parking i cestarina', color: '#B45309' },
  other: { label: 'Ostalo', color: '#475569' }
};

function createInitialState() {
  return {
    version: 2,
    car: {
      name: 'Moje vozilo',
      engineCode: '',
      tankLiters: 60,
      reserveLiters: 8,
      cityL100: 7.5,
      bypassL100: 5.2,
      mixedL100: 6.0,
      factoryCombined: 5.7,
      lastFuelPrice: 1.70,
      estimatedFuelInTank: 30.0,
      odometerKm: null
    },
    settings: {
      theme: 'system',
      autoLockMin: 5,
      lockOnHide: false,
      privacyMapOnly: false,
      trafficOverride: 'auto',
      defaultRoundTrip: true
    },
    routes: [],
    refuels: [],
    trips: [],
    expenses: []
  };
}

const DriveCalc = (() => {
  const CO2_PER_LITER = 2.64;

  function trafficFactor(mode) {
    if (mode === 'light') return { city: 0.90, bypass: 0.96, mixed: 0.93, timeCity: 0.85, timeBypass: 0.95, label: 'Slobodno' };
    if (mode === 'heavy') return { city: 1.24, bypass: 1.08, mixed: 1.15, timeCity: 1.55, timeBypass: 1.12, label: 'Gužva' };
    return { city: 1.00, bypass: 1.00, mixed: 1.00, timeCity: 1.00, timeBypass: 1.00, label: 'Normalno' };
  }

  function detectAutoTraffic(date = new Date()) {
    const day = date.getDay();
    const min = date.getHours() * 60 + date.getMinutes();
    if (day === 0 || day === 6) return 'light';
    if ((min >= 435 && min <= 515) || (min >= 870 && min <= 990)) return 'heavy';
    if (min >= 1260 || min < 390) return 'light';
    return 'normal';
  }

  function effectiveTraffic(state) {
    const ov = state.settings?.trafficOverride || 'auto';
    return ov === 'auto' ? detectAutoTraffic() : ov;
  }

  function computeFullTankStats(refuels) {
    const sorted = [...(refuels || [])]
      .filter(r => r.odometerKm != null && r.liters > 0)
      .sort((a, b) => a.odometerKm - b.odometerKm || a.date.localeCompare(b.date));

    const intervals = [];
    let lastFullIdx = -1;
    let pendingLiters = 0;

    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (lastFullIdx === -1) {
        if (r.fullTank) lastFullIdx = i;
        continue;
      }
      pendingLiters += Number(r.liters) || 0;
      if (r.fullTank) {
        const km = r.odometerKm - sorted[lastFullIdx].odometerKm;
        if (km >= 30 && pendingLiters > 0) {
          const l100 = (pendingLiters / km) * 100;
          if (l100 >= 2.5 && l100 <= 22) {
            intervals.push({
              date: r.date,
              km,
              liters: pendingLiters,
              l100,
              costPerKm: (Number(r.pricePerLiter) || 1.7) * (l100 / 100),
              refuelId: r.id
            });
          }
        }
        lastFullIdx = i;
        pendingLiters = 0;
      }
    }

    const totalKm = intervals.reduce((s, x) => s + x.km, 0);
    const totalLiters = intervals.reduce((s, x) => s + x.liters, 0);
    const avgL100 = totalKm > 0 ? (totalLiters / totalKm) * 100 : null;

    return { intervals, avgL100, totalKm, totalLiters };
  }

  function effectiveBaseL100(state) {
    const ft = computeFullTankStats(state.refuels);
    const mixedBase = Number(state.car.mixedL100) || 6.0;
    const ratio = ft.avgL100 ? ft.avgL100 / mixedBase : 1;
    const factor = ft.avgL100 ? Math.min(1.35, Math.max(0.75, 0.75 * ratio + 0.25)) : 1;
    return {
      calibrated: Boolean(ft.avgL100),
      avgL100: ft.avgL100 || mixedBase,
      cityL100: +(Number(state.car.cityL100 || 7.5) * factor).toFixed(2),
      bypassL100: +(Number(state.car.bypassL100 || 5.2) * factor).toFixed(2),
      mixedL100: +(mixedBase * factor).toFixed(2),
      intervals: ft.intervals
    };
  }

  function estimateRoute(route, state, opts = {}) {
    const roundTrip = opts.roundTrip !== undefined ? Boolean(opts.roundTrip) : Boolean(state.settings?.defaultRoundTrip);
    const traffic = opts.traffic || effectiveTraffic(state);
    const tf = trafficFactor(traffic);
    const base = effectiveBaseL100(state);
    const km = route.distanceKm * (roundTrip ? 2 : 1);

    let baseRate = base.mixedL100;
    let rateMul = tf.mixed;
    let timeMul = (tf.timeCity + tf.timeBypass) / 2;

    if (route.type === 'city') {
      baseRate = base.cityL100;
      rateMul = tf.city;
      timeMul = tf.timeCity;
    } else if (route.type === 'bypass' || route.type === 'highway') {
      baseRate = base.bypassL100;
      rateMul = tf.bypass;
      timeMul = tf.timeBypass;
    }

    const l100 = baseRate * rateMul;
    const liters = (km * l100) / 100;
    const price = Number(state.car.lastFuelPrice) || 1.70;
    const cost = liters * price;
    const minutes = Math.max(1, Math.round(route.durationMin * timeMul * (roundTrip ? 2 : 1)));

    return {
      km: +km.toFixed(2),
      l100: +l100.toFixed(2),
      liters: +liters.toFixed(2),
      cost: +cost.toFixed(2),
      minutes,
      co2Kg: +(liters * CO2_PER_LITER).toFixed(2),
      roundTrip,
      traffic,
      trafficLabel: tf.label
    };
  }

  function recommendRoute(routes, state, opts = {}) {
    if (!routes || !routes.length) return null;
    const traffic = opts.traffic || effectiveTraffic(state);
    const roundTrip = opts.roundTrip !== undefined ? Boolean(opts.roundTrip) : Boolean(state.settings?.defaultRoundTrip);
    const scored = routes.map(r => ({
      route: r,
      est: estimateRoute(r, state, { roundTrip, traffic })
    }));

    const minCost = Math.min(...scored.map(x => x.est.cost));
    const minTime = Math.min(...scored.map(x => x.est.minutes));

    // Pure cost (55%), time (35%), and smooth-flow comfort bonus in heavy traffic (less stop-and-go wear)
    scored.forEach(x => {
      const costPenalty = ((x.est.cost - minCost) / Math.max(0.1, minCost)) * 55;
      const timePenalty = ((x.est.minutes - minTime) / Math.max(1, minTime)) * 35;
      const flowBonus = (x.route.type === 'bypass' && traffic === 'heavy') ? -8 : 0;
      x.score = costPenalty + timePenalty + flowBonus;
    });

    scored.sort((a, b) => a.score - b.score);
    const best = scored[0];
    const cheapest = [...scored].sort((a, b) => a.est.cost - b.est.cost)[0];
    const fastest = [...scored].sort((a, b) => a.est.minutes - b.est.minutes)[0];

    let reason = 'Najbolji omjer troška goriva i vremena.';
    if (traffic === 'heavy' && best.route.type === 'bypass') {
      reason = 'U špici obilaznica izbjegava stani-kreni, štedi kočnice i kvačilo.';
    } else if (best.route.id === cheapest.route.id && best.route.id === fastest.route.id) {
      reason = 'Najjeftinija i najbrža opcija prema trenutnoj cijeni goriva.';
    } else if (best.route.id === cheapest.route.id) {
      reason = 'Troši najmanje goriva po trenutnoj procjeni.';
    } else if (best.route.id === fastest.route.id) {
      reason = 'Najkraće vrijeme vožnje za trenutni promet.';
    }

    return {
      best,
      cheapest,
      fastest,
      reason,
      roundTrip,
      traffic,
      trafficLabel: trafficFactor(traffic).label,
      all: scored
    };
  }

  function currentTankEstimate(state) {
    const cap = Number(state.car.tankLiters) || 60;
    const raw = Number(state.car.estimatedFuelInTank);
    const liters = Number.isFinite(raw) ? Math.max(0, Math.min(cap, raw)) : cap * 0.5;
    const base = effectiveBaseL100(state);
    const rangeKm = Math.round((liters / Math.max(3, base.avgL100)) * 100);
    const pct = Math.round((liters / cap) * 100);
    const isReserve = liters <= (Number(state.car.reserveLiters) || 8);
    return { liters: +liters.toFixed(1), capacity: cap, pct, rangeKm, isReserve };
  }

  function suggestedOdometer(state) {
    const candidates = [
      ...(state.refuels || []).filter(r => r.odometerKm != null).map(r => ({ date: r.date, odo: Number(r.odometerKm) })),
      ...(state.expenses || []).filter(e => e.odometerKm != null).map(e => ({ date: e.date, odo: Number(e.odometerKm) }))
    ].sort((a, b) => b.date.localeCompare(a.date) || b.odo - a.odo);

    if (candidates.length) {
      const latest = candidates[0];
      const kmAfter = (state.trips || [])
        .filter(t => t.date >= latest.date)
        .reduce((s, t) => s + (Number(t.distanceKm) || 0), 0);
      return Math.round(latest.odo + kmAfter);
    }
    return state.car.odometerKm ? Math.round(state.car.odometerKm) : '';
  }

  function parseIsoDate(str) {
    const [y, m, d] = String(str || '').split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d, 12, 0, 0);
  }

  function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function monthKey(dateStr) {
    return String(dateStr || '').slice(0, 7);
  }

  function monthLabel(key) {
    const [y, m] = String(key).split('-').map(Number);
    if (!y || !m) return key;
    return new Date(y, m - 1, 1).toLocaleDateString('hr-HR', { month: 'short', year: '2-digit' });
  }

  function startOfWeek(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0);
    const day = (d.getDay() + 6) % 7; // Monday = 0
    d.setDate(d.getDate() - day);
    return d;
  }

  function bucketKey(dateStr, period) {
    if (period === 'year') return String(dateStr || '').slice(0, 4);
    if (period === 'week') {
      const dt = parseIsoDate(dateStr);
      if (!dt) return '';
      return isoDate(startOfWeek(dt));
    }
    return monthKey(dateStr);
  }

  function buildPeriodBuckets(period, now = new Date()) {
    const buckets = [];
    if (period === 'week') {
      const curStart = startOfWeek(now);
      for (let i = 7; i >= 0; i--) {
        const s = new Date(curStart);
        s.setDate(s.getDate() - i * 7);
        const key = isoDate(s);
        const label = `${s.getDate()}.${s.getMonth() + 1}.`;
        buckets.push({ key, label });
      }
    } else if (period === 'year') {
      const y = now.getFullYear();
      for (let i = 3; i >= 0; i--) {
        const yr = String(y - i);
        buckets.push({ key: yr, label: yr });
      }
    } else {
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        buckets.push({ key, label: monthLabel(key) });
      }
    }
    return buckets;
  }

  function computePeriodSummary(state, period = 'month') {
    const now = new Date();
    const buckets = buildPeriodBuckets(period, now);
    const curKey = buckets[buckets.length - 1].key;
    const prevKey = buckets[buckets.length - 2]?.key;

    const sumFor = (key) => {
      const refuels = (state.refuels || []).filter(r => bucketKey(r.date, period) === key);
      const trips = (state.trips || []).filter(t => bucketKey(t.date, period) === key);
      const expenses = (state.expenses || []).filter(e => bucketKey(e.date, period) === key);

      const refEur = refuels.reduce((s, r) => s + (Number(r.totalCost) || 0), 0);
      const refLiters = refuels.reduce((s, r) => s + (Number(r.liters) || 0), 0);
      const tripEur = trips.reduce((s, t) => s + (Number(t.cost) || 0), 0);
      const tripLiters = trips.reduce((s, t) => s + (Number(t.liters) || 0), 0);
      const tripKm = trips.reduce((s, t) => s + (Number(t.distanceKm) || 0), 0);

      // Actual refuel km if odometer spans inside bucket
      const odoRefuels = refuels.filter(r => r.odometerKm != null).map(r => r.odometerKm).sort((a, b) => a - b);
      const odoSpan = odoRefuels.length >= 2 ? odoRefuels[odoRefuels.length - 1] - odoRefuels[0] : 0;

      const fuelEur = refEur > 0 ? refEur : tripEur;
      const fuelLiters = refLiters > 0 ? refLiters : tripLiters;
      const expenseEur = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const washEur = expenses.filter(e => e.category === 'wash').reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const serviceEur = expenses.filter(e => e.category === 'service' || e.category === 'fluid').reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const otherEur = Math.max(0, expenseEur - washEur - serviceEur);

      return {
        key,
        fuelEur: +fuelEur.toFixed(2),
        refEur: +refEur.toFixed(2),
        fuelLiters: +fuelLiters.toFixed(1),
        expenseEur: +expenseEur.toFixed(2),
        washEur: +washEur.toFixed(2),
        serviceEur: +serviceEur.toFixed(2),
        otherEur: +otherEur.toFixed(2),
        totalEur: +(fuelEur + expenseEur).toFixed(2),
        km: +Math.max(tripKm, odoSpan).toFixed(1),
        tripCount: trips.length,
        source: refEur > 0 ? 'refuel' : (tripEur > 0 ? 'trip' : 'none')
      };
    };

    const series = buckets.map(b => ({ ...b, ...sumFor(b.key) }));
    const current = series[series.length - 1];
    const previous = prevKey ? series[series.length - 2] : null;
    const costPerKm = current.km > 0 ? +(current.totalEur / current.km).toFixed(2) : null;

    const allWashTotal = (state.expenses || []).filter(e => e.category === 'wash').reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const allExpensesTotal = (state.expenses || []).reduce((s, e) => s + (Number(e.amount) || 0), 0);

    return {
      period,
      current,
      previous,
      costPerKm,
      series,
      allWashTotal: +allWashTotal.toFixed(2),
      allExpensesTotal: +allExpensesTotal.toFixed(2)
    };
  }

  function lastRefuelInfo(state) {
    const sorted = [...(state.refuels || [])].sort((a, b) => b.date.localeCompare(a.date));
    if (!sorted.length) return null;
    const latest = sorted[0];
    const dt = parseIsoDate(latest.date);
    const daysAgo = dt ? Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000)) : 0;
    return { ...latest, daysAgo };
  }

  return {
    trafficFactor,
    detectAutoTraffic,
    effectiveTraffic,
    computeFullTankStats,
    effectiveBaseL100,
    estimateRoute,
    recommendRoute,
    currentTankEstimate,
    suggestedOdometer,
    computePeriodSummary,
    lastRefuelInfo,
    monthKey,
    monthLabel
  };
})();
