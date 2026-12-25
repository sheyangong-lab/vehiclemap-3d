/* VehicleMap 3D: Sable physics structures on BlueMap
 * - renders block models from vehiclemap/live.json
 * - extrapolates + smooths motion from velocity/angularVelocity
 * - flat view: green compass ring + speed label when close
 * - exclamation POI when far; hidden when close
 * - injects structures into the player list for camera follow
 */
(function () {
  'use strict';

  const DIM_TO_MAP = {
    'minecraft:overworld': 'world',
    'minecraft:the_nether': 'world_the_nether',
    'minecraft:the_end': 'world_the_end'
  };
  const DATA_URL = new URL('vehiclemap/live.json', window.location.href).href;
  const MATERIALS_URL = new URL('vehiclemap/materials.json', window.location.href).href;
  const TEX_BASE_URL = new URL('vehiclemap/tex/', window.location.href).href;
  const MODELS_BASE_URL = new URL('vehiclemap/models/', window.location.href).href;

  const STRUCTURE_MARKER_PREFIX = 'vehiclemap-structure-';
  const STRUCTURE_ICON_NAME = 'vehiclemap-structure';
  const COMPASS_COLOR = 0x39ff14;

  const POLL_INTERVAL_MS = 320;
  const SMOOTH_TAU = 0.085;
  const SNAP_DISTANCE = 48;
  const SNAP_ANGLE = 1.6;
  const MAX_PREDICT_AGE = 2.0;
  const MIN_PREDICT_AGE = -0.5;
  const CLOCK_LEAD_MS = 120;
  const CLOCK_WINDOW_MS = 20000;

  const POI_DIST_FACTOR = 4.0;
  const POI_DIST_PAD = 10.0;
  const RING_PAD_FACTOR = 1.12;
  const RING_PAD_ADD = 1.0;

  const FOLLOW_ANIM_MS = 480;
  const LIST_SYNC_INTERVAL_MS = 150;

  const MATERIAL_TILE = 16;
  const MATERIAL_PAD = 8;
  const MATERIAL_CELL = MATERIAL_TILE + MATERIAL_PAD * 2;
  const MATERIAL_REFRESH_DELAY_MS = 45;
  const BUILD_VERSION = '20261225-attach2';

  function boot() {
    const BM = window.BlueMap;
    const app = window.bluemap;
    if (!BM || !app || !app.mapViewer || !BM.Three || !app.mapViewer.markers) {
      setTimeout(boot, 500);
      return;
    }
    if (window.__vehiclemap3d && window.__vehiclemap3d.__booted) return;

    const THREE = BM.Three;
    const mapViewer = app.mapViewer;
    const root = new THREE.Group();
    root.name = 'vehiclemap-3d-models';
    mapViewer.markers.add(root);

    const overlay = createOverlay(mapViewer);
    injectStyles();

    const bodyEntries = new Map(); // body uuid -> BodyEntry
    const attachmentEntries = new Map(); // contraption attachment uuid -> BodyEntry
    let groups = new Map();        // groupId (leader uuid) -> GroupEntry
    const palCache = new Map();
    let clockOffsetMs = null;
    const skewSamples = [];
    let lastAppliedServerTime = null;
    let lastUpdateWall = 0;
    let lastListSyncWall = 0;
    let lastListSyncMapId = null;
    let lastFramePerf = 0;
    let refreshInFlight = false;
    let vehicleFollow = null;
    let lastLoggedAttachmentCount = -1;

    const tmpAxis = new THREE.Vector3();
    const tmpOffset = new THREE.Vector3();
    const tmpDeltaQ = new THREE.Quaternion();
    const tmpCorner = new THREE.Vector3();
    const tmpFwd = new THREE.Vector3();
    const tmpCenter = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();
    const tmpEdge = new THREE.Vector3();
    const tmpRight = new THREE.Vector3();
    const tmpDir = new THREE.Vector3();
    const tmpCross = new THREE.Vector3();

    const modelMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: false,
      depthTest: true,
      depthWrite: true
    });
    // Textured blocks use the real block PNGs in a runtime atlas; alphaTest handles
    // glass/leaves cutouts without switching the whole structure to blended transparency.
    const texturedModelMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: false,
      alphaTest: 0.5,
      depthTest: true,
      depthWrite: true
    });

    let materialManifest = null;
    let materialManifestPromise = null;
    const blockModelCache = new Map(); // block id -> {status, data, parsed}
    let pendingBlockModelLoads = 0;
    const textureCache = new Map(); // encoded texture URL -> {status, image}
    let materialAtlas = null;       // {key, texture, rects, white, count, width}
    let materialRefreshTimer = null;
    let materialsRevision = 0;
    let atlasSupported = (typeof THREE.CanvasTexture === 'function');

    const compassTexture = createCompassTexture();
    const compassMat = new THREE.MeshBasicMaterial({
      color: COMPASS_COLOR,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    const compassDimMat = new THREE.MeshBasicMaterial({
      color: COMPASS_COLOR,
      transparent: true,
      opacity: 0.65,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    const compassMapMat = new THREE.MeshBasicMaterial({
      map: compassTexture || null,
      color: compassTexture ? 0xffffff : COMPASS_COLOR,
      transparent: true,
      opacity: 0.97,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    const planeGeo = (typeof THREE.PlaneGeometry === 'function') ? new THREE.PlaneGeometry(2, 2) : null;
    // Fallback ring/ticks if CanvasTexture is unavailable
    const ringGeo = new THREE.RingGeometry(0.985, 1.0, 96);
    const tickLongGeo = new THREE.BoxGeometry(0.012, 0.002, 0.11);
    const tickShortGeo = new THREE.BoxGeometry(0.009, 0.002, 0.06);
    // Refined pointer: kite head + short tail stem (points local +Z; rotated to model forward)
    const arrowGeo = new THREE.BufferGeometry();
    arrowGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array([
      0, 0, 1.045, -0.062, 0, 0.858, 0, 0, 0.908,
      0, 0, 1.045, 0, 0, 0.908, 0.062, 0, 0.858,
      0, 0, 0.875, -0.013, 0, 0.795, 0.013, 0, 0.795
    ]), 3));
    if (typeof arrowGeo.computeBoundingSphere === 'function') arrowGeo.computeBoundingSphere();

    // ---------------------------------------------------------------------
    // DOM / overlay helpers
    // ---------------------------------------------------------------------
    function createOverlay(mv) {
      const canvas = mv.renderer && mv.renderer.domElement;
      const host = (canvas && canvas.parentElement) || mv.rootElement || document.body;
      const el = document.createElement('div');
      el.id = 'vehiclemap-overlay';
      el.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:5000;';
      host.appendChild(el);
      return el;
    }

    function injectStyles() {
      if (document.getElementById('vehiclemap3d-style')) return;
      const style = document.createElement('style');
      style.id = 'vehiclemap3d-style';
      style.textContent = ''
        + '.vm-label{position:absolute;display:none;box-sizing:border-box;min-width:130px;padding:7px 10px 7px 11px;'
        + 'background:rgba(13,15,14,.84);border:1px solid rgba(255,255,255,.16);border-left:3px solid #39ff14;'
        + 'border-radius:4px;color:#f4f7f4;font:12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;'
        + 'white-space:nowrap;pointer-events:none;text-shadow:0 1px 2px rgba(0,0,0,.65);box-shadow:0 4px 14px rgba(0,0,0,.35);}'
        + '.vm-label-name{max-width:250px;overflow:hidden;text-overflow:ellipsis;font-size:13px;font-weight:600;'
        + 'letter-spacing:.2px;margin-bottom:1px;}'
        + '.vm-label-speed{font-variant-numeric:tabular-nums;color:#6dff60;font-weight:600;}'
        + '.vm-label-meta{font-variant-numeric:tabular-nums;color:rgba(244,247,244,.68);font-size:11px;margin-top:1px;}';
      (document.head || document.documentElement).appendChild(style);
    }

    function createCompassTexture() {
      if (typeof THREE.CanvasTexture !== 'function') return null;
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
      let canvas, ctx;
      try {
        canvas = document.createElement('canvas');
        canvas.width = 1024;
        canvas.height = 1024;
        ctx = canvas.getContext && canvas.getContext('2d');
      } catch (e) {
        return null;
      }
      if (!ctx) return null;

      const S = 1024;
      const C = S / 2;
      const R = S / 2;
      const DEG = Math.PI / 180;
      const GREEN = '#39ff14';
      ctx.clearRect(0, 0, S, S);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = GREEN;
      ctx.fillStyle = GREEN;
      ctx.shadowColor = 'rgba(0,0,0,0.7)';
      ctx.shadowBlur = 5;

      // Double outer ring
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(C, C, 0.95 * R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(C, C, 0.931 * R, 0, Math.PI * 2);
      ctx.stroke();
      // Inner thin reference ring
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(C, C, 0.815 * R, 0, Math.PI * 2);
      ctx.stroke();

      // Fine ticks every 5 degrees; longer / heavier at 15, 45 and 90 degrees
      for (let deg = 0; deg < 360; deg += 5) {
        const a = (-90 + deg) * DEG;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        let inner, lw, alpha;
        if (deg % 90 === 0) {
          inner = 0.842; lw = 5.4; alpha = 0.98;
        } else if (deg % 45 === 0) {
          inner = 0.862; lw = 4.0; alpha = 0.9;
        } else if (deg % 15 === 0) {
          inner = 0.885; lw = 3.0; alpha = 0.78;
        } else {
          inner = 0.904; lw = 1.9; alpha = 0.55;
        }
        ctx.globalAlpha = alpha;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(C + ca * inner * R, C + sa * inner * R);
        ctx.lineTo(C + ca * 0.925 * R, C + sa * 0.925 * R);
        ctx.stroke();
      }

      // Cardinal letters N/E/S/W and degree numerals every 30 degrees
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let deg = 0; deg < 360; deg += 30) {
        const a = (-90 + deg) * DEG;
        const rad = 0.725 * R;
        const x = C + Math.cos(a) * rad;
        const y = C + Math.sin(a) * rad;
        ctx.save();
        ctx.shadowBlur = 4;
        ctx.globalAlpha = 1;
        if (deg % 90 === 0) {
          const letters = ['N', 'E', 'S', 'W'];
          ctx.font = '700 36px "Segoe UI",Arial,"Microsoft YaHei",sans-serif';
          ctx.fillText(letters[deg / 90], x, y + 1);
        } else {
          ctx.globalAlpha = 0.78;
          ctx.font = '600 19px "Segoe UI",Arial,"Microsoft YaHei",sans-serif';
          const label = (deg < 100 ? '0' : '') + deg;
          ctx.fillText(label, x, y + 1);
        }
        ctx.restore();
      }

      const tex = new THREE.CanvasTexture(canvas);
      // BlueMap renders with linear output encoding; keep canvas sRGB values as-is
      if (THREE.LinearFilter !== undefined) tex.magFilter = THREE.LinearFilter;
      if (THREE.LinearMipmapLinearFilter !== undefined) tex.minFilter = THREE.LinearMipmapLinearFilter;
      if (THREE.ClampToEdgeWrapping !== undefined) {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
      }
      const renderer = mapViewer && mapViewer.renderer;
      if (renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function') {
        try { tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); } catch (e) { /* ignore */ }
      }
      tex.needsUpdate = true;
      return tex;
    }

    function createGroupLabel() {
      const el = document.createElement('div');
      el.className = 'vm-label';
      el.style.display = 'none';
      const nameEl = document.createElement('div');
      nameEl.className = 'vm-label-name';
      const speedEl = document.createElement('div');
      speedEl.className = 'vm-label-speed';
      const metaEl = document.createElement('div');
      metaEl.className = 'vm-label-meta';
      el.appendChild(nameEl);
      el.appendChild(speedEl);
      el.appendChild(metaEl);
      overlay.appendChild(el);
      return { el: el, nameEl: nameEl, speedEl: speedEl, metaEl: metaEl };
    }

    // ---------------------------------------------------------------------
    // Small math / model helpers
    // ---------------------------------------------------------------------
    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

    function isFiniteNum(v) { return typeof v === 'number' && isFinite(v); }

    function validVec3(a) {
      return Array.isArray(a) && a.length >= 3
        && isFinite(+a[0]) && isFinite(+a[1]) && isFinite(+a[2]);
    }

    function readVec3(a, fallback) {
      if (validVec3(a)) return new THREE.Vector3(+a[0], +a[1], +a[2]);
      return fallback || null;
    }

    function readQuat(a) {
      const q = new THREE.Quaternion();
      if (Array.isArray(a) && a.length >= 4
          && isFinite(+a[0]) && isFinite(+a[1]) && isFinite(+a[2]) && isFinite(+a[3])) {
        q.set(+a[0], +a[1], +a[2], +a[3]);
        if (q.lengthSq() < 1e-12) q.set(0, 0, 0, 1);
        else q.normalize();
      }
      return q;
    }

    function paletteColor(palette, index) {
      const p = palette && palette[index];
      if (!p || !Array.isArray(p.color)) return [0.7, 0.7, 0.7];
      return [p.color[0] / 255, p.color[1] / 255, p.color[2] / 255];
    }

    // ---------------------------------------------------------------------
    // Block materials/models: manifest -> per-block baked model JSON + PNGs
    // ---------------------------------------------------------------------
    const TINT_BLOCK_RE = /(^|_)(leaves|grass|fern|large_fern|vine|lily_pad|water|flowing_water|seagrass|tall_seagrass)$/;
    const DEG = Math.PI / 180;
    const SQRT2 = Math.SQRT2;
    // direction indices: 0 down, 1 up, 2 north, 3 south, 4 west, 5 east
    const FACE_NORMAL = [
      [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]
    ];
    // BlueMap block model face corner order for c0..c7 (min/max cube corners)
    const FACE_CORNERS = [
      [0, 2, 3, 1], // down
      [5, 7, 6, 4], // up
      [2, 0, 4, 6], // north
      [1, 3, 7, 5], // south
      [0, 1, 5, 4], // west
      [3, 2, 6, 7]  // east
    ];
    const CUBE_FACES = [
      { d: [1, 0, 0], v: [[1,0,0],[1,0,1],[1,1,1],[1,1,0]], uv: [[0,0],[1,0],[1,1],[0,1]], shade: 0.78, slot: 2 },
      { d: [-1, 0, 0], v: [[0,0,0],[0,1,0],[0,1,1],[0,0,1]], uv: [[0,0],[0,1],[1,1],[1,0]], shade: 0.68, slot: 2 },
      { d: [0, 1, 0], v: [[0,1,0],[0,1,1],[1,1,1],[1,1,0]], uv: [[0,0],[0,1],[1,1],[1,0]], shade: 1.0, slot: 0 },
      { d: [0, -1, 0], v: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], uv: [[0,0],[1,0],[1,1],[0,1]], shade: 0.52, slot: 1 },
      { d: [0, 0, 1], v: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], uv: [[0,0],[1,0],[1,1],[0,1]], shade: 0.86, slot: 2 },
      { d: [0, 0, -1], v: [[0,0,0],[0,1,0],[1,1,0],[1,0,0]], uv: [[0,0],[0,1],[1,1],[1,0]], shade: 0.62, slot: 2 }
    ];
    const CUBE_TRI = [0, 1, 2, 0, 2, 3];
    const DEFAULT_PALETTE_INFO = {
      name: '', color: [0.7, 0.7, 0.7], tint: [1, 1, 1], block: null, apps: null,
      modelReady: false, fallbackTex: null
    };

    function textureUrl(rel) {
      return TEX_BASE_URL + rel;
    }

    function isTintableBlock(name) {
      if (typeof name !== 'string') return false;
      const idx = name.indexOf(':');
      const base = idx >= 0 ? name.slice(idx + 1) : name;
      return TINT_BLOCK_RE.test(base);
    }

    function paletteTint(palette, index) {
      const c = paletteColor(palette, index);
      const m = Math.max(c[0], c[1], c[2]);
      if (!(m > 1e-6)) return [1, 1, 1];
      return [c[0] / m, c[1] / m, c[2] / m];
    }

    function parseVariantCondition(cond) {
      if (!cond) return null;
      const out = {};
      const parts = String(cond).split(',');
      for (let i = 0; i < parts.length; i++) {
        const eq = parts[i].indexOf('=');
        if (eq > 0) out[parts[i].slice(0, eq)] = parts[i].slice(eq + 1);
      }
      return out;
    }

    function normalizeCondition(value) {
      if (value == null) return null;
      if (Array.isArray(value)) {
        return { or: value.map(normalizeCondition) };
      }
      if (typeof value !== 'object') return null;
      const out = {};
      for (const key in value) {
        if (key === 'OR' && Array.isArray(value[key])) {
          return { or: value[key].map(normalizeCondition) };
        }
        if (key === 'AND' && Array.isArray(value[key])) {
          return { and: value[key].map(normalizeCondition) };
        }
        if (key === 'NOT') {
          return { not: normalizeCondition(value[key]) };
        }
        out[key] = String(value[key]);
      }
      return out;
    }

    function matchCondition(cond, props) {
      if (!cond) return true;
      if (cond.or) {
        for (let i = 0; i < cond.or.length; i++) {
          if (matchCondition(cond.or[i], props)) return true;
        }
        return false;
      }
      if (cond.and) {
        for (let i = 0; i < cond.and.length; i++) {
          if (!matchCondition(cond.and[i], props)) return false;
        }
        return true;
      }
      if (cond.not) return !matchCondition(cond.not, props);
      for (const key in cond) {
        if (String(props[key]) !== cond[key]) return false;
      }
      return true;
    }

    function blockModelFileUrl(name) {
      if (typeof name !== 'string') return null;
      const idx = name.indexOf(':');
      if (idx <= 0) return null;
      const ns = name.slice(0, idx);
      const path = name.slice(idx + 1);
      if (!/^[a-z0-9_.-]+$/.test(ns) || !/^[a-z0-9_./-]+$/.test(path)) return null;
      return MODELS_BASE_URL + ns + '/' + path + '.json';
    }

    function parseBlockModelData(data) {
      function parseElements(list) {
        if (!Array.isArray(list)) return [];
        return list.map(function (el) {
          const rotData = el[6];
          const rot = Array.isArray(rotData) ? {
            axis: rotData[0] | 0,
            angle: +rotData[1] || 0,
            ox: +rotData[2] || 0,
            oy: +rotData[3] || 0,
            oz: +rotData[4] || 0,
            rescale: !!rotData[5]
          } : null;
          return [
            +el[0] || 0, +el[1] || 0, +el[2] || 0,
            +el[3] || 0, +el[4] || 0, +el[5] || 0,
            rot, Array.isArray(el[7]) ? el[7] : []
          ];
        });
      }
      const models = (Array.isArray(data.models) ? data.models : []).map(function (model) {
        if (Array.isArray(model)) return { e: parseElements(model), m: [] };
        if (!model || typeof model !== 'object') return { e: [], m: [] };
        const meshes = [];
        if (Array.isArray(model.m)) {
          for (let i = 0; i < model.m.length; i++) {
            const mg = model.m[i];
            if (!Array.isArray(mg) || mg.length < 8) continue;
            meshes.push([
              mg[0] | 0,
              Array.isArray(mg[1]) ? mg[1] : [],
              Array.isArray(mg[2]) ? mg[2] : [],
              Array.isArray(mg[3]) ? mg[3] : [],
              +mg[4] || 0, +mg[5] || 0, +mg[6] || 0,
              mg[7] !== undefined ? (mg[7] | 0) : -1
            ]);
          }
        }
        return { e: parseElements(model.e), m: meshes };
      });
      const parsed = {
        models: models,
        tex: Array.isArray(data.tex) ? data.tex : [],
        s: Array.isArray(data.s) ? data.s : null,
        f: Array.isArray(data.f) ? data.f : null,
        v: null,
        p: null
      };
      if (Array.isArray(data.v)) {
        parsed.v = [];
        for (let i = 0; i < data.v.length; i++) {
          const it = data.v[i];
          if (!Array.isArray(it) || it.length < 5) continue;
          parsed.v.push([parseVariantCondition(it[0]), it[1] | 0, +it[2] || 0, +it[3] || 0, it[4] ? 1 : 0]);
        }
      }
      if (Array.isArray(data.p)) {
        parsed.p = [];
        for (let i = 0; i < data.p.length; i++) {
          const it = data.p[i];
          if (!Array.isArray(it) || !Array.isArray(it[1])) continue;
          parsed.p.push([normalizeCondition(it[0]), it[1]]);
        }
      }
      return parsed;
    }

    function getBlockModel(name) {
      let item = blockModelCache.get(name);
      if (item) return item;
      item = { status: 'loading', data: null, parsed: null };
      blockModelCache.set(name, item);
      const url = blockModelFileUrl(name);
      if (!url) {
        item.status = 'failed';
        return item;
      }
      pendingBlockModelLoads++;
      (async function () {
        try {
          const res = await fetch(url, { cache: 'no-cache' });
          if (!res || !res.ok) throw new Error('http ' + (res && res.status));
          const data = await res.json();
          if (!data || !Array.isArray(data.models) || !Array.isArray(data.tex)) {
            throw new Error('bad block model');
          }
          item.data = data;
          item.parsed = parseBlockModelData(data);
          item.status = 'ready';
        } catch (e) {
          item.status = 'failed';
        } finally {
          pendingBlockModelLoads--;
          scheduleMaterialRefresh();
        }
      })();
      return item;
    }

    function selectBlockApps(item, props) {
      if (!item || item.status !== 'ready' || !item.parsed) return null;
      const data = item.parsed;
      if (data.s) return { block: data, apps: [data.s] };
      if (data.v) {
        for (let i = 0; i < data.v.length; i++) {
          const v = data.v[i];
          if (matchCondition(v[0], props || {})) {
            return { block: data, apps: [[v[1], v[2], v[3], v[4]]] };
          }
        }
        return { block: data, apps: [] };
      }
      if (data.p) {
        const apps = [];
        for (let i = 0; i < data.p.length; i++) {
          const part = data.p[i];
          if (!matchCondition(part[0], props || {})) continue;
          const list = part[1];
          for (let j = 0; j < list.length; j++) {
            const app = list[j];
            apps.push([app[0] | 0, +app[1] || 0, +app[2] || 0, app[3] ? 1 : 0]);
          }
        }
        return { block: data, apps: apps };
      }
      return { block: data, apps: [] };
    }

    function ensureTexture(url) {
      let item = textureCache.get(url);
      if (item) return item;
      item = { status: 'loading', image: null, url: url };
      textureCache.set(url, item);
      const ImageCtor = (typeof window !== 'undefined' && window.Image)
        ? window.Image
        : (typeof Image !== 'undefined' ? Image : null);
      if (!ImageCtor) {
        item.status = 'failed';
        return item;
      }
      let img;
      try {
        img = new ImageCtor();
      } catch (e) {
        item.status = 'failed';
        return item;
      }
      let settled = false;
      function finish(ok) {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        if (ok && (img.naturalWidth || img.width) && (img.naturalHeight || img.height)) {
          item.status = 'ready';
          item.image = img;
          scheduleMaterialRefresh();
        } else {
          item.status = 'failed';
        }
      }
      img.onload = function () { finish(true); };
      img.onerror = function () { finish(false); };
      try { img.decoding = 'async'; } catch (e) { /* ignore */ }
      try {
        img.src = url;
      } catch (e) {
        finish(false);
        return item;
      }
      if (img.complete && (img.naturalWidth || img.width) && (img.naturalHeight || img.height)) {
        finish(true);
      }
      return item;
    }

    function addActiveTextureUrls(entries, out) {
      for (const entry of entries.values()) {
        const data = entry.data;
        if (!data || !Array.isArray(data.palette)) continue;
        for (let i = 0; i < data.palette.length; i++) {
          const p = data.palette[i];
          if (!p || typeof p.name !== 'string') continue;
          const item = blockModelCache.get(p.name);
          if (!item || item.status !== 'ready') continue;
          const sel = selectBlockApps(item, p.props || {});
          if (!sel || !sel.block) continue;
          const block = sel.block;
          if (sel.apps && sel.apps.length) {
            for (let a = 0; a < sel.apps.length; a++) {
              const model = block.models[sel.apps[a][0]];
              if (!model) continue;
              for (let e = 0; e < model.e.length; e++) {
                const faces = model.e[e][7];
                for (let f = 0; f < faces.length; f++) {
                  const tx = faces[f][1];
                  if (tx >= 0 && block.tex[tx] !== undefined) {
                    out.add(textureUrl(block.tex[tx]));
                  }
                }
              }
              for (let g = 0; g < model.m.length; g++) {
                const tx = model.m[g][0];
                if (tx >= 0 && block.tex[tx] !== undefined) {
                  out.add(textureUrl(block.tex[tx]));
                }
              }
            }
          } else if (block.f) {
            for (let t = 0; t < block.f.length; t++) {
              const tx = block.f[t];
              if (tx >= 0 && block.tex[tx] !== undefined) out.add(textureUrl(block.tex[tx]));
            }
          }
        }
      }
    }

    function collectActiveTextureUrls() {
      const out = new Set();
      addActiveTextureUrls(bodyEntries, out);
      addActiveTextureUrls(attachmentEntries, out);
      return out;
    }

    function drawAtlasTile(ctx, img, sw, sh, dx, dy, tile, pad) {
      const sx = sw / tile;
      const sy = sh / tile;
      ctx.drawImage(img, 0, 0, sw, sh, dx, dy, tile, tile);
      ctx.drawImage(img, 0, 0, sx, sh, dx - pad, dy, pad, tile);
      ctx.drawImage(img, sw - sx, 0, sx, sh, dx + tile, dy, pad, tile);
      ctx.drawImage(img, 0, 0, sw, sy, dx, dy - pad, tile, pad);
      ctx.drawImage(img, 0, sh - sy, sw, sy, dx, dy + tile, tile, pad);
      ctx.drawImage(img, 0, 0, sx, sy, dx - pad, dy - pad, pad, pad);
      ctx.drawImage(img, sw - sx, 0, sx, sy, dx + tile, dy - pad, pad, pad);
      ctx.drawImage(img, 0, sh - sy, sx, sy, dx - pad, dy + tile, pad, pad);
      ctx.drawImage(img, sw - sx, sh - sy, sx, sy, dx + tile, dy + tile, pad, pad);
    }

    function scheduleMaterialRefresh() {
      if (materialRefreshTimer !== null) return;
      const run = function () {
        materialRefreshTimer = null;
        if (pendingBlockModelLoads > 0) {
          scheduleMaterialRefresh();
          return;
        }
        const changed = rebuildMaterialAtlas();
        if (!changed) {
          materialsRevision++;
          rebuildAllBodyGeometry();
        }
      };
      if (typeof setTimeout === 'function') {
        materialRefreshTimer = setTimeout(run, MATERIAL_REFRESH_DELAY_MS);
      } else {
        Promise.resolve().then(run);
      }
    }

    function rebuildMaterialAtlas() {
      if (!materialManifest || materialManifest.version !== 3 || !atlasSupported
          || typeof document.createElement !== 'function') return false;
      const active = collectActiveTextureUrls();
      const ready = [];
      for (const url of active) {
        const item = textureCache.get(url);
        if (item && item.status === 'ready' && item.image) ready.push(url);
      }
      ready.sort();
      const key = ready.join('\n');
      if (materialAtlas && materialAtlas.key === key) return false;
      if (!ready.length) return false;

      let grid = 2;
      while (grid * grid < ready.length + 1) grid *= 2;
      const tile = MATERIAL_TILE;
      const pad = MATERIAL_PAD;
      const cell = MATERIAL_CELL;
      const size = grid * cell;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = (typeof canvas.getContext === 'function') ? canvas.getContext('2d') : null;
      if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.fillRect !== 'function') {
        atlasSupported = false;
        return false;
      }
      ctx.imageSmoothingEnabled = false;
      if (typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cell, cell);

      function cellRect(index) {
        const cx = (index % grid) * cell;
        const cy = Math.floor(index / grid) * cell;
        return {
          cx: cx,
          cy: cy,
          u0: (cx + pad) / size,
          u1: (cx + pad + tile) / size,
          v0: 1 - (cy + pad + tile) / size,
          v1: 1 - (cy + pad) / size
        };
      }

      const white = cellRect(0);
      const rects = new Map();
      let placed = 0;
      for (let i = 0; i < ready.length; i++) {
        const url = ready[i];
        const item = textureCache.get(url);
        const img = item && item.image;
        if (!img) continue;
        const iw = img.naturalWidth || img.width || tile;
        const ih = img.naturalHeight || img.height || tile;
        const sw = iw;
        const sh = (ih >= iw && ih % iw === 0) ? iw : ih;
        if (!(sw > 0) || !(sh > 0)) continue;
        const rect = cellRect(placed + 1);
        drawAtlasTile(ctx, img, sw, sh, rect.cx + pad, rect.cy + pad, tile, pad);
        rects.set(url, rect);
        placed++;
      }
      if (!placed) return false;

      const tex = new THREE.CanvasTexture(canvas);
      if (THREE.NearestFilter !== undefined) tex.magFilter = THREE.NearestFilter;
      else if (THREE.LinearFilter !== undefined) tex.magFilter = THREE.LinearFilter;
      if (THREE.LinearMipmapLinearFilter !== undefined) tex.minFilter = THREE.LinearMipmapLinearFilter;
      if (THREE.ClampToEdgeWrapping !== undefined) {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
      }
      tex.generateMipmaps = true;
      const renderer = mapViewer && mapViewer.renderer;
      if (renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function') {
        try { tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); } catch (e) { /* ignore */ }
      }
      tex.needsUpdate = true;

      const old = materialAtlas;
      materialAtlas = {
        key: key,
        texture: tex,
        rects: rects,
        white: white,
        count: placed,
        width: size,
        height: size
      };
      texturedModelMaterial.map = tex;
      texturedModelMaterial.needsUpdate = true;
      if (old && old.texture && typeof old.texture.dispose === 'function') old.texture.dispose();
      materialsRevision++;
      rebuildAllBodyGeometry();
      return true;
    }

    function loadMaterialManifest() {
      if (materialManifestPromise) return materialManifestPromise;
      materialManifestPromise = (async function () {
        try {
          const res = await fetch(MATERIALS_URL, { cache: 'no-cache' });
          if (!res || !res.ok) return;
          const data = await res.json();
          if (!data || data.version !== 3) return;
          materialManifest = data;
          materialsRevision++;
          rebuildAllBodyGeometry();
        } catch (e) {
          // keep flat MapColor fallback when the manifest is unavailable
        }
      })();
      return materialManifestPromise;
    }

    function collectPaletteBlockInfo(palette) {
      const infos = new Array(palette.length);
      const useManifest = !!(materialManifest && materialManifest.version === 3);
      const useAtlas = !!(materialAtlas && materialAtlas.rects && materialAtlas.white);
      let needsRefresh = false;

      function checkTexture(url) {
        const t = ensureTexture(url);
        if (t.status === 'ready' && (!useAtlas || !materialAtlas.rects.has(url))) {
          if (atlasSupported) needsRefresh = true;
        }
      }

      for (let i = 0; i < palette.length; i++) {
        const p = palette[i] || {};
        const name = typeof p.name === 'string' ? p.name : '';
        const info = {
          name: name,
          color: paletteColor(palette, i),
          tint: [1, 1, 1],
          block: null,
          apps: null,
          modelReady: false,
          fallbackTex: null
        };
        if (isTintableBlock(name)) info.tint = paletteTint(palette, i);
        if (useManifest && name) {
          const item = getBlockModel(name);
          if (item.status === 'ready' && item.parsed) {
            const sel = selectBlockApps(item, p.props || {});
            if (sel && sel.block) {
              info.block = sel.block;
              info.apps = sel.apps || [];
              info.modelReady = true;
              if (info.apps.length) {
                for (let a = 0; a < info.apps.length; a++) {
                  const model = info.block.models[info.apps[a][0]];
                  if (!model) continue;
                  for (let e = 0; e < model.e.length; e++) {
                    const faces = model.e[e][7];
                    for (let f = 0; f < faces.length; f++) {
                      const tx = faces[f][1];
                      if (tx >= 0 && info.block.tex[tx] !== undefined) {
                        checkTexture(textureUrl(info.block.tex[tx]));
                      }
                    }
                  }
                  for (let g = 0; g < model.m.length; g++) {
                    const tx = model.m[g][0];
                    if (tx >= 0 && info.block.tex[tx] !== undefined) {
                      checkTexture(textureUrl(info.block.tex[tx]));
                    }
                  }
                }
              } else if (info.block.f) {
                info.fallbackTex = [];
                for (let t = 0; t < info.block.f.length; t++) {
                  const tx = info.block.f[t];
                  if (tx >= 0 && info.block.tex[tx] !== undefined) {
                    const url = textureUrl(info.block.tex[tx]);
                    info.fallbackTex.push(url);
                    checkTexture(url);
                  } else {
                    info.fallbackTex.push(null);
                  }
                }
              }
            }
          }
        }
        infos[i] = info;
      }
      return { infos: infos, needsRefresh: needsRefresh };
    }

    function elementCorner(px, py, pz, rot, xr, yr, bx, by, bz) {
      let x = px, y = py, z = pz;
      if (rot) {
        let dx = x - rot.ox, dy = y - rot.oy, dz = z - rot.oz;
        const a = rot.angle * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        if (rot.axis === 0) {
          const ny = dy * c - dz * s;
          const nz = dy * s + dz * c;
          dy = ny; dz = nz;
        } else if (rot.axis === 1) {
          const nx = dx * c + dz * s;
          const nz = -dx * s + dz * c;
          dx = nx; dz = nz;
        } else {
          const nx = dx * c - dy * s;
          const ny = dx * s + dy * c;
          dx = nx; dy = ny;
        }
        if (rot.rescale) {
          const f = 1 + Math.abs(s) * (2 - SQRT2);
          if (rot.axis !== 0) dx *= f;
          if (rot.axis !== 1) dy *= f;
          if (rot.axis !== 2) dz *= f;
        }
        x = dx + rot.ox; y = dy + rot.oy; z = dz + rot.oz;
      }
      // pixels -> block units, then blockstate x/y rotation around block center
      let vx = x / 16 - 0.5;
      let vy = y / 16 - 0.5;
      let vz = z / 16 - 0.5;
      if (xr) {
        const a = -xr * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        const ny = vy * c - vz * s;
        const nz = vy * s + vz * c;
        vy = ny; vz = nz;
      }
      if (yr) {
        const a = -yr * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        const nx = vx * c + vz * s;
        const nz = -vx * s + vz * c;
        vx = nx; vz = nz;
      }
      return [vx + 0.5 + bx, vy + 0.5 + by, vz + 0.5 + bz];
    }

    function rotateVector(x, y, z, rot, xr, yr) {
      let vx = x, vy = y, vz = z;
      if (rot) {
        const a = rot.angle * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        if (rot.axis === 0) {
          const ny = vy * c - vz * s;
          const nz = vy * s + vz * c;
          vy = ny; vz = nz;
        } else if (rot.axis === 1) {
          const nx = vx * c + vz * s;
          const nz = -vx * s + vz * c;
          vx = nx; vz = nz;
        } else {
          const nx = vx * c - vy * s;
          const ny = vx * s + vy * c;
          vx = nx; vy = ny;
        }
      }
      if (xr) {
        const a = -xr * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        const ny = vy * c - vz * s;
        const nz = vy * s + vz * c;
        vy = ny; vz = nz;
      }
      if (yr) {
        const a = -yr * DEG;
        const c = Math.cos(a), s = Math.sin(a);
        const nx = vx * c + vz * s;
        const nz = -vx * s + vz * c;
        vx = nx; vz = nz;
      }
      return [vx, vy, vz];
    }

    function shadeForNormal(x, y, z) {
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      if (ay >= ax && ay >= az) return y >= 0 ? 1.0 : 0.52;
      if (ax >= az) return x >= 0 ? 0.78 : 0.68;
      return z >= 0 ? 0.86 : 0.62;
    }

    function applyUvLock(u, v, dir, xr, yr) {
      if (!xr && !yr) return [u, v];
      const n = FACE_NORMAL[dir];
      const xrRad = xr * DEG;
      const rotDeg = yr * (n[1] * Math.cos(xrRad) + n[2] * Math.sin(xrRad)) + xr * (1 - n[1]);
      if (!rotDeg) return [u, v];
      const a = rotDeg * DEG;
      const c = Math.cos(a), s = Math.sin(a);
      const du = u - 0.5, dv = v - 0.5;
      return [du * c - dv * s + 0.5, dv * c + du * s + 0.5];
    }

    function buildGeometry(body) {
      const palette = body.palette || [];
      const blocks = body.blocks || [];
      const count = (blocks.length / 4) | 0;
      const occ = new Map();
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        occ.set(blocks[o] + ',' + blocks[o + 1] + ',' + blocks[o + 2], blocks[o + 3]);
      }

      const prepared = collectPaletteBlockInfo(palette);
      const infos = prepared.infos;
      if (prepared.needsRefresh) scheduleMaterialRefresh();
      const useAtlas = !!(materialAtlas && materialAtlas.rects && materialAtlas.white);
      const positions = [];
      const colors = [];
      const uvs = useAtlas ? [] : null;

      function emitQuad(p0, p1, p2, p3, faceUV, r, g, b) {
        const tri = [0, 1, 2, 0, 2, 3];
        const ps = [p0, p1, p2, p3];
        for (let t = 0; t < 6; t++) {
          const k = tri[t];
          const p = ps[k];
          positions.push(p[0], p[1], p[2]);
          colors.push(r, g, b);
          if (uvs) uvs.push(faceUV[k][0], faceUV[k][1]);
        }
      }

      function appendFullCube(info, bx, by, bz) {
        const fallback = info.fallbackTex;
        for (let f = 0; f < CUBE_FACES.length; f++) {
          const face = CUBE_FACES[f];
          const nb = occ.get((bx + face.d[0]) + ',' + (by + face.d[1]) + ',' + (bz + face.d[2]));
          if (nb !== undefined) {
            const np = palette[nb];
            if (np && np.opaque) continue;
          }
          let faceUV = null;
          let r, g, b;
          if (useAtlas) {
            const url = fallback ? fallback[face.slot] : null;
            const rect = url ? materialAtlas.rects.get(url) : null;
            const textured = !!rect;
            const useRect = rect || materialAtlas.white;
            const base = textured ? info.tint : info.color;
            r = base[0] * face.shade;
            g = base[1] * face.shade;
            b = base[2] * face.shade;
            faceUV = [];
            for (let k = 0; k < 4; k++) {
              const uv = face.uv[k];
              faceUV.push([
                useRect.u0 + (useRect.u1 - useRect.u0) * uv[0],
                useRect.v0 + (useRect.v1 - useRect.v0) * uv[1]
              ]);
            }
          } else {
            r = info.color[0] * face.shade;
            g = info.color[1] * face.shade;
            b = info.color[2] * face.shade;
          }
          const ps = [];
          for (let k = 0; k < 4; k++) {
            const v = face.v[k];
            ps.push([bx + v[0], by + v[1], bz + v[2]]);
          }
          emitQuad(ps[0], ps[1], ps[2], ps[3], faceUV, r, g, b);
        }
      }

      function meshPoint(x, y, z, xr, yr, bx, by, bz) {
        let vx = x - 0.5, vy = y - 0.5, vz = z - 0.5;
        if (xr) {
          const a = -xr * DEG;
          const c = Math.cos(a), s = Math.sin(a);
          const ny = vy * c - vz * s;
          const nz = vy * s + vz * c;
          vy = ny; vz = nz;
        }
        if (yr) {
          const a = -yr * DEG;
          const c = Math.cos(a), s = Math.sin(a);
          const nx = vx * c + vz * s;
          const nz = -vx * s + vz * c;
          vx = nx; vz = nz;
        }
        return [vx + 0.5 + bx, vy + 0.5 + by, vz + 0.5 + bz];
      }

      function appendMesh(info, model, xr, yr, bx, by, bz) {
        const data = info.block;
        for (let gi = 0; gi < model.m.length; gi++) {
          const mg = model.m[gi];
          const texIdx = mg[0];
          const pos = mg[1];
          const uvData = mg[2];
          const idx = mg[3];
          if (!pos.length || !idx.length) continue;
          const url = (texIdx >= 0 && data.tex[texIdx] !== undefined)
            ? textureUrl(data.tex[texIdx]) : null;
          const rect = useAtlas && url ? materialAtlas.rects.get(url) : null;
          const textured = !!rect;
          const tintIdx = mg[7];
          const tinted = textured && (tintIdx >= 0 || isTintableBlock(info.name));
          const base = textured ? (tinted ? info.tint : [1, 1, 1]) : info.color;
          const rn = rotateVector(mg[4], mg[5], mg[6], null, xr, yr);
          const shade = shadeForNormal(rn[0], rn[1], rn[2]);
          const r = base[0] * shade;
          const g = base[1] * shade;
          const b = base[2] * shade;
          const vcount = (pos.length / 3) | 0;
          const transformed = new Array(vcount);
          for (let v = 0; v < vcount; v++) {
            const o = v * 3;
            transformed[v] = meshPoint(pos[o], pos[o + 1], pos[o + 2], xr, yr, bx, by, bz);
          }
          const useRect = textured ? rect : (useAtlas ? materialAtlas.white : null);
          for (let t = 0; t < idx.length; t++) {
            const vi = idx[t] | 0;
            const p = transformed[vi];
            if (!p) continue;
            positions.push(p[0], p[1], p[2]);
            colors.push(r, g, b);
            if (uvs) {
              const u = uvData[vi * 2] || 0;
              const v = uvData[vi * 2 + 1] || 0;
              uvs.push(
                useRect.u0 + (useRect.u1 - useRect.u0) * u,
                useRect.v1 - (useRect.v1 - useRect.v0) * v
              );
            }
          }
        }
      }

      function appendModel(info, bx, by, bz) {
        const data = info.block;
        const apps = info.apps;
        for (let ai = 0; ai < apps.length; ai++) {
          const app = apps[ai];
          const model = data.models[app[0]];
          if (!model) continue;
          const xr = app[1] || 0;
          const yr = app[2] || 0;
          const uvlock = !!app[3];
          for (let ei = 0; ei < model.e.length; ei++) {
            const el = model.e[ei];
            const fx = el[0], fy = el[1], fz = el[2];
            const tx = el[3], ty = el[4], tz = el[5];
            const rot = el[6];
            const baseCorners = [
              [fx, fy, fz], [fx, fy, tz], [tx, fy, fz], [tx, fy, tz],
              [fx, ty, fz], [fx, ty, tz], [tx, ty, fz], [tx, ty, tz]
            ];
            // Element rotation is applied once per corner; variant rotation and
            // block placement are folded in for every corner.
            const corners = new Array(8);
            for (let ci = 0; ci < 8; ci++) {
              const c = baseCorners[ci];
              corners[ci] = elementCorner(c[0], c[1], c[2], rot, xr, yr, bx, by, bz);
            }
            const faces = el[7];
            for (let fi = 0; fi < faces.length; fi++) {
              const face = faces[fi];
              const dir = face[0];
              const cullDir = face[7];
              if (cullDir >= 0) {
                const cn = FACE_NORMAL[cullDir];
                const rn = rotateVector(cn[0], cn[1], cn[2], null, xr, yr);
                const nx = Math.round(rn[0]), ny = Math.round(rn[1]), nz = Math.round(rn[2]);
                const nb = occ.get((bx + nx) + ',' + (by + ny) + ',' + (bz + nz));
                if (nb !== undefined) {
                  const np = palette[nb];
                  if (np && np.opaque) continue;
                }
              }
              const texIdx = face[1];
              const url = (texIdx >= 0 && data.tex[texIdx] !== undefined)
                ? textureUrl(data.tex[texIdx]) : null;
              const rect = useAtlas && url ? materialAtlas.rects.get(url) : null;
              const textured = !!rect;
              const tintIdx = face.length > 8 ? face[8] : -1;
              const tinted = textured && (tintIdx >= 0 || isTintableBlock(info.name));
              const base = textured ? (tinted ? info.tint : [1, 1, 1]) : info.color;
              const n0 = FACE_NORMAL[dir];
              const nWorld = rotateVector(n0[0], n0[1], n0[2], rot, xr, yr);
              const shade = shadeForNormal(nWorld[0], nWorld[1], nWorld[2]);
              const r = base[0] * shade;
              const g = base[1] * shade;
              const b = base[2] * shade;

              let faceUV = null;
              if (uvs) {
                const useRect = rect || materialAtlas.white;
                const u1 = face[2], v1 = face[3], u2 = face[4], v2 = face[5];
                const raw = [
                  [u1 / 16, v2 / 16], [u2 / 16, v2 / 16],
                  [u2 / 16, v1 / 16], [u1 / 16, v1 / 16]
                ];
                const steps = ((Math.floor((+face[6] || 0) / 90) % 4) + 4) % 4;
                faceUV = [];
                for (let k = 0; k < 4; k++) {
                  let uv = raw[(steps + k) % 4];
                  let u = uv[0], v = uv[1];
                  if (uvlock && (xr || yr)) {
                    const locked = applyUvLock(u, v, dir, xr, yr);
                    u = locked[0]; v = locked[1];
                  }
                  faceUV.push([
                    useRect.u0 + (useRect.u1 - useRect.u0) * u,
                    useRect.v1 - (useRect.v1 - useRect.v0) * v
                  ]);
                }
              }
              const ci = FACE_CORNERS[dir];
              emitQuad(corners[ci[0]], corners[ci[1]], corners[ci[2]], corners[ci[3]],
                faceUV, r, g, b);
            }
          }
          if (model.m && model.m.length) {
            appendMesh(info, model, xr, yr, bx, by, bz);
          }
        }
      }

      for (let i = 0; i < count; i++) {
        const o = i * 4;
        const x = blocks[o], y = blocks[o + 1], z = blocks[o + 2], pi = blocks[o + 3];
        const info = infos[pi] || DEFAULT_PALETTE_INFO;
        if (info.modelReady) {
          // Model matched but no multipart/variant applied for this state:
          // keep it empty instead of drawing a false full cube.
          if (info.apps && info.apps.length) appendModel(info, x, y, z);
        } else {
          appendFullCube(info, x, y, z);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      if (uvs) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      if (typeof geo.computeBoundingSphere === 'function') geo.computeBoundingSphere();
      return geo;
    }

    function computeModelBounds(body) {
      const blocks = body.blocks || [];
      const count = (blocks.length / 4) | 0;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        const x = blocks[o], y = blocks[o + 1], z = blocks[o + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (!isFinite(minX)) {
        minX = minY = minZ = 0;
        maxX = maxY = maxZ = 0;
      }
      const x0 = minX, x1 = maxX + 1;
      const y0 = minY, y1 = maxY + 1;
      const z0 = minZ, z1 = maxZ + 1;
      const corners = [
        new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y0, z0),
        new THREE.Vector3(x0, y1, z0), new THREE.Vector3(x1, y1, z0),
        new THREE.Vector3(x0, y0, z1), new THREE.Vector3(x1, y0, z1),
        new THREE.Vector3(x0, y1, z1), new THREE.Vector3(x1, y1, z1)
      ];
      return {
        center: new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2),
        corners: corners
      };
    }

    function createCompassVisual() {
      const g = new THREE.Group();
      g.name = 'vehiclemap-compass';
      g.visible = false;

      if (compassTexture && planeGeo) {
        // High-detail compass rose: double ring, 5-degree ticks, N/E/S/W + degree labels
        const planeMesh = new THREE.Mesh(planeGeo, compassMapMat);
        planeMesh.name = 'vehiclemap-compass-rose';
        planeMesh.rotation.x = -Math.PI / 2;
        planeMesh.renderOrder = 9500;
        planeMesh.frustumCulled = false;
        g.add(planeMesh);
      } else {
        const ringMesh = new THREE.Mesh(ringGeo, compassMat);
        ringMesh.rotation.x = -Math.PI / 2;
        ringMesh.renderOrder = 9500;
        ringMesh.frustumCulled = false;
        g.add(ringMesh);

        function addTick(geo, mat, x, z, rotY, order) {
          const m = new THREE.Mesh(geo, mat);
          m.position.set(x, 0, z);
          m.rotation.y = rotY;
          m.renderOrder = order;
          m.frustumCulled = false;
          g.add(m);
        }

        // 4 cardinal ticks
        addTick(tickLongGeo, compassMat, 0, -0.93, 0, 9501);
        addTick(tickLongGeo, compassMat, 0, 0.93, 0, 9501);
        addTick(tickLongGeo, compassMat, 0.93, 0, Math.PI / 2, 9501);
        addTick(tickLongGeo, compassMat, -0.93, 0, Math.PI / 2, 9501);
        // 4 diagonal ticks
        const diag = 0.925 * Math.SQRT1_2;
        addTick(tickShortGeo, compassDimMat, diag, diag, Math.PI / 4, 9501);
        addTick(tickShortGeo, compassDimMat, diag, -diag, 3 * Math.PI / 4, 9501);
        addTick(tickShortGeo, compassDimMat, -diag, diag, -Math.PI / 4, 9501);
        addTick(tickShortGeo, compassDimMat, -diag, -diag, -3 * Math.PI / 4, 9501);
      }

      const arrow = new THREE.Mesh(arrowGeo, compassMat);
      arrow.name = 'vehiclemap-compass-arrow';
      arrow.renderOrder = 9502;
      arrow.frustumCulled = false;
      g.add(arrow);
      root.add(g);

      return { group: g, arrow: arrow };
    }

    // ---------------------------------------------------------------------
    // Snapshots / smoothing
    // ---------------------------------------------------------------------
    function computeBodyTarget(entry, nowWall) {
      const s = entry.snap;
      let age;
      if (s.serverTime !== null && clockOffsetMs !== null) {
        age = (nowWall + clockOffsetMs - s.serverTime) / 1000;
      } else {
        age = (nowWall - s.receivedWall) / 1000;
      }
      age = clamp(age, MIN_PREDICT_AGE, MAX_PREDICT_AGE);

      const qTarget = s.rotation.clone();
      const ang = s.angularVelocity;
      const angLenSq = ang.lengthSq();
      if (angLenSq > 1e-10 && Math.abs(age) > 1e-6) {
        const angLen = Math.sqrt(angLenSq);
        if (angLen < 100) {
          tmpAxis.copy(ang).multiplyScalar(1 / angLen);
          tmpDeltaQ.setFromAxisAngle(tmpAxis, angLen * age);
          qTarget.copy(tmpDeltaQ).multiply(s.rotation);
        }
      }

      const originTarget = new THREE.Vector3();
      if (s.anchor && s.offset) {
        originTarget.copy(s.anchor).addScaledVector(s.velocity, age);
        tmpOffset.copy(s.offset).applyQuaternion(qTarget);
        originTarget.add(tmpOffset);
      } else {
        originTarget.copy(s.origin).addScaledVector(s.velocity, age);
      }
      return { originTarget: originTarget, qTarget: qTarget, age: age };
    }

    function updateBodyDisplay(entry, nowWall, dt) {
      if (!entry.mesh || !entry.snap) return;
      const target = computeBodyTarget(entry, nowWall);
      const scale = entry.snap.scale;
      if (!entry.initialized) {
        entry.displayOrigin.copy(target.originTarget);
        entry.displayQuat.copy(target.qTarget);
        entry.displayQuat.normalize();
        entry.displayScale.copy(scale);
        entry.initialized = true;
      } else {
        const dist = entry.displayOrigin.distanceTo(target.originTarget);
        const angle = entry.displayQuat.angleTo(target.qTarget);
        if (dist > SNAP_DISTANCE || angle > SNAP_ANGLE) {
          entry.displayOrigin.copy(target.originTarget);
          entry.displayQuat.copy(target.qTarget);
          entry.displayQuat.normalize();
          entry.displayScale.copy(scale);
        } else {
          const alpha = dt > 0 ? (1 - Math.exp(-dt / SMOOTH_TAU)) : 0;
          entry.displayOrigin.lerp(target.originTarget, alpha);
          entry.displayQuat.slerp(target.qTarget, alpha);
          entry.displayQuat.normalize();
          entry.displayScale.lerp(scale, alpha);
        }
      }
      entry.mesh.position.copy(entry.displayOrigin);
      entry.mesh.quaternion.copy(entry.displayQuat);
      entry.mesh.scale.copy(entry.displayScale);
      tmpCenter.copy(entry.localCenter).multiply(entry.displayScale)
        .applyQuaternion(entry.displayQuat).add(entry.displayOrigin);
      entry.displayCenter.copy(tmpCenter);
    }

    function updateClockOffset(serverTime, receivedWall) {
      if (serverTime === null) return;
      skewSamples.push({ obs: serverTime - receivedWall, at: receivedWall });
      const cutoff = receivedWall - CLOCK_WINDOW_MS;
      while (skewSamples.length > 0 && skewSamples[0].at < cutoff) skewSamples.shift();
      let maxObs = -Infinity;
      for (let i = 0; i < skewSamples.length; i++) {
        if (skewSamples[i].obs > maxObs) maxObs = skewSamples[i].obs;
      }
      if (!isFinite(maxObs)) return;
      const target = maxObs + CLOCK_LEAD_MS;
      if (clockOffsetMs === null || target > clockOffsetMs) {
        clockOffsetMs = target;
      } else {
        clockOffsetMs += (target - clockOffsetMs) * 0.02;
      }
    }

    // ---------------------------------------------------------------------
    // Data application
    // ---------------------------------------------------------------------
    function modelKeyFor(body) {
      return (body.modelHash !== undefined)
        ? String(body.modelHash)
        : ((body.blockCount || 0) + '|' + ((body.blocks && body.blocks.length) || 0)
           + '|' + ((body.palette && body.palette.length) || 0));
    }

    function rebuildEntryMesh(entry, body) {
      if (!entry || !body) return;
      const geo = buildGeometry(body);
      const bounds = computeModelBounds(body);
      entry.localCenter.copy(bounds.center);
      entry.corners = bounds.corners;
      const material = materialAtlas ? texturedModelMaterial : modelMaterial;
      if (entry.mesh) {
        const old = entry.mesh.geometry;
        entry.mesh.geometry = geo;
        entry.mesh.material = material;
        if (old && typeof old.dispose === 'function') old.dispose();
      } else {
        entry.mesh = new THREE.Mesh(geo, material);
        entry.mesh.name = (entry.isAttachment ? 'vehiclemap-attachment-' : 'vehiclemap-body-') + entry.uuid;
        entry.mesh.visible = false;
        root.add(entry.mesh);
      }
      entry.modelKey = modelKeyFor(body);
      entry.materialRevision = materialsRevision;
    }

    function rebuildAllBodyGeometry() {
      for (const entry of bodyEntries.values()) {
        if (entry.data) rebuildEntryMesh(entry, entry.data);
      }
      for (const entry of attachmentEntries.values()) {
        if (entry.data) rebuildEntryMesh(entry, entry.data);
      }
    }

    function applyBodySnapshot(body, receivedWall, serverTime, seen, targetEntries) {
      if (!body || typeof body.uuid !== 'string' || !body.uuid) return;
      const uuid = body.uuid;
      const entries = targetEntries || bodyEntries;
      let entry = entries.get(uuid);
      if (!entry) {
        entry = {
          uuid: uuid,
          mesh: null,
          modelKey: null,
          materialRevision: -1,
          data: null,
          snap: null,
          initialized: false,
          displayOrigin: new THREE.Vector3(),
          displayQuat: new THREE.Quaternion(),
          displayScale: new THREE.Vector3(1, 1, 1),
          displayCenter: new THREE.Vector3(),
          localCenter: new THREE.Vector3(),
          corners: [],
          onCurrentMap: false,
          isAttachment: entries === attachmentEntries
        };
        entries.set(uuid, entry);
      }

      const modelKey = modelKeyFor(body);
      if (!entry.mesh || entry.modelKey !== modelKey || entry.materialRevision !== materialsRevision) {
        rebuildEntryMesh(entry, body);
      }

      const origin = readVec3(body.origin, null);
      const anchor = readVec3(body.position, null);
      const offset = readVec3(body.originOffset, null);
      if (!origin && !anchor) throw new Error('body has neither origin nor position');

      const rotation = readQuat(body.rotation);
      let scale = readVec3(body.scale, null);
      if (!scale || scale.x === 0 || scale.y === 0 || scale.z === 0) scale = new THREE.Vector3(1, 1, 1);
      if (!origin) {
        origin.copy(anchor);
        if (offset) origin.add(tmpOffset.copy(offset).applyQuaternion(rotation));
      }

      const snapshotTime = (serverTime !== null) ? serverTime : receivedWall;
      const samplePos = anchor ? anchor.clone() : origin.clone();
      const prev = entry.snap;
      const measuredVel = new THREE.Vector3();
      if (prev && prev.samplePos && snapshotTime > prev.sampleTime) {
        const dts = (snapshotTime - prev.sampleTime) / 1000;
        if (dts > 0.02) {
          measuredVel.copy(samplePos).sub(prev.samplePos).divideScalar(dts);
          if (measuredVel.lengthSq() > 1e6) measuredVel.set(0, 0, 0);
        }
      }

      let velocity = readVec3(body.velocity, null);
      if (velocity) {
        if (velocity.lengthSq() > 1e6) velocity.set(0, 0, 0);
      } else if (measuredVel.lengthSq() > 1e-8) {
        velocity = measuredVel;
      } else {
        velocity = new THREE.Vector3();
      }

      let angularVelocity = readVec3(body.angularVelocity, null);
      if (!angularVelocity) angularVelocity = new THREE.Vector3();
      if (angularVelocity.lengthSq() > 10000) angularVelocity.set(0, 0, 0);

      entry.snap = {
        origin: origin,
        anchor: anchor,
        offset: offset,
        rotation: rotation,
        scale: scale,
        velocity: velocity,
        angularVelocity: angularVelocity,
        serverTime: serverTime,
        receivedWall: receivedWall,
        samplePos: samplePos,
        sampleTime: snapshotTime
      };
      entry.data = body;
      seen.add(uuid);

      if (!entry.initialized) {
        updateBodyDisplay(entry, receivedWall, 0);
      }
    }

    function disposeBody(entry) {
      if (entry.mesh) {
        root.remove(entry.mesh);
        if (entry.mesh.geometry && typeof entry.mesh.geometry.dispose === 'function') {
          entry.mesh.geometry.dispose();
        }
        entry.mesh = null;
      }
    }

    // ---------------------------------------------------------------------
    // Groups (connected Sable bodies share one ring / label / POI / list item)
    // ---------------------------------------------------------------------
    function updateGroupMeta(g) {
      let leader = null;
      let named = null;
      let blocks = 0;
      let mats = 0;
      let conn = 0;
      for (let i = 0; i < g.bodies.length; i++) {
        const b = g.bodies[i];
        if (b.uuid === g.id) leader = b;
        const d = b.data || {};
        if (!named && typeof d.name === 'string' && d.name.trim()) named = d.name.trim();
        blocks += Number(d.blockCount) || 0;
        const m = Number(d.materialCount) || 0;
        if (m > mats) mats = m;
        const c = Number(d.connectedCount) || 0;
        if (c > conn) conn = c;
      }
      if (!leader) leader = g.bodies[0] || null;
      if (conn < g.bodies.length) conn = g.bodies.length;
      if (!conn) conn = 1;
      const shortId = String(g.id).slice(0, 6);
      const baseName = named || ('物理结构 ' + shortId);
      g.leader = leader;
      g.baseName = baseName;
      g.listName = named ? (baseName + ' · 物理结构') : baseName;
      g.materialCount = mats;
      g.totalBlocks = blocks;
      g.connectedCount = conn;
      g.label.nameEl.textContent = baseName;
      g.label.metaEl.textContent = '材料 ' + mats + ' 种 · 方块 ' + blocks + ' · 连接 ' + conn + ' 体';
      g.labelDirty = true;
    }

    function disposeGroup(g) {
      if (g.ring && g.ring.group && g.ring.group.parent) {
        g.ring.group.parent.remove(g.ring.group);
      }
      if (g.label && g.label.el && g.label.el.parentNode) {
        g.label.el.parentNode.removeChild(g.label.el);
      }
    }

    function rebuildGroups() {
      const next = new Map();
      for (const entry of bodyEntries.values()) {
        const gid = (entry.data && entry.data.groupId) ? String(entry.data.groupId) : entry.uuid;
        let g = next.get(gid);
        if (!g) {
          g = { id: gid, bodies: [] };
          next.set(gid, g);
        }
        g.bodies.push(entry);
      }

      for (const [gid, old] of groups) {
        if (!next.has(gid)) {
          disposeGroup(old);
          if (vehicleFollow && vehicleFollow.groupId === gid) clearFollowState(true);
        }
      }

      const mapIdNow = currentMapId();
      for (const [gid, g] of next) {
        const old = groups.get(gid);
        if (old) {
          g.ring = old.ring;
          g.label = old.label;
          g.labelDirty = true;
          g.labelShown = old.labelShown;
          g.labelW = old.labelW;
          g.labelH = old.labelH;
          g.near = old.near;
          g.nearThreshold = old.nearThreshold;
          g.displayRadius = old.displayRadius;
          g.headingYaw = old.headingYaw;
          g.headingDeg = old.headingDeg;
          g.lastTextAt = old.lastTextAt;
          g.speedText = old.speedText;
          g.center = old.center;
          g.ringCenter = old.ringCenter;
          g.baseRadius = old.baseRadius;
          g.visible = old.visible;
        } else {
          g.ring = createCompassVisual();
          g.label = createGroupLabel();
          g.labelDirty = true;
          g.labelShown = false;
          g.labelW = 0;
          g.labelH = 0;
          g.near = undefined;
          g.nearThreshold = 0;
          g.displayRadius = 0;
          g.headingYaw = 0;
          g.headingDeg = 0;
          g.lastTextAt = 0;
          g.speedText = '';
          g.center = new THREE.Vector3();
          g.ringCenter = new THREE.Vector3();
          g.baseRadius = 0;
          g.visible = false;
        }
        updateGroupMeta(g);
        g.visible = !!mapIdNow && g.bodies.some(function (b) {
          return DIM_TO_MAP[b.data.dimension] === mapIdNow;
        });
        updateGroupGeometry(g, 0);
      }

      groups = next;
      syncPlayerList(Date.now(), true);
    }

    function updateGroupGeometry(g, dt) {
      if (!g.bodies.length) return;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let hasCorner = false;
      for (let i = 0; i < g.bodies.length; i++) {
        const b = g.bodies[i];
        for (let k = 0; k < b.corners.length; k++) {
          tmpCorner.copy(b.corners[k]).multiply(b.displayScale)
            .applyQuaternion(b.displayQuat).add(b.displayOrigin);
          if (tmpCorner.x < minX) minX = tmpCorner.x;
          if (tmpCorner.x > maxX) maxX = tmpCorner.x;
          if (tmpCorner.y < minY) minY = tmpCorner.y;
          if (tmpCorner.y > maxY) maxY = tmpCorner.y;
          if (tmpCorner.z < minZ) minZ = tmpCorner.z;
          if (tmpCorner.z > maxZ) maxZ = tmpCorner.z;
          hasCorner = true;
        }
      }
      if (!hasCorner) {
        const b = g.bodies[0];
        g.center.copy(b.displayCenter);
        g.ringCenter.copy(b.displayCenter);
        g.baseRadius = 1;
      } else {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const cz = (minZ + maxZ) / 2;
        g.center.set(cx, cy, cz);
        // Ring lies on the horizontal plane just below the lowest part of the structure
        g.ringCenter.set(cx, minY - 0.05, cz);
        let maxD2 = 0;
        for (let i = 0; i < g.bodies.length; i++) {
          const b = g.bodies[i];
          for (let k = 0; k < b.corners.length; k++) {
            tmpCorner.copy(b.corners[k]).multiply(b.displayScale)
              .applyQuaternion(b.displayQuat).add(b.displayOrigin);
            const dx = tmpCorner.x - cx;
            const dz = tmpCorner.z - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 > maxD2) maxD2 = d2;
          }
        }
        g.baseRadius = Math.sqrt(maxD2);
      }

      const targetRadius = g.baseRadius * RING_PAD_FACTOR + RING_PAD_ADD;
      if (!(g.displayRadius > 0)) {
        g.displayRadius = targetRadius;
      } else if (dt > 0) {
        g.displayRadius += (targetRadius - g.displayRadius) * (1 - Math.exp(-dt / 0.12));
      }

      const leader = g.leader || g.bodies[0];
      if (leader) {
        // Sable/BlueMap structures use local -Z as the forward/nose direction
        tmpFwd.set(0, 0, -1).applyQuaternion(leader.displayQuat);
        if (Math.hypot(tmpFwd.x, tmpFwd.z) > 0.03) {
          g.headingYaw = Math.atan2(tmpFwd.x, tmpFwd.z);
          let deg = Math.atan2(tmpFwd.x, -tmpFwd.z) * 180 / Math.PI;
          if (deg < 0) deg += 360;
          g.headingDeg = deg;
        }
        g.speed = leader.snap ? leader.snap.velocity.length() : 0;
      } else {
        g.speed = 0;
      }
    }

    function evaluateNear(g, dist) {
      if (!isFiniteNum(dist) || dist <= 0) dist = 300;
      const threshold = Math.max(0.5, g.baseRadius) * POI_DIST_FACTOR + POI_DIST_PAD;
      g.nearThreshold = threshold;
      if (typeof g.near !== 'boolean') {
        g.near = dist < threshold;
      } else if (g.near) {
        if (dist > threshold * 1.05) g.near = false;
      } else if (dist < threshold * 0.95) {
        g.near = true;
      }
    }

    function viewDistanceForGroup(g, cm, camera, viewState) {
      if (viewState === 'free') {
        if (camera && camera.position) return camera.position.distanceTo(g.center);
        return 300;
      }
      if (cm && isFiniteNum(cm.distance) && cm.distance > 0) return cm.distance;
      if (camera && camera.position) return camera.position.distanceTo(g.center);
      return 300;
    }

    function updateGroupLabelText(g, nowWall) {
      if (!g.label) return;
      if (nowWall - g.lastTextAt >= 120) {
        g.lastTextAt = nowWall;
        const speed = isFiniteNum(g.speed) ? g.speed : 0;
        let deg = isFiniteNum(g.headingDeg) ? g.headingDeg : 0;
        deg = ((deg % 360) + 360) % 360;
        const txt = '速度 ' + speed.toFixed(1) + ' m/s · 朝向 ' + deg.toFixed(0) + '°';
        if (txt !== g.speedText) {
          g.speedText = txt;
          g.label.speedEl.textContent = txt;
          g.labelDirty = true;
        }
      }
    }

    function hideGroupLabel(g) {
      if (!g.label) return;
      if (g.labelShown || g.label.el.style.display === 'block') {
        g.label.el.style.display = 'none';
        g.labelShown = false;
      }
    }

    function updateGroupLabel(g, camera, nowWall) {
      if (!g.label) return;
      const W = overlay.clientWidth;
      const H = overlay.clientHeight;
      if (!W || !H) {
        hideGroupLabel(g);
        return;
      }
      const ringCenter = g.ringCenter || g.center;
      tmpProj.copy(ringCenter).project(camera);
      const inFront = tmpProj.z >= -1 && tmpProj.z <= 1;
      const sx = (tmpProj.x * 0.5 + 0.5) * W;
      const sy = (-tmpProj.y * 0.5 + 0.5) * H;
      if (!inFront || sx < -W * 0.25 || sx > W * 1.25 || sy < -H * 0.25 || sy > H * 1.25) {
        hideGroupLabel(g);
        return;
      }

      tmpRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      tmpEdge.copy(ringCenter).addScaledVector(tmpRight, g.displayRadius).project(camera);
      const ex = (tmpEdge.x * 0.5 + 0.5) * W;
      const ey = (-tmpEdge.y * 0.5 + 0.5) * H;
      const ringPx = Math.hypot(ex - sx, ey - sy);

      const label = g.label;
      if (label.el.style.display !== 'block') {
        label.el.style.display = 'block';
        g.labelShown = true;
        g.labelDirty = true;
      }
      if (g.labelDirty) {
        g.labelW = label.el.offsetWidth || 180;
        g.labelH = label.el.offsetHeight || 54;
        g.labelDirty = false;
      }
      const lw = g.labelW || 180;
      const lh = g.labelH || 54;
      let left = sx + ringPx + 14;
      if (left + lw > W - 8) left = sx - ringPx - 14 - lw;
      left = clamp(left, 8, Math.max(8, W - lw - 8));
      let top = sy - lh / 2;
      top = clamp(top, 8, Math.max(8, H - lh - 8));
      label.el.style.left = left.toFixed(1) + 'px';
      label.el.style.top = top.toFixed(1) + 'px';
    }

    function getVehicleMarkerSet() {
      const markers = app.mapViewer && app.mapViewer.markers;
      if (!markers || !markers.markerSets || typeof markers.markerSets.get !== 'function') return null;
      return markers.markerSets.get('vehiclemap') || null;
    }

    function updateGroupPoi(g) {
      const ms = getVehicleMarkerSet();
      if (!ms || !ms.markers || typeof ms.markers.get !== 'function') return;
      const marker = ms.markers.get(g.id + '-info');
      if (!marker) return;
      if (marker.position && typeof marker.position.copy === 'function') {
        marker.position.copy(g.center);
      }
      const el = marker.elementObject;
      if (el) el.visible = !g.near;
    }

    // ---------------------------------------------------------------------
    // Player tracking list injection
    // ---------------------------------------------------------------------
    function getPlayerMarkerSet(create) {
      const rootSet = app.mapViewer && app.mapViewer.markers;
      if (!rootSet) return null;
      let ps = null;
      if (rootSet.markerSets && typeof rootSet.markerSets.get === 'function') {
        ps = rootSet.markerSets.get('bm-players') || null;
      }
      if (!ps && create && typeof BM.PlayerMarkerSet === 'function') {
        const mapId = currentMapId() || 'world';
        try {
          ps = new BM.PlayerMarkerSet('bm-players', 'maps/' + mapId + '/assets/playerheads/');
          rootSet.add(ps);
        } catch (e) {
          ps = null;
        }
      }
      return ps;
    }

    function syncPlayerList(nowWall, force) {
      const mapId = currentMapId();
      if (mapId !== lastListSyncMapId) {
        force = true;
        lastListSyncMapId = mapId;
      }
      if (!force && nowWall - lastListSyncWall < LIST_SYNC_INTERVAL_MS) return;
      lastListSyncWall = nowWall;
      const wanted = new Map();
      if (mapId) {
        for (const g of groups.values()) {
          if (g.visible) wanted.set(STRUCTURE_MARKER_PREFIX + g.id, g);
        }
      }
      let ps = getPlayerMarkerSet(false);
      if (!ps) {
        if (wanted.size === 0) return;
        ps = getPlayerMarkerSet(true);
      }
      if (!ps || !ps.data || !Array.isArray(ps.data.markers)) return;
      const arr = ps.data.markers;

      for (let i = arr.length - 1; i >= 0; i--) {
        const m = arr[i];
        if (m && typeof m.id === 'string' && m.id.indexOf(STRUCTURE_MARKER_PREFIX) === 0 && !wanted.has(m.id)) {
          arr.splice(i, 1);
        }
      }
      if (wanted.size === 0) return;

      for (const [id, g] of wanted) {
        let m = null;
        for (let i = 0; i < arr.length; i++) {
          if (arr[i] && arr[i].id === id) { m = arr[i]; break; }
        }
        const baseName = g.baseName || ('物理结构 ' + String(g.id).slice(0, 6));
        const listName = g.listName || baseName;
        const peUrl = 'maps/' + mapId + '/assets/playerheads/' + STRUCTURE_ICON_NAME + '.png';
        if (!m) {
          const raw = {
            id: id,
            type: 'player',
            playerUuid: STRUCTURE_ICON_NAME,
            name: listName,
            label: baseName,
            position: new THREE.Vector3().copy(g.center),
            rotation: { pitch: 0, yaw: g.headingYaw * 180 / Math.PI },
            foreign: false,
            visible: true,
            listed: true,
            sorting: 100,
            playerHead: peUrl,
            isVehicleStructure: true,
            vehicleId: g.id,
            vehicleGroupId: g.id
          };
          arr.push(raw);
          // read it back so we operate on Vue's reactive proxy when present
          m = arr[arr.length - 1];
        } else {
          if (m.name !== listName) m.name = listName;
          if (m.label !== baseName) m.label = baseName;
          if (m.type !== 'player') m.type = 'player';
          m.playerUuid = STRUCTURE_ICON_NAME;
          m.foreign = false;
          m.visible = true;
          m.listed = true;
          m.playerHead = peUrl;
          m.isVehicleStructure = true;
          m.vehicleId = g.id;
          m.vehicleGroupId = g.id;
          if (!m.position || typeof m.position.copy !== 'function') m.position = new THREE.Vector3();
          if (!m.rotation) m.rotation = { pitch: 0, yaw: 0 };
        }
        if (m.position && typeof m.position.copy === 'function') {
          m.position.copy(g.center);
        } else {
          m.position = g.center.clone();
        }
        m.rotation.pitch = 0;
        m.rotation.yaw = g.headingYaw * 180 / Math.PI;
        g.listMarker = m;
      }
    }

    function findPlayerListMarker(markerId) {
      const ps = getPlayerMarkerSet(false);
      if (!ps || !ps.data || !Array.isArray(ps.data.markers)) return null;
      const arr = ps.data.markers;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].id === markerId) return arr[i];
      }
      return null;
    }

    // ---------------------------------------------------------------------
    // Follow controls
    // ---------------------------------------------------------------------
    function isVehicleMarker(marker) {
      if (!marker) return false;
      if (marker.isVehicleStructure === true) return true;
      return typeof marker.id === 'string' && marker.id.indexOf(STRUCTURE_MARKER_PREFIX) === 0;
    }

    function closeSideMenu() {
      const menu = app.appState && app.appState.menu;
      if (menu && typeof menu.closeAll === 'function') {
        try { menu.closeAll(); } catch (e) { /* ignore */ }
      }
    }

    function clearFollowState(clearData) {
      const f = vehicleFollow;
      vehicleFollow = null;
      if (clearData && f && f.controls && f.controls.data) {
        const fp = f.controls.data.followingPlayer;
        if (fp && fp.id === f.marker.id) f.controls.data.followingPlayer = null;
      }
    }

    function startVehicleFollow(controls, marker) {
      if (!controls || !marker) return;
      const groupId = marker.vehicleGroupId || marker.vehicleId
        || (typeof marker.id === 'string' ? marker.id.slice(STRUCTURE_MARKER_PREFIX.length) : null);
      const g = groupId ? groups.get(groupId) : null;
      if (!g || !g.visible) {
        if (controls.data && controls.data.followingPlayer === marker) controls.data.followingPlayer = null;
        return;
      }
      clearFollowState(true);
      const cm = app.mapViewer.controlsManager;
      if (controls.data) controls.data.followingPlayer = marker;
      if (typeof controls.reset === 'function') {
        try { controls.reset(); } catch (e) { /* ignore */ }
      }
      const now = (window.performance && typeof performance.now === 'function') ? performance.now() : Date.now();
      const threshold = Math.max(0.5, g.baseRadius) * POI_DIST_FACTOR + POI_DIST_PAD;
      const targetDistance = Math.max(5, Math.min(400, g.baseRadius * 2.8 + 10, threshold * 0.72));
      let desiredDistance = null;
      if (cm && isFiniteNum(cm.distance) && cm.distance > 0 && cm.distance > targetDistance * 1.25) {
        desiredDistance = targetDistance;
      }
      let freeDistance = null;
      if (currentViewState() === 'free') {
        const cam = app.mapViewer.camera;
        let currentDist = 0;
        if (cam && cam.position) currentDist = cam.position.distanceTo(g.center);
        else if (cm && cm.position) currentDist = cm.position.distanceTo(g.center);
        if (isFiniteNum(currentDist) && currentDist > g.baseRadius * 1.4 + 6
            && currentDist < targetDistance * 1.25) {
          freeDistance = currentDist;
        } else {
          freeDistance = targetDistance;
        }
      }
      vehicleFollow = {
        groupId: groupId,
        marker: marker,
        controls: controls,
        mapId: currentMapId(),
        startedAt: now,
        animStart: now,
        animEnd: now + FOLLOW_ANIM_MS,
        fromX: (cm && cm.position) ? cm.position.x : 0,
        fromY: (cm && cm.position) ? cm.position.y : 0,
        fromZ: (cm && cm.position) ? cm.position.z : 0,
        fromDistance: (cm && isFiniteNum(cm.distance)) ? cm.distance : 300,
        desiredDistance: desiredDistance,
        freeDistance: freeDistance
      };
      closeSideMenu();
    }

    function requestFollowByMarkerId(markerId) {
      const cm = app.mapViewer.controlsManager;
      const controls = cm && cm.controls;
      if (!controls || typeof controls.followPlayerMarker !== 'function') return;
      const marker = findPlayerListMarker(markerId);
      if (!marker || !marker.visible) return;
      if (typeof controls.stopFollowingPlayerMarker === 'function') {
        controls.stopFollowingPlayerMarker();
      }
      controls.followPlayerMarker(marker);
    }

    function freeFlightForward(cm, out) {
      const rot = isFiniteNum(cm.rotation) ? cm.rotation : 0;
      const ang = isFiniteNum(cm.angle) ? cm.angle : Math.PI / 2;
      out.set(Math.sin(rot), 0, -Math.cos(rot));
      tmpCross.set(0, 1, 0).cross(out);
      if (tmpCross.lengthSq() > 1e-12) {
        tmpCross.normalize();
        out.applyAxisAngle(tmpCross, Math.PI / 2 - ang);
      }
      return out.normalize();
    }

    function applyFollowPosition(fol, g, cm, nowPerf) {
      const target = g.center;
      const viewState = currentViewState();
      let wantX = target.x;
      let wantY = target.y;
      let wantZ = target.z;
      if (viewState === 'free') {
        // Free flight has no orbit distance; place the camera behind the target
        // along the current view direction so the structure stays centered.
        const dir = freeFlightForward(cm, tmpDir);
        const dist = (fol.freeDistance > 0) ? fol.freeDistance : Math.max(10, g.baseRadius * 2.8 + 10);
        wantX = target.x - dir.x * dist;
        wantY = target.y - dir.y * dist;
        wantZ = target.z - dir.z * dist;
      }
      if (fol.animEnd && nowPerf < fol.animEnd) {
        const dur = Math.max(1, fol.animEnd - fol.animStart);
        const t = clamp((nowPerf - fol.animStart) / dur, 0, 1);
        const e = t < 0.5 ? (2 * t * t) : (1 - Math.pow(-2 * t + 2, 2) / 2);
        wantX = fol.fromX + (wantX - fol.fromX) * e;
        wantY = fol.fromY + (wantY - fol.fromY) * e;
        wantZ = fol.fromZ + (wantZ - fol.fromZ) * e;
        if (fol.desiredDistance !== null) {
          cm.distance = fol.fromDistance + (fol.desiredDistance - fol.fromDistance) * e;
        }
      } else if (fol.animEnd && nowPerf >= fol.animEnd) {
        fol.animEnd = 0;
        fol.desiredDistance = null;
      }
      if (viewState === 'flat') {
        cm.position.x = wantX;
        cm.position.z = wantZ;
      } else {
        cm.position.x = wantX;
        cm.position.y = wantY;
        cm.position.z = wantZ;
      }
    }

    function patchControls(controls) {
      if (!controls || controls.__vehiclemapPatched) return;
      if (typeof controls.update !== 'function'
          || typeof controls.followPlayerMarker !== 'function'
          || typeof controls.stopFollowingPlayerMarker !== 'function') {
        return;
      }
      controls.__vehiclemapPatched = true;
      const origUpdate = controls.update;
      const origFollow = controls.followPlayerMarker;
      const origStop = controls.stopFollowingPlayerMarker;

      controls.followPlayerMarker = function (marker) {
        if (isVehicleMarker(marker)) {
          startVehicleFollow(this, marker);
          return;
        }
        if (vehicleFollow && vehicleFollow.controls === this) clearFollowState(false);
        return origFollow.call(this, marker);
      };

      controls.stopFollowingPlayerMarker = function () {
        if (vehicleFollow && vehicleFollow.controls === this) clearFollowState(false);
        return origStop.call(this);
      };

      controls.update = function (dt, map) {
        const fol = vehicleFollow;
        const following = this.data ? this.data.followingPlayer : null;
        if (!fol || fol.controls !== this || !following || !isVehicleMarker(following)
            || following.id !== fol.marker.id) {
          if (following && isVehicleMarker(following) && (!fol || fol.controls !== this)) {
            this.data.followingPlayer = null;
          }
          return origUpdate.call(this, dt, map);
        }
        const g = groups.get(fol.groupId);
        if (!g || !g.visible || !this.manager) {
          if (this.data) this.data.followingPlayer = null;
          clearFollowState(false);
          return origUpdate.call(this, dt, map);
        }
        const cm = app.mapViewer.controlsManager;
        const beforeX = (cm && cm.position) ? cm.position.x : 0;
        const beforeY = (cm && cm.position) ? cm.position.y : 0;
        const beforeZ = (cm && cm.position) ? cm.position.z : 0;
        const freeBefore = currentViewState() === 'free';
        // Let the original controls process user rotation/zoom (and map height)
        // without their own point-copy follow logic.
        this.data.followingPlayer = null;
        origUpdate.call(this, dt, map);
        if (!cm || !cm.position) {
          this.data.followingPlayer = following;
          return;
        }
        const moved = Math.abs(cm.position.x - beforeX) > 1e-4
          || Math.abs(cm.position.z - beforeZ) > 1e-4
          || (freeBefore && Math.abs(cm.position.y - beforeY) > 1e-4);
        if (moved) {
          // User panned / moved away: stop following, keep their new position.
          clearFollowState(false);
          return;
        }
        const nowPerf = (window.performance && typeof performance.now === 'function') ? performance.now() : Date.now();
        applyFollowPosition(fol, g, cm, nowPerf);
        this.data.followingPlayer = following;
      };
    }

    function ensureControlsPatched() {
      patchControls(app.mapControls);
      patchControls(app.freeFlightControls);
      const cm = app.mapViewer && app.mapViewer.controlsManager;
      if (cm && cm.controls) patchControls(cm.controls);
    }

    function cleanupFollowState() {
      if (!vehicleFollow) return;
      const f = vehicleFollow;
      const cm = app.mapViewer.controlsManager;
      const active = cm && cm.controls;
      const g = groups.get(f.groupId);
      const ctrl = f.controls;
      const fp = ctrl && ctrl.data ? ctrl.data.followingPlayer : null;
      if (!g || !g.visible || !active || active !== ctrl
          || currentMapId() !== f.mapId || !fp || fp.id !== f.marker.id) {
        if (ctrl && ctrl.data && ctrl.data.followingPlayer
            && ctrl.data.followingPlayer.id === f.marker.id) {
          ctrl.data.followingPlayer = null;
        }
        vehicleFollow = null;
      }
    }

    function onEscapeKey(ev) {
      if (!ev || ev.key !== 'Escape' || !vehicleFollow) return;
      const ctrl = vehicleFollow.controls;
      if (ctrl && typeof ctrl.stopFollowingPlayerMarker === 'function') {
        ctrl.stopFollowingPlayerMarker();
      } else {
        clearFollowState(true);
      }
    }

    function onDocumentClickCapture(ev) {
      const target = ev && ev.target;
      if (!target || typeof target.closest !== 'function') return;
      const btn = target.closest('.marker-item .marker-button');
      if (!btn) return;
      const markerId = btn.getAttribute('title') || '';
      if (markerId.indexOf(STRUCTURE_MARKER_PREFIX) !== 0) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      requestFollowByMarkerId(markerId);
    }

    // ---------------------------------------------------------------------
    // View state helpers
    // ---------------------------------------------------------------------
    function currentMapId() {
      const mv = app.mapViewer;
      if (mv && mv.data && mv.data.map && mv.data.map.id) return mv.data.map.id;
      if (mv && mv.map && mv.map.data && mv.map.data.id) return mv.map.data.id;
      return null;
    }

    function currentViewState() {
      const c = app.appState && app.appState.controls;
      return c ? c.state : null;
    }

    // ---------------------------------------------------------------------
    // Frame loop
    // ---------------------------------------------------------------------
    function renderGroups(nowWall, nowPerf, dt, cm, mapId, viewState, camera) {
      for (const g of groups.values()) {
        let anyVisible = false;
        for (let i = 0; i < g.bodies.length; i++) {
          const b = g.bodies[i];
          b.onCurrentMap = !!mapId && DIM_TO_MAP[b.data.dimension] === mapId;
          if (b.mesh) b.mesh.visible = b.onCurrentMap;
          if (b.onCurrentMap) anyVisible = true;
        }
        g.visible = anyVisible;
        updateGroupGeometry(g, dt);
        evaluateNear(g, viewDistanceForGroup(g, cm, camera, viewState));
        const showRing = g.visible && g.near;

        if (showRing) {
          g.ring.group.visible = true;
          g.ring.group.position.copy(g.ringCenter || g.center);
          g.ring.group.scale.set(g.displayRadius, g.displayRadius, g.displayRadius);
          g.ring.arrow.rotation.y = g.headingYaw;
        } else {
          g.ring.group.visible = false;
        }

        updateGroupLabelText(g, nowWall);
        if (g.visible) updateGroupPoi(g);
        if (showRing && camera) updateGroupLabel(g, camera, nowWall);
        else hideGroupLabel(g);
      }
    }

    function updateAttachmentVisibility(mapId) {
      for (const entry of attachmentEntries.values()) {
        if (!entry.mesh) continue;
        const data = entry.data || {};
        const gid = data.groupId ? String(data.groupId) : entry.uuid;
        const g = groups.get(gid);
        const onMap = !!mapId && DIM_TO_MAP[data.dimension] === mapId;
        entry.mesh.visible = onMap && !!g && !!g.visible;
      }
    }

    function renderFrame(nowPerf) {
      requestAnimationFrame(renderFrame);
      ensureControlsPatched();
      if (!isFiniteNum(nowPerf)) {
        nowPerf = (window.performance && typeof performance.now === 'function') ? performance.now() : Date.now();
      }
      if (!lastFramePerf) lastFramePerf = nowPerf;
      let dt = (nowPerf - lastFramePerf) / 1000;
      lastFramePerf = nowPerf;
      if (!(dt > 0)) dt = 1 / 60;
      if (dt > 0.1) dt = 0.1;

      const nowWall = Date.now();
      for (const entry of bodyEntries.values()) {
        updateBodyDisplay(entry, nowWall, dt);
      }
      for (const entry of attachmentEntries.values()) {
        updateBodyDisplay(entry, nowWall, dt);
      }

      const mv = app.mapViewer;
      const cm = mv.controlsManager;
      const camera = mv.camera;
      if (camera && typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
      const mapId = currentMapId();
      const viewState = currentViewState();
      renderGroups(nowWall, nowPerf, dt, cm, mapId, viewState, camera);
      updateAttachmentVisibility(mapId);
      cleanupFollowState();
      syncPlayerList(nowWall, false);
    }

    // ---------------------------------------------------------------------
    // Polling live.json
    // ---------------------------------------------------------------------
    async function refreshNow() {
      if (refreshInFlight) return;
      refreshInFlight = true;
      try {
        const res = await fetch(DATA_URL + '?t=' + Date.now(), { cache: 'no-store' });
        if (!res || !res.ok) return;
        const data = await res.json();
        if (!data || typeof data !== 'object') return;
        const receivedWall = Date.now();
        const serverTime = (typeof data.time === 'number' && isFinite(data.time)) ? data.time : null;
        if (serverTime !== null && lastAppliedServerTime === serverTime) return;
        if (serverTime !== null) updateClockOffset(serverTime, receivedWall);
        const bodies = Array.isArray(data.bodies) ? data.bodies : [];
        const seen = new Set();
        for (let i = 0; i < bodies.length; i++) {
          const body = bodies[i];
          try {
            applyBodySnapshot(body, receivedWall, serverTime, seen);
          } catch (e) {
            console.warn('[vehiclemap-3d] body failed', body && body.uuid, e);
          }
        }
        for (const [uuid, entry] of bodyEntries) {
          if (!seen.has(uuid)) {
            disposeBody(entry);
            bodyEntries.delete(uuid);
          }
        }
        const attachments = Array.isArray(data.attachments) ? data.attachments : [];
        const attachedSeen = new Set();
        for (let i = 0; i < attachments.length; i++) {
          const attachment = attachments[i];
          try {
            applyBodySnapshot(attachment, receivedWall, serverTime, attachedSeen, attachmentEntries);
          } catch (e) {
            console.warn('[vehiclemap-3d] attachment failed', attachment && attachment.uuid, e);
          }
        }
        for (const [uuid, entry] of attachmentEntries) {
          if (!attachedSeen.has(uuid)) {
            disposeBody(entry);
            attachmentEntries.delete(uuid);
          }
        }
        if (attachmentEntries.size !== lastLoggedAttachmentCount) {
          lastLoggedAttachmentCount = attachmentEntries.size;
          try { console.info('[vehiclemap-3d] ' + BUILD_VERSION + ' attachments=' + lastLoggedAttachmentCount); } catch (e) { /* ignore */ }
        }
        rebuildGroups();
        lastAppliedServerTime = serverTime;
        lastUpdateWall = receivedWall;
      } catch (e) {
        // keep previous data on transient fetch failures
      } finally {
        refreshInFlight = false;
      }
    }

    // ---------------------------------------------------------------------
    // Start
    // ---------------------------------------------------------------------
    window.addEventListener('keydown', onEscapeKey, true);
    document.addEventListener('click', onDocumentClickCapture, true);
    ensureControlsPatched();

    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(renderFrame);
    setInterval(function () { refreshNow(); }, POLL_INTERVAL_MS);
    try { console.info('[vehiclemap-3d] ' + BUILD_VERSION + ' booted'); } catch (e) { /* ignore */ }
    loadMaterialManifest();
    refreshNow();

    window.__vehiclemap3d = {
      __booted: true,
      version: BUILD_VERSION,
      get bodies() { return bodyEntries.size; },
      get attachments() { return attachmentEntries.size; },
      get groups() { return groups.size; },
      get lastUpdate() { return lastUpdateWall; },
      get followGroup() { return vehicleFollow ? vehicleFollow.groupId : null; },
      get clockOffsetMs() { return clockOffsetMs; },
      refresh: function () { return refreshNow(); },
      getMaterialState: function () {
        let ready = 0;
        let blockModels = 0;
        for (const item of textureCache.values()) {
          if (item.status === 'ready') ready++;
        }
        for (const item of blockModelCache.values()) {
          if (item.status === 'ready') blockModels++;
        }
        const meshes = [];
        for (const entries of [bodyEntries, attachmentEntries]) {
          for (const entry of entries.values()) {
            const attrs = entry.mesh && entry.mesh.geometry && entry.mesh.geometry.attributes;
            meshes.push({
              uuid: entry.uuid,
              kind: entry.isAttachment ? 'attachment' : 'body',
              textured: !!(entry.mesh && entry.mesh.material === texturedModelMaterial),
              hasUV: !!(attrs && attrs.uv),
              visible: !!(entry.mesh && entry.mesh.visible),
              vertexCount: attrs && attrs.position ? attrs.position.count : 0
            });
          }
        }
        return {
          manifestLoaded: !!materialManifest,
          manifestBlocks: (materialManifest && Number(materialManifest.blockCount)) || 0,
          readyBlockModels: blockModels,
          readyTextures: ready,
          atlasTextures: materialAtlas ? materialAtlas.count : 0,
          atlasSize: materialAtlas ? materialAtlas.width : 0,
          revision: materialsRevision,
          meshes: meshes
        };
      },
      _debugMesh: function (uuid) {
        const entry = bodyEntries.get(uuid) || attachmentEntries.get(uuid);
        if (!entry || !entry.mesh) return null;
        return {
          mesh: entry.mesh,
          textured: entry.mesh.material === texturedModelMaterial,
          kind: entry.isAttachment ? 'attachment' : 'body',
          visible: !!entry.mesh.visible
        };
      },
      _refreshMaterials: function () { rebuildMaterialAtlas(); },
      getState: function () {
        const out = [];
        for (const g of groups.values()) {
          out.push({
            id: g.id,
            name: g.baseName || '',
            bodies: g.bodies.length,
            center: [g.center.x, g.center.y, g.center.z],
            baseRadius: g.baseRadius,
            displayRadius: g.displayRadius,
            speed: g.speed || 0,
            near: !!g.near,
            nearThreshold: g.nearThreshold || 0,
            headingDeg: ((g.headingDeg % 360) + 360) % 360,
            centerVisible: !!g.visible,
            ringVisible: !!(g.ring && g.ring.group && g.ring.group.visible),
            labelShown: !!g.labelShown,
            poiVisible: (function () {
              const ms = getVehicleMarkerSet();
              const m = ms && ms.markers && ms.markers.get(g.id + '-info');
              return !!(m && m.elementObject && m.elementObject.visible);
            })()
          });
        }
        return out;
      }
    };
  }

  boot();
})();
