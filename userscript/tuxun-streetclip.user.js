// ==UserScript==
// @name         图寻 StreetCLIP 助手
// @namespace    tuxun-streetclip
// @version      0.1.0
// @description  手动触发，用本地 StreetCLIP 预测国家并自动在地图上落点；最后的选择按钮仍由你手动完成。
// @match        https://tuxun.fun/*
// @match        https://www.tuxun.fun/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(() => {
  'use strict';

  // Google Street View creates its WebGL context with preserveDrawingBuffer
  // set to false, so toDataURL()/drawImage() return an all-black frame. Force
  // the flag on for every WebGL context created after this script runs. This
  // must happen before Google Maps loads, hence @run-at document-start.
  // Install/update the script, then reload the game page once.
  const nativeGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attributes) {
    if (typeof type === 'string' && /webgl/i.test(type)) {
      attributes = Object.assign({}, attributes, { preserveDrawingBuffer: true });
    }
    return nativeGetContext.call(this, type, attributes);
  };

  const API = 'http://127.0.0.1:8765';
  const AUTO_PLACE_KEY = 'tsc:autoPlace';
  const MAX_CAPTURE_SIDE = 1024;

  const state = {
    healthy: false,
    busy: false,
    lastResult: null,
    maps: [],
  };

  // ---------------------------------------------------------------- UI

  const host = document.createElement('div');
  host.id = 'tsc-host';
  // The game's answer map lives in the bottom-right corner, so keep this panel
  // on the left to avoid covering the map and the confirm button.
  host.style.cssText =
    'position:fixed;left:16px;top:80px;z-index:2147483647;' +
    'width:320px;max-width:calc(100vw - 32px);max-height:calc(100vh - 96px);' +
    'overflow:auto;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .panel {
        font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
        color: #e8edf2; background: rgba(18, 22, 28, .96);
        border: 1px solid rgba(255,255,255,.14); border-radius: 10px;
        box-shadow: 0 12px 40px rgba(0,0,0,.45); overflow: hidden;
      }
      .head {
        display: flex; align-items: center; gap: 8px; padding: 9px 11px;
        background: rgba(255,255,255,.05); cursor: default; user-select: none;
      }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #888; flex: none; }
      .dot.ok { background: #3ecf8e; box-shadow: 0 0 6px #3ecf8e; }
      .dot.bad { background: #ef6461; }
      .title { font-weight: 600; font-size: 12px; letter-spacing: .2px; }
      .status { margin-left: auto; color: #98a2ad; font-size: 11px; }
      .collapse {
        border: 0; background: transparent; color: #98a2ad; cursor: pointer;
        font-size: 15px; line-height: 1; padding: 0 2px;
      }
      .collapse:hover { color: #fff; }
      .body { padding: 10px 11px 11px; }
      .row { display: flex; gap: 8px; align-items: center; }
      button.main {
        flex: 1; border: 0; border-radius: 7px; padding: 9px 10px;
        background: #2f6fed; color: #fff; font-weight: 600; font-size: 12px;
        cursor: pointer;
      }
      button.main:hover { background: #3b7bff; }
      button.main:disabled { opacity: .45; cursor: wait; }
      .auto { margin: 9px 0 2px; display: flex; align-items: center; gap: 6px; color: #aeb8c2; }
      .auto input { accent-color: #2f6fed; }
      .hint { color: #8b96a1; font-size: 11px; margin-top: 7px; }
      .results { margin-top: 9px; display: grid; gap: 5px; }
      .result {
        text-align: left; border: 1px solid rgba(255,255,255,.10);
        background: rgba(255,255,255,.04); color: #e8edf2;
        border-radius: 7px; padding: 6px 8px; cursor: pointer;
      }
      .result:hover { background: rgba(255,255,255,.09); }
      .result .name { font-weight: 600; }
      .result .meta { color: #8b96a1; font-size: 11px; }
      .result .bar { height: 2px; background: #2f6fed; border-radius: 2px; margin-top: 4px; }
      .log { margin-top: 9px; color: #8b96a1; font-size: 11px; min-height: 16px; }
      .log.err { color: #ff9b96; }
      .coords { color: #98a2ad; font-size: 11px; margin-top: 2px; }
    </style>
    <div class="panel">
      <div class="head">
        <span class="dot" id="dot"></span>
        <span class="title">StreetCLIP 助手</span>
        <span class="status" id="status">连接中…</span>
        <button class="collapse" id="collapse" title="收起/展开">−</button>
      </div>
      <div class="body">
        <div class="row">
          <button class="main" id="go" disabled>开始预测 (F8)</button>
        </div>
        <label class="auto">
          <input type="checkbox" id="auto" checked>
          预测后自动在地图上落点
        </label>
        <div class="hint">落点后请手动点「选择位置 / 确定选择」，脚本不会替你确认。</div>
        <div class="results" id="results"></div>
        <div class="coords" id="coords"></div>
        <div class="log" id="log"></div>
      </div>
    </div>
  `;

  const $ = (id) => shadow.getElementById(id);
  const dot = $('dot');
  const statusEl = $('status');
  const goBtn = $('go');
  const autoInput = $('auto');
  const resultsEl = $('results');
  const coordsEl = $('coords');
  const logEl = $('log');
  const bodyEl = shadow.querySelector('.body');
  const collapseBtn = $('collapse');

  collapseBtn.addEventListener('click', () => {
    const collapsed = !bodyEl.hidden;
    bodyEl.hidden = collapsed;
    collapseBtn.textContent = collapsed ? '+' : '−';
  });

  function mountPanel(attempt = 0) {
    if (document.documentElement) {
      document.documentElement.appendChild(host);
      return;
    }
    if (attempt < 50) {
      setTimeout(() => mountPanel(attempt + 1), 20);
      return;
    }
    console.error('[tuxun-streetclip] documentElement 不存在，面板未挂载');
  }
  mountPanel();

  autoInput.checked = localStorage.getItem(AUTO_PLACE_KEY) !== '0';
  autoInput.addEventListener('change', () => {
    localStorage.setItem(AUTO_PLACE_KEY, autoInput.checked ? '1' : '0');
  });

  function log(message, isError = false) {
    logEl.textContent = message;
    logEl.classList.toggle('err', isError);
    console.log('[tuxun-streetclip]', message);
  }

  function setStatus(text, ok) {
    statusEl.textContent = text;
    dot.className = 'dot' + (ok === true ? ' ok' : ok === false ? ' bad' : '');
  }

  function setBusy(busy) {
    state.busy = busy;
    goBtn.disabled = busy || !state.healthy;
    goBtn.textContent = busy ? '预测中…' : '开始预测 (F8)';
  }

  // ---------------------------------------------------------------- server

  async function fetchJson(path, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(API + path, { ...options, signal: controller.signal });
      if (!response.ok) {
        let detail = response.statusText;
        try {
          const data = await response.json();
          detail = data.detail || detail;
        } catch (_) {
          // ignore non-json error bodies
        }
        throw new Error(detail || `HTTP ${response.status}`);
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function checkHealth() {
    try {
      const data = await fetchJson('/health', { cache: 'no-store' }, 2000);
      state.healthy = data.ok === true;
      setStatus(`${data.countries} 国 · 就绪`, true);
      if (!state.busy) goBtn.disabled = false;
    } catch (error) {
      state.healthy = false;
      setStatus('模型未连接', false);
      goBtn.disabled = true;
      if (String(error).includes('503') || String(error).includes('loading')) {
        setStatus('模型加载中…', null);
      }
    }
  }

  // ---------------------------------------------------------------- capture

  function isInMapContainer(el) {
    let node = el;
    for (let i = 0; i < 14 && node; i += 1) {
      const cls = typeof node.className === 'string' ? node.className : '';
      // Do not match "mapsConsumerUiScene..." here: that is the Street View
      // panorama, not the answer map.
      if (node.id === 'map') return true;
      if (/maplibregl|leaflet|mapboxgl|mapResult|mapWrapper|mapBox|mapContainer|guess/i.test(cls)) {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  function findPanoramaCanvas() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let best = null;
    for (const canvas of document.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 300 || rect.height < 200) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) continue;
      if (isInMapContainer(canvas)) continue;
      const area = rect.width * rect.height;
      if (!best || area > best.area) best = { canvas, rect, area };
    }
    return best;
  }

  function mostlyBlack(canvas) {
    try {
      const probe = document.createElement('canvas');
      probe.width = 32;
      probe.height = 32;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0, 32, 32);
      const data = ctx.getImageData(0, 0, 32, 32).data;
      let total = 0;
      for (let i = 0; i < data.length; i += 4) {
        total += data[i] + data[i + 1] + data[i + 2];
      }
      return total / (32 * 32 * 3) < 8;
    } catch (_) {
      return false;
    }
  }

  function captureCanvas(canvas) {
    const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(canvas.width, canvas.height));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(canvas.width * scale));
    out.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = out.getContext('2d');
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return out.toDataURL('image/jpeg', 0.85);
  }

  async function grabPanorama() {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const found = findPanoramaCanvas();
    if (!found) {
      throw new Error('没找到街景画布。先确认已经进入对局且街景已加载。');
    }
    if (mostlyBlack(found.canvas)) {
      throw new Error('街景画布是黑的：WebGL 补丁没生效。装好/更新脚本后刷新页面再试。');
    }
    let dataUrl;
    try {
      dataUrl = captureCanvas(found.canvas);
    } catch (_) {
      throw new Error('抓图被浏览器安全策略阻止（canvas 被污染）。');
    }
    if (!dataUrl || dataUrl.length < 5000) {
      throw new Error('抓图失败，画布内容为空。');
    }
    return dataUrl;
  }

  // ---------------------------------------------------------------- map discovery

  function mapKindOf(value) {
    if (!value || typeof value !== 'object') return null;
    try {
      if (
        typeof value.project === 'function' &&
        typeof value.unproject === 'function' &&
        typeof value.jumpTo === 'function' &&
        typeof value.getCanvas === 'function'
      ) {
        return 'maplibre';
      }
      if (
        typeof value.latLngToContainerPoint === 'function' &&
        typeof value.setView === 'function' &&
        typeof value.getContainer === 'function'
      ) {
        return 'leaflet';
      }
      if (
        typeof value.getCenter === 'function' &&
        typeof value.setCenter === 'function' &&
        typeof value.getDiv === 'function'
      ) {
        return 'google';
      }
      if (
        typeof value.getCanvas === 'function' &&
        typeof value.getCenter === 'function' &&
        (typeof value.jumpTo === 'function' || typeof value.setView === 'function')
      ) {
        return 'generic';
      }
    } catch (_) {
      // ignore cross-origin / proxy objects
    }
    return null;
  }

  function hostOf(map) {
    try {
      return (
        (typeof map.getCanvas === 'function' && map.getCanvas()) ||
        (typeof map.getContainer === 'function' && map.getContainer()) ||
        (typeof map.getDiv === 'function' && map.getDiv()) ||
        null
      );
    } catch (_) {
      return null;
    }
  }

  function visibleHost(map) {
    const el = hostOf(map);
    if (!el || !el.getBoundingClientRect) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 150 || rect.height < 100) return null;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
      return null;
    }
    return { el, rect };
  }

  function getFiber(el) {
    if (!el) return null;
    try {
      for (const key of Object.keys(el)) {
        if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
          return el[key];
        }
      }
    } catch (_) {
      // ignore
    }
    return null;
  }

  function reactRoots() {
    const roots = [];
    for (const el of [document.getElementById('root'), document.body, document.documentElement]) {
      if (!el) continue;
      try {
        for (const key of Object.keys(el)) {
          if (key.startsWith('__reactContainer$')) {
            roots.push(el[key]);
          } else if (key.startsWith('__reactFiber$')) {
            let fiber = el[key];
            let guard = 0;
            while (fiber.return && guard < 400) {
              fiber = fiber.return;
              guard += 1;
            }
            roots.push(fiber);
          }
        }
      } catch (_) {
        // ignore
      }
    }
    return roots;
  }

  const MAP_KEYS = [
    'map',
    'mapInstance',
    'mapbox',
    'mapRef',
    '_map',
    'mapObj',
    'mMap',
    'instance',
  ];

  function inspectForMap(value, add) {
    const kind = mapKindOf(value);
    if (kind) {
      add(value, kind);
      return true;
    }
    if (!value || typeof value !== 'object') return false;
    for (const key of MAP_KEYS) {
      let child;
      try {
        child = value[key];
      } catch (_) {
        continue;
      }
      const childKind = mapKindOf(child);
      if (childKind) {
        add(child, childKind);
        return true;
      }
      try {
        const currentKind = mapKindOf(child && child.current);
        if (currentKind) {
          add(child.current, currentKind);
          return true;
        }
      } catch (_) {
        // ignore
      }
    }
    return false;
  }

  function walkFiber(root, maxNodes, add) {
    const queue = [root];
    const seen = new Set();
    let count = 0;
    while (queue.length && count < maxNodes) {
      const fiber = queue.shift();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      count += 1;

      try {
        inspectForMap(fiber.stateNode, add);
        inspectForMap(fiber.memoizedProps, add);
      } catch (_) {
        // ignore
      }

      let hook = fiber.memoizedState;
      let hookCount = 0;
      while (hook && hookCount < 60) {
        try {
          inspectForMap(hook.memoizedState, add);
          inspectForMap(hook.memoizedState && hook.memoizedState.current, add);
        } catch (_) {
          // ignore
        }
        hook = hook.next;
        hookCount += 1;
      }

      if (fiber.child) queue.push(fiber.child);
      if (fiber.sibling) queue.push(fiber.sibling);
      if (fiber.return) queue.push(fiber.return);
    }
  }

  function discoverMaps() {
    const found = new Map();
    const add = (map, kind) => {
      if (!map || found.has(map)) return;
      if (!visibleHost(map)) return;
      found.set(map, kind);
    };

    for (const root of reactRoots()) walkFiber(root, 20000, add);

    const selector =
      'canvas, [class*="map"], [class*="Map"], [class*="leaflet"], [class*="maplibre"]';
    for (const el of document.querySelectorAll(selector)) {
      const fiber = getFiber(el);
      if (fiber) walkFiber(fiber, 6000, add);
      if (found.size > 6) break;
    }

    try {
      for (const key of Object.keys(window)) {
        if (key.startsWith('__')) continue;
        let value;
        try {
          value = window[key];
        } catch (_) {
          continue;
        }
        const kind = mapKindOf(value);
        if (kind) add(value, kind);
      }
    } catch (_) {
      // ignore
    }

    const maps = [...found.entries()].map(([map, kind]) => {
      const hostInfo = visibleHost(map);
      return { map, kind, host: hostInfo.el, rect: hostInfo.rect, area: hostInfo.rect.width * hostInfo.rect.height };
    });
    maps.sort((a, b) => b.area - a.area);
    return maps;
  }

  function getMaps() {
    for (const item of state.maps) {
      if (item.host && item.host.isConnected) return state.maps;
    }
    state.maps = discoverMaps();
    return state.maps;
  }

  // ---------------------------------------------------------------- map click

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function clickAt(clientX, clientY) {
    const target = document.elementFromPoint(clientX, clientY);
    if (!target) throw new Error('点击位置不在页面上');
    if (target === host || host.contains(target)) {
      throw new Error('目标位置被脚本面板挡住，先点右上角收起面板');
    }
    if (target.closest && target.closest('button, a, input, [role="button"]')) {
      throw new Error('点击位置被按钮挡住');
    }
    const base = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
    };
    target.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
  }

  function clickCenter(rect) {
    clickAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  function pointInside(rect, x, y, margin = 8) {
    return (
      x >= rect.left + margin &&
      x <= rect.right - margin &&
      y >= rect.top + margin &&
      y <= rect.bottom - margin
    );
  }

  async function placeWithMap(item, lat, lng) {
    const map = item.map;
    // The map expands from a small inactive box to 640x480 when the round
    // starts, so never trust the rect cached at discovery time.
    const hostInfo = visibleHost(map);
    if (!hostInfo) throw new Error('答题地图当前不可见');
    const rect = hostInfo.rect;
    item.rect = rect;

    if (item.kind === 'maplibre') {
      let point = null;
      try {
        point = map.project([lng, lat]);
      } catch (_) {
        point = null;
      }
      if (point) {
        const x = rect.left + point.x;
        const y = rect.top + point.y;
        if (pointInside(rect, x, y)) {
          clickAt(x, y);
          return 'maplibre';
        }
      }
      map.jumpTo({ center: [lng, lat] });
      await sleep(450);
      clickCenter(hostOf(map).getBoundingClientRect());
      return 'maplibre-center';
    }

    if (item.kind === 'leaflet') {
      let point = null;
      try {
        point = map.latLngToContainerPoint([lat, lng]);
      } catch (_) {
        point = null;
      }
      if (point) {
        const x = rect.left + point.x;
        const y = rect.top + point.y;
        if (pointInside(rect, x, y)) {
          clickAt(x, y);
          return 'leaflet';
        }
      }
      map.setView([lat, lng], map.getZoom(), { animate: false });
      await sleep(450);
      clickCenter(hostOf(map).getBoundingClientRect());
      return 'leaflet-center';
    }

    if (item.kind === 'google') {
      map.setCenter({ lat, lng });
      await sleep(450);
      clickCenter(hostOf(map).getBoundingClientRect());
      return 'google-center';
    }

    // generic: try every common way to move the map, then click its center
    try {
      if (typeof map.jumpTo === 'function') map.jumpTo({ center: [lng, lat] });
      else if (typeof map.setView === 'function') map.setView([lat, lng], map.getZoom ? map.getZoom() : 3, { animate: false });
      else if (typeof map.setCenter === 'function') map.setCenter({ lat, lng });
    } catch (_) {
      // ignore
    }
    await sleep(450);
    clickCenter(rect);
    return 'generic-center';
  }

  function mercatorY(lat) {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const rad = (clamped * Math.PI) / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
  }

  function parseTile(src) {
    const text = src || '';
    // Huawei/Dbank tiles look like .../getTile/26.10.26.17/{z}/{x}/{y}/...
    const versioned = /\/getTile\/\d+(?:\.\d+){1,3}\/(\d+)\/(\d+)\/(\d+)\//.exec(text);
    const plain = versioned || /\/getTile\/(\d+)\/(\d+)\/(\d+)\//.exec(text);
    if (!plain) return null;
    return { z: Number(plain[1]), x: Number(plain[2]), y: Number(plain[3]) };
  }

  function placeWithTiles(lat, lng) {
    const tiles = [];
    for (const img of document.images) {
      if (!/getTile|maprastertile|dbankcdn/.test(img.src || '')) continue;
      const tile = parseTile(img.src);
      if (!tile) continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) continue;
      if (!isInMapContainer(img)) continue;
      tiles.push({ ...tile, rect });
    }
    if (!tiles.length) throw new Error('没找到答题地图，先手动点吧');

    const counts = new Map();
    for (const tile of tiles) counts.set(tile.z, (counts.get(tile.z) || 0) + 1);
    const zoom = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const tile = tiles.find((item) => item.z === zoom);
    if (!tile) throw new Error('没找到当前缩放级别的地图瓦片');

    const scale = tile.rect.width / 256;
    const worldSize = 256 * 2 ** zoom;
    const worldX = ((lng + 180) / 360) * worldSize;
    const worldY = mercatorY(lat) * worldSize;
    const x = tile.rect.left + (worldX - tile.x * 256) * scale;
    const y = tile.rect.top + (worldY - tile.y * 256) * scale;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('坐标换算失败');
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
      throw new Error('目标不在当前地图视野内，请先缩小地图');
    }
    clickAt(x, y);
    return 'tile';
  }

  async function placeGuess(lat, lng) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt === 1) state.maps = [];
      const maps = getMaps();
      for (const item of maps) {
        try {
          return await placeWithMap(item, lat, lng);
        } catch (error) {
          lastError = error;
        }
      }
    }
    try {
      return placeWithTiles(lat, lng);
    } catch (error) {
      throw lastError || error;
    }
  }

  function findConfirmButton() {
    const nodes = document.querySelectorAll(
      'button, [role="button"], .ant-btn, [class*="btn"], [class*="Btn"]'
    );
    let fallback = null;
    for (const node of nodes) {
      const text = (node.textContent || '').trim();
      // The live world-mode button says 选择位置; other builds/modes use
      // 确定选择 / 确认. Match all of them and report the actual label.
      if (!/^(确定选择|确认选择|确定位置|确认位置|选择位置|确定|确认|提交)$/.test(text)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
        continue;
      }
      const disabled =
        node.disabled === true ||
        node.getAttribute('aria-disabled') === 'true' ||
        /disabled/i.test(node.className || '');
      const candidate = { node, disabled, text };
      if (!disabled) return candidate;
      if (!fallback) fallback = candidate;
    }
    return fallback;
  }

  function highlightConfirm() {
    const button = findConfirmButton();
    if (!button || button.disabled) return null;
    const { node, text } = button;
    const previousOutline = node.style.outline;
    const previousOffset = node.style.outlineOffset;
    node.style.outline = '3px solid #3ecf8e';
    node.style.outlineOffset = '2px';
    setTimeout(() => {
      node.style.outline = previousOutline;
      node.style.outlineOffset = previousOffset;
    }, 3000);
    return text;
  }

  async function highlightConfirmWhenReady() {
    // React updates pickCoord after the map click; the button is disabled until
    // then, so retry briefly instead of giving up on the first frame.
    for (let i = 0; i < 8; i += 1) {
      const text = highlightConfirm();
      if (text) return text;
      await sleep(150);
    }
    return null;
  }

  // ---------------------------------------------------------------- flow

  function renderResults(result) {
    resultsEl.textContent = '';
    const items = result.topk || [result];
    items.forEach((item, index) => {
      const button = document.createElement('button');
      button.className = 'result';
      const probability = Math.round((item.probability || 0) * 1000) / 10;
      button.innerHTML =
        `<div class="name">${escapeHtml(item.country_zh || item.country)} ` +
        `<span class="meta">${probability}%</span></div>` +
        `<div class="meta">${escapeHtml(item.country)} · ${escapeHtml(item.city || '')}</div>` +
        `<div class="bar" style="width:${Math.max(2, probability)}%"></div>`;
      button.addEventListener('click', async () => {
        if (state.busy) return;
        try {
          setBusy(true);
          const method = await placeGuess(item.lat, item.lng);
          const confirm = await highlightConfirmWhenReady();
          log(
            `已落点（${method}）${confirm ? `，现在点「${confirm}」` : '，请检查标记并手动确认'}`,
            false
          );
        } catch (error) {
          log(String(error.message || error), true);
        } finally {
          setBusy(false);
        }
      });
      resultsEl.appendChild(button);
      if (index === 0) {
        coordsEl.textContent = `${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}`;
      }
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  async function run() {
    if (state.busy) return;
    if (!state.healthy) {
      log('模型还没连上，先启动本地服务。', true);
      return;
    }
    setBusy(true);
    log('正在抓图…');
    try {
      const dataUrl = await grabPanorama();
      log('正在预测…');
      const result = await fetchJson('/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl, top_k: 3 }),
      });
      state.lastResult = result;
      renderResults(result);
      log(`预测完成：${result.country_zh || result.country} ${(result.probability * 100).toFixed(1)}%`);

      if (autoInput.checked) {
        const method = await placeGuess(result.lat, result.lng);
        const confirm = await highlightConfirmWhenReady();
        log(
          `已落点（${method}）${confirm ? `，现在点「${confirm}」` : '，请检查标记并手动确认'}`,
          false
        );
      } else {
        log('已显示结果；点上方候选或手动落点。');
      }
    } catch (error) {
      log(String(error.message || error), true);
    } finally {
      setBusy(false);
    }
  }

  goBtn.addEventListener('click', run);
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'F8' || event.repeat) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const active = document.activeElement;
      const tag = (active && active.tagName) || '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (active && active.isContentEditable)) return;
      event.preventDefault();
      run();
    },
    true
  );

  checkHealth();
  setInterval(checkHealth, 20000);
})();
