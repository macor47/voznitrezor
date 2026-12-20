/* Generic Smart Map Engine: OpenStreetMap online map + zero-network local SVG fallback.
   Contains zero hardcoded home coordinates, cities, or personal routes. */
const DriveMap = (() => {
  let map = null;
  let tileLayer = null;
  let routeGroup = null;
  let markerGroup = null;
  let pickGroup = null;
  let pickCallback = null;
  let pickPoints = [];
  let onSelectCallback = null;
  let currentMode = 'online';

  // Neutral regional center shown only when no routes exist yet
  const NEUTRAL_CENTER = [45.1, 15.2];

  function initLeaflet(isDark) {
    if (typeof L === 'undefined') return false;
    const container = document.getElementById('leaflet-map');
    if (!container) return false;
    if (!map) {
      map = L.map(container, { zoomControl: true, attributionControl: true }).setView(NEUTRAL_CENTER, 7);
      tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(map);
      routeGroup = L.layerGroup().addTo(map);
      markerGroup = L.layerGroup().addTo(map);
      pickGroup = L.layerGroup().addTo(map);

      map.on('click', (e) => {
        if (!pickCallback) return;
        const pt = [+e.latlng.lat.toFixed(5), +e.latlng.lng.toFixed(5)];
        pickPoints.push(pt);
        L.circleMarker(pt, {
          radius: 7,
          color: '#ffffff',
          weight: 2,
          fillColor: pickPoints.length === 1 ? '#0F766E' : '#D97706',
          fillOpacity: 1
        }).addTo(pickGroup);

        if (pickPoints.length === 1) {
          pickCallback({ stage: 'second', points: [...pickPoints] });
        } else if (pickPoints.length >= 2) {
          const cb = pickCallback;
          const pts = [...pickPoints];
          cancelPick();
          cb({ stage: 'done', points: pts });
        }
      });
    }
    updateTheme(isDark);
    return true;
  }

  function updateTheme(isDark) {
    const container = document.getElementById('leaflet-map');
    if (container) container.classList.toggle('map-dark-tiles', Boolean(isDark));
  }

  function makePinIcon(color, label) {
    return L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;border-radius:50%;background:${color};color:#fff;font:700 12px/20px Barlow,sans-serif;text-align:center;border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35)">${label}</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
  }

  function escapeSvg(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderOfflineSvg(routes, selectedId, isDark) {
    const el = document.getElementById('offline-map');
    if (!el) return;
    const W = 760, H = 500, PAD = 56;

    const allPts = [];
    (routes || []).forEach(r => (r.coords || []).forEach(p => allPts.push(p)));
    if (!allPts.length) {
      el.innerHTML = `<div class="chart-empty">Dodaj prvu rutu ili uvezi svoj lokalni profil kako bi se prikazala karta.</div>`;
      return;
    }

    let minLat = Math.min(...allPts.map(p => p[0])), maxLat = Math.max(...allPts.map(p => p[0]));
    let minLng = Math.min(...allPts.map(p => p[1])), maxLng = Math.max(...allPts.map(p => p[1]));
    const latPad = Math.max(0.008, (maxLat - minLat) * 0.28);
    const lngPad = Math.max(0.012, (maxLng - minLng) * 0.25);
    minLat -= latPad; maxLat += latPad; minLng -= lngPad; maxLng += lngPad;

    const cosLat = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    const dx = (maxLng - minLng) * cosLat;
    const dy = (maxLat - minLat);
    const scale = Math.min((W - PAD * 2) / dx, (H - PAD * 2) / dy);
    const ox = (W - dx * scale) / 2;
    const oy = (H - dy * scale) / 2;

    const proj = ([lat, lng]) => [
      +(ox + (lng - minLng) * cosLat * scale).toFixed(1),
      +(oy + (maxLat - lat) * scale).toFixed(1)
    ];

    const bg = isDark ? '#111821' : '#eef1f5';
    const grid = isDark ? '#1d2735' : '#dce3ec';
    const ink = isDark ? '#d9e2ec' : '#263241';
    const selected = routes.find(r => r.id === selectedId) || routes[0];

    const linesHtml = [...routes]
      .sort((a, b) => (a.id === selected?.id ? 1 : b.id === selected?.id ? -1 : 0))
      .map(r => {
        if (!r.coords || r.coords.length < 2) return '';
        const d = r.coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${proj(p).join(',')}`).join(' ');
        const isSel = r.id === selected?.id;
        return `
          <g class="offline-route" data-route-id="${escapeSvg(r.id)}" style="cursor:pointer">
            <path d="${d}" fill="none" stroke="transparent" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="${d}" fill="none" stroke="${escapeSvg(r.color || '#D97706')}" stroke-width="${isSel ? 5.5 : 3.5}" stroke-opacity="${isSel ? 1 : 0.45}" stroke-linecap="round" stroke-linejoin="round" ${isSel ? 'class="route-line-active"' : ''}/>
          </g>`;
      }).join('');

    let pinsHtml = '';
    if (selected?.coords?.length >= 2) {
      const a = proj(selected.coords[0]);
      const b = proj(selected.coords[selected.coords.length - 1]);
      pinsHtml = `
        <g transform="translate(${a[0]},${a[1]})">
          <circle r="10" fill="#0F766E" stroke="#fff" stroke-width="2.5"/>
          <text y="4" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">A</text>
        </g>
        <g transform="translate(${b[0]},${b[1]})">
          <circle r="10" fill="#D97706" stroke="#fff" stroke-width="2.5"/>
          <text y="4" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">B</text>
        </g>
        <text x="${a[0]}" y="${a[1] + 24}" text-anchor="middle" fill="${ink}" font-size="12" font-weight="600">${escapeSvg(selected.from || 'A')}</text>
        <text x="${b[0]}" y="${b[1] - 16}" text-anchor="middle" fill="${ink}" font-size="12" font-weight="600">${escapeSvg(selected.to || 'B')}</text>
      `;
    }

    el.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Lokalna shematska karta spremljenih ruta">
        <rect width="${W}" height="${H}" fill="${bg}"/>
        <g stroke="${grid}" stroke-width="1">
          ${[1,2,3,4,5].map(i => `<line x1="${(W/6)*i}" y1="0" x2="${(W/6)*i}" y2="${H}"/>`).join('')}
          ${[1,2,3,4].map(i => `<line x1="0" y1="${(H/5)*i}" x2="${W}" y2="${(H/5)*i}"/>`).join('')}
        </g>
        ${linesHtml}
        ${pinsHtml}
      </svg>`;

    el.querySelectorAll('.offline-route').forEach(g => {
      g.addEventListener('click', () => {
        if (onSelectCallback) onSelectCallback(g.dataset.routeId);
      });
    });
  }

  function render(routes, selectedId, opts = {}) {
    onSelectCallback = opts.onSelect || null;
    const isDark = Boolean(opts.isDark);
    const offline = Boolean(opts.privacyOnly) || !navigator.onLine || typeof L === 'undefined';

    const leafletEl = document.getElementById('leaflet-map');
    const offlineEl = document.getElementById('offline-map');

    if (offline) {
      currentMode = 'offline';
      leafletEl.hidden = true;
      offlineEl.hidden = false;
      renderOfflineSvg(routes, selectedId, isDark);
      return { mode: 'offline' };
    }

    currentMode = 'online';
    offlineEl.hidden = true;
    leafletEl.hidden = false;
    if (!initLeaflet(isDark)) {
      currentMode = 'offline';
      leafletEl.hidden = true;
      offlineEl.hidden = false;
      renderOfflineSvg(routes, selectedId, isDark);
      return { mode: 'offline' };
    }

    routeGroup.clearLayers();
    markerGroup.clearLayers();

    const bounds = [];
    const selected = (routes || []).find(r => r.id === selectedId) || (routes || [])[0];

    (routes || []).forEach(r => {
      if (!r.coords || r.coords.length < 2) return;
      const isSel = r.id === selected?.id;
      const line = L.polyline(r.coords, {
        color: r.color || '#D97706',
        weight: isSel ? 6 : 4,
        opacity: isSel ? 0.95 : 0.45,
        lineJoin: 'round',
        lineCap: 'round'
      }).addTo(routeGroup);

      const hit = L.polyline(r.coords, { color: '#000', weight: 22, opacity: 0 }).addTo(routeGroup);
      hit.on('click', () => { if (!pickCallback && onSelectCallback) onSelectCallback(r.id); });
      line.on('click', () => { if (!pickCallback && onSelectCallback) onSelectCallback(r.id); });

      if (isSel) {
        line.bringToFront();
        r.coords.forEach(c => bounds.push(c));
      }
    });

    if (selected?.coords?.length >= 2) {
      L.marker(selected.coords[0], { icon: makePinIcon('#0F766E', 'A') })
        .bindPopup(`<strong>Polazište:</strong> ${escapeSvg(selected.from || selected.name)}`)
        .addTo(markerGroup);
      L.marker(selected.coords[selected.coords.length - 1], { icon: makePinIcon('#D97706', 'B') })
        .bindPopup(`<strong>Odredište:</strong> ${escapeSvg(selected.to || selected.name)}`)
        .addTo(markerGroup);
    } else if (!bounds.length) {
      (routes || []).forEach(r => (r.coords || []).forEach(c => bounds.push(c)));
    }

    setTimeout(() => {
      if (!map) return;
      map.invalidateSize();
      if (bounds.length >= 2 && opts.fit !== false) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
      }
    }, 60);

    return { mode: 'online' };
  }

  function startPick(cb) {
    if (currentMode !== 'online' || !map) return false;
    pickPoints = [];
    pickGroup.clearLayers();
    pickCallback = cb;
    map.getContainer().style.cursor = 'crosshair';
    return true;
  }

  function cancelPick() {
    pickCallback = null;
    pickPoints = [];
    if (pickGroup) pickGroup.clearLayers();
    if (map) map.getContainer().style.cursor = '';
  }

  async function calculateOsrmRoute(ptA, ptB) {
    const url = `https://router.project-osrm.org/route/v1/driving/${ptA[1]},${ptA[0]};${ptB[1]},${ptB[0]}?overview=simplified&geometries=geojson`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('OSRM rutiranje nije dostupno.');
    const data = await res.json();
    if (!data.routes || !data.routes[0]) throw new Error('Nije pronađena cestovna ruta.');
    const rt = data.routes[0];
    return {
      distanceKm: +(rt.distance / 1000).toFixed(2),
      durationMin: Math.max(1, Math.round(rt.duration / 60)),
      coords: rt.geometry.coordinates.map(([lng, lat]) => [+lat.toFixed(5), +lng.toFixed(5)])
    };
  }

  return { render, updateTheme, startPick, cancelPick, calculateOsrmRoute, getMode: () => currentMode };
})();
