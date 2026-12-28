/* Cargo shared map helpers. Uses Leaflet + OpenStreetMap tiles when they load.
   If Leaflet is not available (no internet), it draws a simple fallback map so
   pickup, drop-off and driver points still work. Exposes window.CargoMap. */
(() => {
  'use strict';

  const DELHI = { lat: 28.6139, lng: 77.209 };
  const TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
  const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function hasLeaflet() {
    return Boolean(window.L && typeof window.L.map === 'function');
  }

  // ------------------------------------------------------------------ Leaflet map

  function leafletMap(el, opts) {
    const L = window.L;
    el.classList.add('cargo-map', 'leaflet-host');
    const map = L.map(el, {
      zoomControl: opts.zoomControl !== false,
      scrollWheelZoom: opts.scrollWheelZoom === true,
      attributionControl: true,
      tap: true,
      // No async zoom fade: the map can close at any time on screen change.
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    });
    map.setView(opts.center || DELHI, opts.zoom ?? 13);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTR }).addTo(map);

    const group = L.layerGroup().addTo(map);
    let pickCb = null;
    map.on('click', (e) => {
      if (pickCb) pickCb({ lat: e.latlng.lat, lng: e.latlng.lng });
    });

    function pinIcon(kind, html) {
      return L.divIcon({
        className: 'cm-icon',
        html: `<div class="cm-pin cm-pin-${kind}">${html}</div>`,
        iconSize: [34, 44],
        iconAnchor: [17, 42],
        popupAnchor: [0, -40],
      });
    }

    const badge = (text) => `<span class="cm-pin-badge">${text}</span>`;
    const truckSvg =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>';

    const markers = { pickup: null, dropoff: null, me: null, driver: null, place: null };
    let requestLayer = L.layerGroup().addTo(map);
    const requestMarkers = new Map();

    function setMarker(kind, point, icon, popup) {
      const prev = markers[kind];
      if (prev) {
        map.removeLayer(prev);
        markers[kind] = null;
      }
      if (!point) return;
      const marker = L.marker([point.lat, point.lng], { icon, interactive: Boolean(popup), keyboard: false });
      if (popup) marker.bindPopup(popup, { closeButton: false, offset: [0, -4] });
      marker.addTo(map);
      markers[kind] = marker;
    }

    const icons = {
      pickup: pinIcon('a', badge('A')),
      dropoff: pinIcon('b', badge('B')),
      driver: pinIcon('driver', badge(truckSvg)),
      place: pinIcon('place', badge('\u25cf')),
      me: L.divIcon({ className: 'cm-icon', html: '<div class="cm-me"><span></span></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    };

    const api = {
      kind: 'leaflet',
      onPick(cb) {
        pickCb = cb;
      },
      setPickup(point, popup) {
        setMarker('pickup', point, icons.pickup, popup || (point ? `<strong>Pickup</strong><br>${esc(point.address || 'Pickup point')}` : null));
      },
      setDropoff(point, popup) {
        setMarker('dropoff', point, icons.dropoff, popup || (point ? `<strong>Drop-off</strong><br>${esc(point.address || 'Drop-off point')}` : null));
      },
      setMe(point) {
        setMarker('me', point, icons.me, null);
      },
      setPlace(point, popup) {
        setMarker('place', point, icons.place, popup || (point ? `<strong>Saved place</strong><br>${esc(point.address || '')}` : null));
      },
      setDriver(point) {
        const prev = markers.driver;
        if (prev) {
          if (point) {
            prev.setLatLng([point.lat, point.lng]);
            return;
          }
          map.removeLayer(prev);
          markers.driver = null;
          return;
        }
        if (!point) return;
        const marker = L.marker([point.lat, point.lng], { icon: icons.driver, interactive: false, keyboard: false, zIndexOffset: 500 });
        marker.addTo(map);
        markers.driver = marker;
      },
      setRequests(list) {
        const items = list || [];
        const keep = new Set(items.map((r) => r.id));
        for (const [id, marker] of requestMarkers) {
          if (!keep.has(id)) {
            requestLayer.removeLayer(marker);
            requestMarkers.delete(id);
          }
        }
        for (const r of items) {
          if (requestMarkers.has(r.id)) continue;
          const marker = L.marker([r.lat, r.lng], {
            icon: pinIcon('req', badge(truckSvg)),
            zIndexOffset: 200,
            keyboard: false,
          });
          const node = document.createElement('div');
          node.className = 'cm-popup';
          const strong = document.createElement('strong');
          strong.textContent = r.title || 'Customer pickup';
          node.appendChild(strong);
          if (r.lines) {
            for (const line of r.lines) {
              const p = document.createElement('div');
              p.textContent = line;
              node.appendChild(p);
            }
          }
          marker.bindPopup(node, { closeButton: false, offset: [0, -6] });
          marker.addTo(requestLayer);
          requestMarkers.set(r.id, marker);
        }
      },
      fit(points, { padding = 40, maxZoom = 15, singleZoom = 14 } = {}) {
        const pts = (points || []).filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
        if (pts.length === 0) return;
        if (pts.length === 1) {
          map.setView([pts[0].lat, pts[0].lng], Math.min(singleZoom, maxZoom));
          return;
        }
        map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), { padding: [padding, padding], maxZoom });
      },
      panTo(point, zoom) {
        if (point) map.setView([point.lat, point.lng], zoom || map.getZoom(), { animate: true });
      },
      invalidate() {
        setTimeout(() => {
          try {
            map.invalidateSize();
          } catch {
            /* the map closed before the refresh */
          }
        }, 30);
      },
      destroy() {
        try {
          map.remove();
        } catch {
          /* the map is already closed */
        }
      },
    };
    return api;
  }

  // ------------------------------------------------------------------ fallback map (no tiles)

  function fallbackMap(el, opts) {
    el.classList.add('cargo-map', 'cargo-map-fallback');
    const root = document.createElement('div');
    root.className = 'cm-fallback';
    root.innerHTML = '<div class="cm-fallback-note">Map tiles are offline. Points still work.</div>';
    el.replaceChildren(root);
    let pickCb = null;
    let me = null;
    let pickup = null;
    let dropoff = null;
    let driver = null;
    let place = null;
    let requests = [];
    let bounds = null;

    function computeBounds() {
      const pts = [pickup, dropoff, driver, me, place, ...requests].filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
      if (pts.length === 0) {
        const c = opts.center || DELHI;
        bounds = { minLat: c.lat - 0.02, maxLat: c.lat + 0.02, minLng: c.lng - 0.02, maxLng: c.lng + 0.02 };
        return;
      }
      let minLat = Infinity; let maxLat = -Infinity; let minLng = Infinity; let maxLng = -Infinity;
      for (const p of pts) {
        minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
        minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
      }
      const padLat = Math.max((maxLat - minLat) * 0.25, 0.006);
      const padLng = Math.max((maxLng - minLng) * 0.25, 0.006);
      bounds = { minLat: minLat - padLat, maxLat: maxLat + padLat, minLng: minLng - padLng, maxLng: maxLng + padLng };
    }

    function toPercent(p) {
      const x = ((p.lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * 100;
      const y = ((bounds.maxLat - p.lat) / (bounds.maxLat - bounds.minLat)) * 100;
      return { x: Math.max(3, Math.min(97, x)), y: Math.max(5, Math.min(95, y)) };
    }

    function fromEvent(ev) {
      const rect = root.getBoundingClientRect();
      const x = (ev.clientX - rect.left) / rect.width;
      const y = (ev.clientY - rect.top) / rect.height;
      const lng = bounds.minLng + x * (bounds.maxLng - bounds.minLng);
      const lat = bounds.maxLat - y * (bounds.maxLat - bounds.minLat);
      return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
    }

    function addPin(p, cls, html) {
      if (!p) return;
      const { x, y } = toPercent(p);
      const node = document.createElement('div');
      node.className = 'cm-fb-pin ' + cls;
      node.style.left = x + '%';
      node.style.top = y + '%';
      node.innerHTML = html;
      root.appendChild(node);
    }

    function render() {
      computeBounds();
      root.querySelectorAll('.cm-fb-pin').forEach((n) => n.remove());
      for (const r of requests) addPin(r, 'cm-pin-req', `<span class="cm-pin-badge">R</span>`);
      addPin(me, 'cm-fb-me', '<span></span>');
      addPin(pickup, 'cm-pin-a', '<span class="cm-pin-badge">A</span>');
      addPin(dropoff, 'cm-pin-b', '<span class="cm-pin-badge">B</span>');
      addPin(driver, 'cm-pin-driver', '<span class="cm-pin-badge">D</span>');
      addPin(place, 'cm-fb-place', '<span class="cm-pin-badge">\u25cf</span>');
    }

    root.addEventListener('click', (ev) => {
      if (pickCb) pickCb(fromEvent(ev));
    });

    return {
      kind: 'fallback',
      onPick(cb) { pickCb = cb; },
      setPickup(point) { pickup = point; render(); },
      setDropoff(point) { dropoff = point; render(); },
      setMe(point) { me = point; render(); },
      setDriver(point) { driver = point; render(); },
      setPlace(point) { place = point; render(); },
      setRequests(list) { requests = (list || []).map((r) => ({ lat: r.lat, lng: r.lng })); render(); },
      fit() { render(); },
      panTo() {},
      invalidate() {},
      destroy() { el.replaceChildren(); },
    };
  }

  function create(el, opts = {}) {
    if (!el) throw new Error('Map container is missing.');
    if (hasLeaflet() && !opts.forceFallback) return leafletMap(el, opts);
    return fallbackMap(el, opts);
  }

  // ------------------------------------------------------------------ geocoding (OpenStreetMap Nominatim)

  const geocodeCache = new Map();
  const reverseCache = new Map();

  function shortLabel(row) {
    if (row.name) return row.name;
    const parts = String(row.display_name || '').split(',').map((s) => s.trim()).filter(Boolean);
    return parts.slice(0, 2).join(', ') || 'Selected place';
  }

  async function geocode(query) {
    const q = String(query || '').trim();
    if (q.length < 3) return [];
    const key = q.toLowerCase();
    if (geocodeCache.has(key)) return geocodeCache.get(key);
    const url =
      'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=0&limit=5&accept-language=en&q=' +
      encodeURIComponent(q);
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('Address search is not available right now.');
    const rows = await res.json();
    const list = (Array.isArray(rows) ? rows : []).map((r) => ({
      label: shortLabel(r),
      address: String(r.display_name || r.name || q).slice(0, 300),
      lat: Number(r.lat),
      lng: Number(r.lon),
    })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
    geocodeCache.set(key, list);
    return list;
  }

  async function reverseGeocode(lat, lng) {
    const key = lat.toFixed(5) + ',' + lng.toFixed(5);
    if (reverseCache.has(key)) return reverseCache.get(key);
    const url =
      'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=0&accept-language=en&lat=' +
      encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng);
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('Could not read the address for this point.');
    const row = await res.json();
    const address = String((row && row.display_name) || '').slice(0, 300);
    if (!address) throw new Error('Could not read the address for this point.');
    reverseCache.set(key, address);
    return address;
  }

  // Escape leaves full-screen map mode. The map button updates its own state.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (document.querySelector('.modal')) return;
    const button = document.querySelector('.map-card.map-fullscreen .map-fullscreen-btn');
    if (button) button.click();
  });

  window.CargoMap = {
    DELHI,
    create,
    hasLeaflet,
    geocode,
    reverseGeocode,
  };
})();
