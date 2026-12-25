'use strict';
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

// ---------------- minimal Three.js math/DOM mock ----------------
class Vector3 {
  constructor(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  multiply(v) { this.x *= v.x; this.y *= v.y; this.z *= v.z; return this; }
  divideScalar(s) { this.x /= s; this.y /= s; this.z /= s; return this; }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSq()); }
  normalize() { const l = this.length(); if (l > 1e-12) { this.x /= l; this.y /= l; this.z /= l; } return this; }
  lerp(v, a) { this.x += (v.x - this.x) * a; this.y += (v.y - this.y) * a; this.z += (v.z - this.z) * a; return this; }
  distanceTo(v) { return Math.sqrt(this.distanceToSquared(v)); }
  distanceToSquared(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
  applyQuaternion(q) {
    const x = this.x, y = this.y, z = this.z;
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    const ix = qw * x + qy * z - qz * y;
    const iy = qw * y + qz * x - qx * z;
    const iz = qw * z + qx * y - qy * x;
    const iw = -qx * x - qy * y - qz * z;
    this.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
    this.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
    this.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
    return this;
  }
  applyAxisAngle(axis, angle) {
    const q = new Quaternion().setFromAxisAngle(axis, angle);
    return this.applyQuaternion(q);
  }
  cross(v) {
    const ax = this.x, ay = this.y, az = this.z;
    this.x = ay * v.z - az * v.y;
    this.y = az * v.x - ax * v.z;
    this.z = ax * v.y - ay * v.x;
    return this;
  }
  setFromMatrixColumn(m, index) {
    const e = m.elements;
    const o = index * 4;
    return this.set(e[o], e[o + 1], e[o + 2]);
  }
  project(camera) { camera.projectPoint(this); return this; }
}

class Quaternion {
  constructor(x, y, z, w) {
    if (arguments.length === 4) { this.x = x; this.y = y; this.z = z; this.w = w; }
    else { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w; }
  normalize() {
    const l = Math.sqrt(this.lengthSq());
    if (l > 1e-12) { this.x /= l; this.y /= l; this.z /= l; this.w /= l; }
    else { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
    return this;
  }
  setFromAxisAngle(axis, angle) {
    const half = angle / 2;
    const s = Math.sin(half);
    this.x = axis.x * s; this.y = axis.y * s; this.z = axis.z * s; this.w = Math.cos(half);
    return this;
  }
  multiplyQuaternions(a, b) {
    const qax = a.x, qay = a.y, qaz = a.z, qaw = a.w;
    const qbx = b.x, qby = b.y, qbz = b.z, qbw = b.w;
    this.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
    this.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
    this.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
    this.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
    return this;
  }
  multiply(q) { return this.multiplyQuaternions(this, q); }
  premultiply(q) { return this.multiplyQuaternions(q, this); }
  slerp(qb, t) {
    if (t === 0) return this;
    if (t === 1) return this.copy(qb);
    const x = this.x, y = this.y, z = this.z, w = this.w;
    let x2 = qb.x, y2 = qb.y, z2 = qb.z, w2 = qb.w;
    let cosHalfTheta = w * w2 + x * x2 + y * y2 + z * z2;
    if (cosHalfTheta < 0) { x2 = -x2; y2 = -y2; z2 = -z2; w2 = -w2; cosHalfTheta = -cosHalfTheta; }
    if (cosHalfTheta >= 1) { this.x = x + t * (x2 - x); this.y = y + t * (y2 - y); this.z = z + t * (z2 - z); this.w = w + t * (w2 - w); return this; }
    const sqrSinHalfTheta = 1 - cosHalfTheta * cosHalfTheta;
    if (sqrSinHalfTheta <= Number.EPSILON) {
      const s = 1 - t;
      this.x = s * x + t * x2; this.y = s * y + t * y2; this.z = s * z + t * z2; this.w = s * w + t * w2;
      return this.normalize();
    }
    const sinHalfTheta = Math.sqrt(sqrSinHalfTheta);
    const halfTheta = Math.atan2(sinHalfTheta, cosHalfTheta);
    const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
    const ratioB = Math.sin(t * halfTheta) / sinHalfTheta;
    this.x = x * ratioA + x2 * ratioB;
    this.y = y * ratioA + y2 * ratioB;
    this.z = z * ratioA + z2 * ratioB;
    this.w = w * ratioA + w2 * ratioB;
    return this;
  }
  angleTo(q) {
    let dot = this.x * q.x + this.y * q.y + this.z * q.z + this.w * q.w;
    dot = Math.abs(Math.max(-1, Math.min(1, dot)));
    return 2 * Math.acos(dot);
  }
}

class Object3D {
  constructor() {
    this.position = new Vector3();
    this.quaternion = new Quaternion();
    this.scale = new Vector3(1, 1, 1);
    this.rotation = { x: 0, y: 0, z: 0 };
    this.children = [];
    this.parent = null;
    this.visible = true;
    this.name = '';
    this.renderOrder = 0;
    this.frustumCulled = true;
  }
  add(child) {
    if (child.parent) child.parent.remove(child);
    child.parent = this;
    this.children.push(child);
    return this;
  }
  remove(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) { this.children.splice(i, 1); child.parent = null; }
    return this;
  }
}
class Group extends Object3D {}
class Mesh extends Object3D {
  constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
}
class BufferGeometry {
  constructor() { this.attributes = {}; this.disposed = false; }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  computeBoundingSphere() { return this; }
  dispose() { this.disposed = true; }
}
class Float32BufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; }
}
class RingGeometry {
  constructor(inner, outer, segments) { this.inner = inner; this.outer = outer; this.segments = segments; }
  dispose() {}
}
class BoxGeometry {
  constructor(w, h, d) { this.width = w; this.height = h; this.depth = d; }
  dispose() {}
}
class MeshBasicMaterial {
  constructor(opts) { Object.assign(this, opts || {}); }
}
class PlaneGeometry {
  constructor(w, h) { this.width = w; this.height = h; }
  dispose() {}
}
class CanvasTexture {
  constructor(canvas) { this.image = canvas; this.needsUpdate = false; this.disposed = false; }
  dispose() { this.disposed = true; }
}

const THREE = {
  Vector3, Quaternion, Group, Mesh, BufferGeometry, Float32BufferAttribute,
  RingGeometry, BoxGeometry, MeshBasicMaterial, PlaneGeometry, CanvasTexture, DoubleSide: 2,
  sRGBEncoding: 3001, LinearFilter: 1006, LinearMipmapLinearFilter: 1008, ClampToEdgeWrapping: 1001,
  NearestFilter: 1003
};

// ---------------- controllable time / DOM ----------------
let fakeWall = 100000;
let fakePerf = 0;
Date.now = () => fakeWall;
global.performance = { now: () => fakePerf };

const elementsById = new Map();
class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '', display: 'none', left: '0px', top: '0px' };
    this._id = '';
    this.className = '';
    this.textContent = '';
    this.attributes = {};
    this.clientWidth = 1280;
    this.clientHeight = 720;
    this.offsetWidth = 180;
    this.offsetHeight = 54;
    if (tag === 'canvas') {
      this.width = 0;
      this.height = 0;
      this._ctx = {
        clearRect() {}, save() {}, restore() {}, beginPath() {}, arc() {}, stroke() {},
        moveTo() {}, lineTo() {}, fillText() {}, fillRect() {}, drawImage() {},
        imageSmoothingEnabled: true, fillStyle: '#000'
      };
      this.getContext = (type) => (type === '2d' ? this._ctx : null);
    }
  }
  set id(v) { this._id = v; if (v) elementsById.set(v, this); }
  get id() { return this._id; }
  setAttribute(k, v) { this.attributes[k] = v; }
  getAttribute(k) { return this.attributes[k] || null; }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    if (c.parentNode === this) c.parentNode = null;
    return c;
  }
}
const listeners = { doc: [], win: [] };
const documentMock = {
  head: new El('head'),
  documentElement: new El('html'),
  body: new El('body'),
  createElement(tag) { return new El(tag); },
  getElementById(id) { return elementsById.get(id) || null; },
  addEventListener(type, fn, capture) { listeners.doc.push({ type, fn, capture: !!capture }); }
};
global.document = documentMock;

const hostEl = new El('div');
hostEl.clientWidth = 1280; hostEl.clientHeight = 720;

// ---------------- BlueMap mock ----------------
const cm = {
  position: new Vector3(0, 64, 0),
  rotation: 0,
  angle: 0,
  tilt: 0,
  distance: 300,
  ortho: 1,
  data: { followingPlayer: null },
  controls: null,
  camera: null
};

function makeCamera() {
  return {
    position: new Vector3(0, 64, 0),
    target: new Vector3(0, 64, 0),
    span: 300,
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    updateMatrixWorld() {},
    projectPoint(v) {
      v.x = (v.x - this.target.x) / this.span;
      v.y = (v.y - this.target.y) / this.span;
      v.z = 0;
      return v;
    }
  };
}
const camera = makeCamera();
cm.camera = camera;

class FakePlayerMarkerSet {
  constructor(id, url) {
    this.isMarkerSet = true;
    this.data = { id: id, label: 'Player', markers: [], markerSets: [], visible: true, playerheadsUrl: url };
    this.markerSets = new Map();
    this.markers = new Map();
  }
}

const rootMarkers = {
  isMarkerSet: true,
  data: { id: 'bm-root', markerSets: [] },
  markerSets: new Map(),
  children: [],
  add(obj) {
    if (obj && obj.isMarkerSet) {
      this.markerSets.set(obj.data.id, obj);
      this.data.markerSets.push(obj.data);
    }
    this.children.push(obj);
    return this;
  },
  remove(obj) {
    if (obj && obj.isMarkerSet) {
      this.markerSets.delete(obj.data.id);
      const i = this.data.markerSets.indexOf(obj.data);
      if (i >= 0) this.data.markerSets.splice(i, 1);
    }
    const j = this.children.indexOf(obj);
    if (j >= 0) this.children.splice(j, 1);
    return this;
  }
};
const playerSet = new FakePlayerMarkerSet('bm-players', 'maps/world/assets/playerheads/');
rootMarkers.add(playerSet);
const vehicleMarkerSet = { id: 'vehiclemap', markers: new Map(), data: { id: 'vehiclemap' } };
rootMarkers.markerSets.set('vehiclemap', vehicleMarkerSet);

function addPoiMarker(uuid) {
  const marker = {
    id: uuid + '-info',
    data: { id: uuid + '-info', type: 'poi', label: 'POI', visible: true },
    position: new Vector3(),
    elementObject: { visible: true }
  };
  vehicleMarkerSet.markers.set(marker.id, marker);
  return marker;
}

const mapViewer = {
  markers: rootMarkers,
  data: { map: { id: 'world' } },
  map: { data: { id: 'world' } },
  controlsManager: cm,
  camera: camera,
  renderer: { domElement: { parentElement: hostEl, style: {} } },
  rootElement: hostEl
};

function makeMapControls() {
  return {
    manager: cm,
    data: { followingPlayer: null },
    panX: 0, panZ: 0, panRequests: 0,
    resetCalls: 0,
    reset() { this.resetCalls++; },
    followPlayerMarker(marker) { this.data.followingPlayer = marker; },
    stopFollowingPlayerMarker() { this.data.followingPlayer = null; },
    update(dt, map) {
      // emulate MapControls: terrain reset, user pan input, mapHeight
      cm.position.y = 64;
      if (this.panRequests !== 0) {
        cm.position.x += this.panRequests;
        cm.position.z += 0; // consumed in test
        this.panRequests = 0;
      }
      // note: if engine's own followingPlayer were still set, it would snap
      if (this.data.followingPlayer && this.data.followingPlayer.position) {
        cm.position.copy(this.data.followingPlayer.position);
      }
    }
  };
}
function makeFreeControls() {
  return {
    manager: cm,
    data: { followingPlayer: null },
    moveX: 0, moveY: 0, moveZ: 0,
    resetCalls: 0,
    followPlayerMarker(marker) { this.data.followingPlayer = marker; },
    stopFollowingPlayerMarker() { this.data.followingPlayer = null; },
    update(dt, map) {
      if (this.moveX || this.moveY || this.moveZ) {
        cm.position.x += this.moveX; cm.position.y += this.moveY; cm.position.z += this.moveZ;
        this.moveX = this.moveY = this.moveZ = 0;
      }
      cm.angle = Math.max(0, Math.min(Math.PI, cm.angle));
      cm.distance = 0;
      cm.ortho = 0;
      if (this.data.followingPlayer && this.data.followingPlayer.position) {
        cm.position.copy(this.data.followingPlayer.position);
      }
    }
  };
}
const mapControls = makeMapControls();
const freeControls = makeFreeControls();

const menu = { isOpen: true, closedCount: 0, closeAll() { this.isOpen = false; this.closedCount++; } };
const app = {
  mapViewer: mapViewer,
  mapControls: mapControls,
  freeFlightControls: freeControls,
  appState: { controls: { state: 'flat' }, menu: menu }
};
mapViewer.controlsManager.controls = mapControls;
cm.controls = mapControls;

class FakeImage {
  constructor() {
    this.onload = null;
    this.onerror = null;
    this.complete = false;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.width = 0;
    this.height = 0;
    this.decoding = '';
    this._src = '';
  }
  set src(v) {
    this._src = v;
    this.naturalWidth = 16;
    this.naturalHeight = 16;
    this.width = 16;
    this.height = 16;
    this.complete = false;
    setTimeout(() => {
      this.complete = true;
      if (typeof this.onload === 'function') this.onload();
    }, 0);
  }
  get src() { return this._src; }
}

const windowMock = {
  location: { href: 'http://localhost/' },
  BlueMap: { Three: THREE, PlayerMarkerSet: FakePlayerMarkerSet },
  bluemap: app,
  performance: global.performance,
  Image: FakeImage,
  addEventListener(type, fn, capture) { listeners.win.push({ type, fn, capture: !!capture }); }
};
global.window = windowMock;

// ---------------- rAF / interval / fetch mocks ----------------
let rafCb = null;
let intervalCb = null;
global.requestAnimationFrame = function (cb) { rafCb = cb; return 1; };
global.setInterval = function (fn, ms) { intervalCb = fn; return 1; };

let liveData = { time: fakeWall, bodies: [] };
const materialRoot = process.env.VEHICLEMAP_MATERIALS || path.join(__dirname, '..', 'build', 'materials');
global.fetch = async function (url, opts) {
  const u = String(url);
  if (u.indexOf('vehiclemap/materials.json') >= 0) {
    try {
      return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(path.join(materialRoot, 'materials.json'), 'utf8')) };
    } catch (e) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  }
  const marker = '/vehiclemap/models/';
  const mi = u.indexOf(marker);
  if (mi >= 0) {
    const rel = decodeURIComponent(u.slice(mi + marker.length).split('?')[0]);
    try {
      return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(path.join(materialRoot, 'models', rel), 'utf8')) };
    } catch (e) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  }
  return { ok: true, json: async () => JSON.parse(JSON.stringify(liveData)) };
};

function flush() { return new Promise(resolve => setImmediate(resolve)); }

function stepFrame(dtMs) {
  assert.ok(rafCb, 'raf callback registered');
  fakeWall += dtMs;
  fakePerf += dtMs;
  const cb = rafCb;
  rafCb = null;
  cb(fakePerf);
}

let passCount = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passCount++;
  console.log('  ok -', msg);
}
function approx(actual, expected, eps, msg) {
  assert.ok(Math.abs(actual - expected) <= eps, msg + ' (got ' + actual + ', expected ' + expected + ' +/-' + eps + ')');
  passCount++;
  console.log('  ok -', msg);
}

function makeBody(uuid, overrides) {
  const body = {
    uuid: uuid,
    groupId: uuid,
    dimension: 'minecraft:overworld',
    blockCount: 1,
    materialCount: 4,
    connectedCount: 1,
    modelHash: 100,
    origin: [0, 10, 0],
    position: [0, 10, 0],
    originOffset: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    velocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    palette: [{ name: 'stone', color: [200, 200, 200], opaque: true }],
    blocks: [0, 0, 0, 0],
    speed: 0
  };
  if (overrides) Object.assign(body, overrides);
  return body;
}

async function main() {
  require(path.join(__dirname, '..', 'web', 'vehiclemap-3d.js'));
  // initial refresh with a moving body
  const u1 = '11111111-1111-1111-1111-111111111111';
  addPoiMarker(u1);
  fakeWall = 100000;
  fakePerf = 0;
  liveData = {
    time: 100000,
    bodies: [makeBody(u1, { name: '测试飞艇', velocity: [10, 0, 0] })]
  };
  await flush(); await flush(); await flush();
  const api = windowMock.__vehiclemap3d;
  ok(api && api.__booted, 'script booted and exposed state');
  ok(api.bodies === 1 && api.groups === 1, 'one body and one group loaded');
  ok(playerSet.data.markers.length === 1, 'structure injected into player list');
  const injected = playerSet.data.markers[0];
  ok(injected.type === 'player' && injected.isVehicleStructure && injected.id.indexOf('vehiclemap-structure-') === 0, 'injected player-style marker fields');
  ok(injected.name === '测试飞艇 · 物理结构', 'player list name includes structure suffix: ' + injected.name);
  ok(injected.playerUuid === 'vehiclemap-structure', 'custom player head icon key');

  // first frame (flat, far view): POI shown, ring hidden
  cm.distance = 100;
  app.appState.controls.state = 'flat';
  cm.controls = mapControls;
  mapControls.data.followingPlayer = null;
  stepFrame(16);
  let st = api.getState()[0];
  ok(st && st.bodies === 1, 'group state available');
  ok(st.poiVisible === true && st.ringVisible === false && st.labelShown === false, 'far flat view: POI visible, compass hidden');
  ok(isFinite(st.headingDeg) && (st.headingDeg < 0.5 || st.headingDeg > 359.5), 'identity orientation points local -Z (0 deg north): ' + st.headingDeg);
  ok(Math.abs(st.speed - 10) < 1e-6, 'speed exposed');

  // close view flat: POI hidden, green ring + label visible
  cm.distance = 5;
  stepFrame(16);
  st = api.getState()[0];
  const grp = Array.from(api._groups ? api._groups() : []); // no-op placeholder
  ok(st.poiVisible === false && st.ringVisible === true && st.labelShown === true, 'near flat view: POI hidden, compass + label visible');
  ok(vehicleMarkerSet.markers.get(u1 + '-info').elementObject.visible === false, 'POI DOM element hidden when near');
  approx(vehicleMarkerSet.markers.get(u1 + '-info').position.x, st.center[0], 0.01, 'POI position synced to smoothed center');

  // 3D perspective near: compass + label also shown, POI still hidden
  app.appState.controls.state = 'perspective';
  stepFrame(16);
  st = api.getState()[0];
  ok(st.poiVisible === false && st.ringVisible === true && st.labelShown === true, 'perspective near: compass + label shown, POI hidden');
  // 3D perspective far: POI shown, compass hidden
  cm.distance = 100;
  stepFrame(16);
  st = api.getState()[0];
  ok(st.poiVisible === true && st.ringVisible === false && st.labelShown === false, 'perspective far: POI visible, compass hidden');

  // free flight: uses actual camera distance for POI near/far
  app.appState.controls.state = 'free';
  cm.controls = freeControls;
  camera.position.set(st.center[0], st.center[1], st.center[2] + 100);
  stepFrame(16);
  st = api.getState()[0];
  ok(st.poiVisible === true && st.ringVisible === false, 'free view far: POI visible, no compass');
  camera.position.set(st.center[0], st.center[1], st.center[2] + 3);
  stepFrame(16);
  st = api.getState()[0];
  ok(st.poiVisible === false && st.ringVisible === true && st.labelShown === true, 'free view near: POI hidden, compass + label shown');

  // smoothing/extrapolation continuity across a new snapshot
  app.appState.controls.state = 'flat';
  cm.controls = mapControls;
  cm.distance = 5;
  const beforeCenter = api.getState()[0].center[0];
  // advance 600ms without new data in 16ms frames
  for (let i = 0; i < 38; i++) stepFrame(16);
  const extrapolated = api.getState()[0].center[0];
  ok(extrapolated > beforeCenter + 2, 'extrapolates forward while waiting for next snapshot (x=' + extrapolated.toFixed(2) + ')');
  // new snapshot at server time 100500 received at wall ~100608:
  liveData = {
    time: 100500,
    bodies: [makeBody(u1, { name: '测试飞艇', position: [5, 10, 0], origin: [5, 10, 0], velocity: [10, 0, 0] })]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  stepFrame(16);
  const afterSnapshot = api.getState()[0].center[0];
  ok(Math.abs(afterSnapshot - extrapolated) < 0.8, 'no jump at snapshot boundary (before=' + extrapolated.toFixed(2) + ', after=' + afterSnapshot.toFixed(2) + ')');

  // angular extrapolation: yaw rotating about +Y
  const uRot = '22222222-2222-2222-2222-222222222222';
  addPoiMarker(uRot);
  liveData = {
    time: fakeWall,
    bodies: [
      makeBody(u1, { name: '测试飞艇', position: [5, 10, 0], origin: [5, 10, 0], velocity: [10, 0, 0] }),
      makeBody(uRot, { name: '旋转体', position: [50, 10, 0], origin: [50, 10, 0], velocity: [0, 0, 0], angularVelocity: [0, 1, 0], modelHash: 200 })
    ]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  for (let i = 0; i < 30; i++) stepFrame(16);
  const statesRot = api.getState();
  const rotState = statesRot.find(s => s.id === uRot);
  ok(!!rotState, 'rotating body group exists');
  ok(rotState.headingDeg > 290 && rotState.headingDeg < 355, 'angularVelocity extrapolates heading smoothly (' + rotState.headingDeg.toFixed(1) + ' deg)');

  // connected group: two bodies same groupId => one group, one list row, one ring
  const g1 = '33333333-3333-3333-3333-333333333331';
  const g2 = '33333333-3333-3333-3333-333333333332';
  addPoiMarker(g1);
  playerSet.data.markers.length = 0; // simulate list reset; script should re-add
  liveData = {
    time: fakeWall,
    bodies: [
      makeBody(g1, { groupId: g1, name: '双体船', materialCount: 7, connectedCount: 2, position: [20, 10, 0], origin: [20, 10, 0], blockCount: 1 }),
      makeBody(g2, { groupId: g1, name: null, materialCount: 7, connectedCount: 2, position: [30, 10, 0], origin: [30, 10, 0], blockCount: 2, modelHash: 300, blocks: [0, 0, 0, 0, 0, 0, 1, 0] })
    ]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  stepFrame(16);
  ok(api.groups === 1 && api.bodies === 2, 'connected bodies grouped into one vehicle group');
  const groupStates = api.getState();
  ok(groupStates.length === 1, 'one group state for connected bodies');
  const gs = groupStates[0];
  approx(gs.center[0], 25.5, 0.8, 'group center spans both bodies (x=' + gs.center[0].toFixed(2) + ')');
  ok(gs.baseRadius > 5, 'group radius covers both bodies (' + gs.baseRadius.toFixed(2) + ')');
  // list should be synced after forced sync in rebuild, even though direct length reset happened before refresh
  ok(playerSet.data.markers.length === 1 && playerSet.data.markers[0].id.endsWith(g1), 'one player-list row for connected group');
  cm.distance = gs.nearThreshold * 0.5;
  app.appState.controls.state = 'flat';
  stepFrame(16);
  const gsNear = api.getState()[0];
  ok(gsNear.near && gsNear.ringVisible && gsNear.labelShown && !gsNear.poiVisible, 'connected group ring follows combined group');
  const metaEl = document.querySelector ? null : null;

  // follow via row click capture
  const rowMarker = playerSet.data.markers.find(m => m.id === 'vehiclemap-structure-' + g1);
  ok(!!rowMarker, 'synthetic row marker exists for follow');
  const fakeBtn = { getAttribute(name) { return name === 'title' ? rowMarker.id : null; }, closest(sel) { return sel === '.marker-item .marker-button' ? fakeBtn : null; } };
  let stopped = false;
  const evt = {
    target: fakeBtn,
    preventDefault() {},
    stopPropagation() { stopped = true; },
    stopImmediatePropagation() {}
  };
  const docClick = listeners.doc.find(l => l.type === 'click' && l.capture);
  ok(!!docClick, 'document capture click listener installed');
  // ensure flat mode and controls active
  cm.controls = mapControls;
  app.appState.controls.state = 'flat';
  cm.distance = gsNear.nearThreshold * 3;
  if (routePanInvalidate) routePanInvalidate = false;
  docClick.fn(evt);
  ok(stopped, 'structure row click intercepted before native player-list row handler');
  ok(api.followGroup === g1, 'structure row click starts vehicle follow');
  ok(menu.closedCount >= 1, 'side menu closes when following');
  ok(mapControls.data.followingPlayer && mapControls.data.followingPlayer.id === rowMarker.id, 'controls.followingPlayer set for active button state');
  ok(mapControls.resetCalls >= 1, 'controls inertia reset on follow start');
  // advance follow animation by calling controls.update as MapViewer render loop does
  let targetS;
  for (let i = 0; i < 40; i++) {
    stepFrame(16);
    mapControls.update(16, {});
  }
  const gsFollow = api.getState()[0];
  approx(cm.position.x, gsFollow.center[0], 0.2, 'follow puts flat camera center on structure x');
  approx(cm.position.z, gsFollow.center[2], 0.2, 'follow puts flat camera center on structure z');
  ok(cm.distance < gsFollow.nearThreshold * 0.9, 'follow auto-zooms closer than POI threshold (distance=' + cm.distance.toFixed(1) + ')');
  ok(gsFollow.ringVisible === true, 'ring visible after follow auto-zoom in flat mode');

  // follow continues as structure moves
  const movedCenterX = gsFollow.center[0];
  liveData = {
    time: fakeWall,
    bodies: [
      makeBody(g1, { groupId: g1, name: '双体船', materialCount: 7, connectedCount: 2, position: [30, 10, 0], origin: [30, 10, 0], velocity: [8, 0, 0], blockCount: 1 }),
      makeBody(g2, { groupId: g1, name: null, materialCount: 7, connectedCount: 2, position: [40, 10, 0], origin: [40, 10, 0], velocity: [8, 0, 0], blockCount: 2, modelHash: 300, blocks: [0, 0, 0, 0, 0, 0, 1, 0] })
    ]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  for (let i = 0; i < 20; i++) { stepFrame(16); mapControls.update(16, {}); }
  const gsMoved = api.getState()[0];
  ok(gsMoved.center[0] > movedCenterX + 1, 'structure moved forward');
  approx(cm.position.x, gsMoved.center[0], 0.5, 'camera continues following moving structure');
  ok(api.followGroup === g1, 'follow state remains active while structure moves');

  // pan stops follow and keeps user's pan
  mapControls.panRequests = 1;
  const posBeforePan = cm.position.x;
  mapControls.update(16, {});
  ok(api.followGroup === null, 'user pan stops follow');
  ok(!mapControls.data.followingPlayer, 'followingPlayer cleared after pan stop');
  ok(cm.position.x > posBeforePan + 0.5, 'user pan position is kept after stop');

  // escape stops follow
  docClick.fn(evt);
  ok(api.followGroup === g1, 'follow restarted for escape test');
  const winKey = listeners.win.find(l => l.type === 'keydown' && l.capture);
  ok(!!winKey, 'escape keydown capture listener installed');
  winKey.fn({ key: 'Escape' });
  ok(api.followGroup === null && !mapControls.data.followingPlayer, 'Escape stops follow');

  // map switch removes structure from list and clears follow
  docClick.fn(evt);
  const cmControlsBefore = cm.controls;
  // simulate BlueMap setPassive view/controls switch: active controls null, then map id changes
  cm.controls = null;
  mapViewer.data.map.id = 'world_the_nether';
  if (mapViewer.map && mapViewer.map.data) mapViewer.map.data.id = 'world_the_nether';
  stepFrame(16);
  ok(api.followGroup === null, 'map/controls switch clears follow');
  ok(playerSet.data.markers.filter(m => m.id.indexOf('vehiclemap-structure-') === 0).length === 0, 'synthetic rows removed on other map');
  const mapStateNether = api.getState()[0];
  ok(mapStateNether.centerVisible === false && mapStateNether.ringVisible === false, 'structure hidden on other dimension map');
  // switch back + restore controls
  mapViewer.data.map.id = 'world';
  if (mapViewer.map && mapViewer.map.data) mapViewer.map.data.id = 'world';
  cm.controls = mapControls;
  stepFrame(16);
  ok(playerSet.data.markers.filter(m => m.id.indexOf('vehiclemap-structure-') === 0).length === 1, 'synthetic row restored when returning to map');

  // free flight follow orbit position
  app.appState.controls.state = 'free';
  cm.controls = freeControls;
  cm.rotation = 0;
  cm.angle = Math.PI / 2;
  cm.position.set(0, 64, 200);
  camera.position.set(0, 64, 200);
  const gsFree = api.getState()[0];
  const freeMarker = playerSet.data.markers.find(m => m.id === 'vehiclemap-structure-' + g1);
  freeControls.followPlayerMarker(freeMarker);
  ok(api.followGroup === g1, 'free flight follow starts');
  for (let i = 0; i < 40; i++) {
    stepFrame(16);
    freeControls.update(16, {});
  }
  const gsFree2 = api.getState()[0];
  approx(cm.position.x, gsFree2.center[0], 0.5, 'free follow centers camera on structure x');
  approx(cm.position.y, gsFree2.center[1], 0.5, 'free follow centers camera on structure y');
  ok(cm.position.z > gsFree2.center[2] + 2, 'free follow places camera behind structure along view direction');
  ok(api.followGroup === g1, 'free follow remains active');

  // material + block model adaptation
  async function showBody(bodyDef) {
    fakeWall += 100;
    liveData = { time: fakeWall, bodies: [bodyDef] };
    if (intervalCb) intervalCb();
    await flush(); await flush(); await flush();
    await new Promise(resolve => setTimeout(resolve, 280));
    await flush();
  }
  function boundsOf(attrs) {
    const p = attrs.position.array;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  const uMat = '44444444-4444-4444-4444-444444444444';
  await showBody(makeBody(uMat, {
    name: '材质测试',
    modelHash: 900,
    blockCount: 3,
    materialCount: 3,
    palette: [
      { name: 'minecraft:oak_leaves', color: [80, 160, 60], opaque: false, props: { persistent: 'false', distance: '7', waterlogged: 'false' } },
      { name: 'minecraft:oak_log', color: [111, 74, 42], opaque: true, props: { axis: 'y' } },
      { name: 'custom:unknown', color: [200, 100, 50], opaque: true, props: {} }
    ],
    blocks: [0, 0, 0, 0, 3, 0, 0, 1, 6, 0, 0, 2]
  }));
  const ms = api.getMaterialState();
  ok(ms.manifestLoaded && ms.manifestBlocks === 8803, 'v3 material manifest loaded (' + ms.manifestBlocks + ' blocks)');
  ok(ms.readyBlockModels >= 2, 'baked per-block model JSONs fetched (' + ms.readyBlockModels + ')');
  ok(ms.readyTextures >= 3, 'block PNG textures loaded (' + ms.readyTextures + ')');
  ok(ms.atlasTextures >= 3 && ms.atlasSize >= 64, 'runtime texture atlas built (' + ms.atlasTextures + ' tiles, ' + ms.atlasSize + 'px)');
  const dbg = api._debugMesh(uMat);
  ok(dbg && dbg.textured, 'mesh switched to textured atlas material');
  ok(dbg.mesh.material.alphaTest === 0.5 && !!dbg.mesh.material.map, 'textured material uses map + alphaTest cutout');
  const attrs = dbg.mesh.geometry.attributes;
  ok(!!attrs.uv && attrs.uv.count === attrs.position.count, 'geometry has per-vertex UV coordinates');
  ok(attrs.position.count === 108, 'leaves/log/fallback each emit 6 faces (' + attrs.position.count + ' vertices)');
  const cols = attrs.color.array;
  const uvs = attrs.uv.array;
  let leavesTinted = false;
  for (let v = 0; v < 36; v++) {
    const r = cols[v * 3], g = cols[v * 3 + 1], b = cols[v * 3 + 2];
    if (r > 0 && Math.abs(g / r - 2) < 0.01 && Math.abs(b / r - 0.75) < 0.01) leavesTinted = true;
  }
  ok(leavesTinted, 'oak_leaves faces tinted by normalized palette colour');
  let logUntinted = true;
  for (let v = 36; v < 72; v++) {
    const r = cols[v * 3], g = cols[v * 3 + 1], b = cols[v * 3 + 2];
    if (Math.abs(r - g) > 1e-4 || Math.abs(g - b) > 1e-4) logUntinted = false;
  }
  ok(logUntinted, 'non-tinted oak_log faces keep white texture tint (shaded)');
  const logUvSet = new Set();
  for (let v = 36; v < 72; v++) {
    logUvSet.add(uvs[v * 2].toFixed(4) + ',' + uvs[v * 2 + 1].toFixed(4));
  }
  ok(logUvSet.size > 4, 'oak_log top/bottom and side map to distinct texture tiles');
  approx(cols[72 * 3], 200 / 255 * 0.78, 0.002, 'unmapped block falls back to MapColor on white atlas tile (r)');
  approx(cols[72 * 3 + 1], 100 / 255 * 0.78, 0.002, 'unmapped block falls back to MapColor on white atlas tile (g)');
  approx(uvs[72 * 2], 0.125, 0.002, 'unmapped block uses white fallback cell u');
  approx(uvs[72 * 2 + 1], 0.625, 0.002, 'unmapped block uses white fallback cell v');

  // blockstate props + model variants: top slab occupies y=0.5..1, bottom slab y=0..0.5
  const uSlab = '55555555-5555-5555-5555-555555555555';
  await showBody(makeBody(uSlab, {
    name: '台阶测试', modelHash: 910, blockCount: 1, materialCount: 4,
    palette: [{ name: 'minecraft:oak_slab', color: [123, 102, 62], opaque: true, props: { type: 'top', waterlogged: 'false' } }],
    blocks: [0, 0, 0, 0]
  }));
  let mSlab = api._debugMesh(uSlab);
  let bSlab = boundsOf(mSlab.mesh.geometry.attributes);
  ok(mSlab.textured, 'top slab model uses textured atlas');
  approx(bSlab.minY, 0.5, 0.002, 'top slab model starts at y=0.5 (not full cube)');
  approx(bSlab.maxY, 1.0, 0.002, 'top slab model ends at y=1.0');
  await showBody(makeBody(uSlab, {
    name: '台阶测试', modelHash: 911, blockCount: 1, materialCount: 4,
    palette: [{ name: 'minecraft:oak_slab', color: [123, 102, 62], opaque: true, props: { type: 'bottom', waterlogged: 'false' } }],
    blocks: [0, 0, 0, 0]
  }));
  mSlab = api._debugMesh(uSlab);
  bSlab = boundsOf(mSlab.mesh.geometry.attributes);
  approx(bSlab.minY, 0, 0.002, 'bottom slab model starts at y=0');
  approx(bSlab.maxY, 0.5, 0.002, 'bottom slab model ends at y=0.5 (variant selected from props)');

  // stairs facing=south rotates the high side from +X to +Z
  const uStair = '66666666-6666-6666-6666-666666666666';
  await showBody(makeBody(uStair, {
    name: '楼梯测试', modelHash: 912, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'minecraft:oak_stairs', color: [123, 102, 62], opaque: true,
      props: { facing: 'south', half: 'bottom', shape: 'straight', waterlogged: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mStair = api._debugMesh(uStair);
  const stairPos = mStair.mesh.geometry.attributes.position.array;
  let highMinZ = Infinity;
  for (let i = 0; i < stairPos.length; i += 3) {
    if (stairPos[i + 1] > 0.5) highMinZ = Math.min(highMinZ, stairPos[i + 2]);
  }
  ok(mStair.textured && highMinZ > 0.45, 'stairs blockstate y=90 rotates high side to +Z (minZ=' + highMinZ.toFixed(2) + ')');

  // multi-part fence (post + north rail)
  const uFence = '77777777-7777-7777-7777-777777777777';
  await showBody(makeBody(uFence, {
    name: '栅栏测试', modelHash: 913, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'minecraft:oak_fence', color: [123, 102, 62], opaque: true,
      props: { north: 'true', east: 'false', south: 'false', west: 'false', waterlogged: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mFence = api._debugMesh(uFence);
  ok(mFence.textured && mFence.mesh.geometry.attributes.position.count === 96,
    'multipart fence renders post + north rail (' + mFence.mesh.geometry.attributes.position.count + ' vertices)');

  // helicopter propeller model: actual multi-element blades, not a full cube
  const uProp = '88888888-8888-8888-8888-888888888888';
  await showBody(makeBody(uProp, {
    name: '螺旋桨测试', modelHash: 914, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'aeronautics:andesite_propeller', color: [144, 144, 144], opaque: false,
      props: { facing: 'down', reversed: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mProp = api._debugMesh(uProp);
  ok(mProp.textured && mProp.mesh.geometry.attributes.position.count === 642,
    'propeller renders base + BlockEntityRenderer blade partial (' + mProp.mesh.geometry.attributes.position.count + ' vertices)');
  const pb = boundsOf(mProp.mesh.geometry.attributes);
  const propMaxSpan = Math.max(pb.maxX - pb.minX, pb.maxY - pb.minY, pb.maxZ - pb.minZ);
  ok((pb.maxY - pb.minY) < 0.98 && propMaxSpan > 1.5,
    'propeller includes wide blades and thin axis (spans ' + (pb.maxX - pb.minX).toFixed(2) + ',' + (pb.maxY - pb.minY).toFixed(2) + ',' + (pb.maxZ - pb.minZ).toFixed(2) + ')');

  // functional Create cogwheel: real multi-element model + multiple textures
  const uCog = '99999999-9999-9999-9999-999999999999';
  await showBody(makeBody(uCog, {
    name: '齿轮测试', modelHash: 915, blockCount: 1, materialCount: 4,
    palette: [{ name: 'create:cogwheel', color: [123, 102, 62], opaque: true, props: { axis: 'y' } }],
    blocks: [0, 0, 0, 0]
  }));
  const mCog = api._debugMesh(uCog);
  ok(mCog.textured && mCog.mesh.geometry.attributes.position.count > 36,
    'Create cogwheel renders real model (' + mCog.mesh.geometry.attributes.position.count + ' vertices)');

  // NeoForge OBJ loader: copper valve handle is an arbitrary triangle mesh (not a cube)
  const uValve = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await showBody(makeBody(uValve, {
    name: '阀门测试', modelHash: 916, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'create:copper_valve_handle', color: [184, 110, 74], opaque: false,
      props: { facing: 'north', waterlogged: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mValve = api._debugMesh(uValve);
  const valveB = boundsOf(mValve.mesh.geometry.attributes);
  const valveMinSpan = Math.min(valveB.maxX - valveB.minX, valveB.maxY - valveB.minY, valveB.maxZ - valveB.minZ);
  ok(mValve.textured && mValve.mesh.geometry.attributes.position.count === 360,
    'OBJ copper valve handle renders triangle mesh (' + mValve.mesh.geometry.attributes.position.count + ' vertices)');
  ok(valveMinSpan < 0.6, 'OBJ valve handle keeps non-cube dimensions (min span ' + valveMinSpan.toFixed(2) + ')');

  // OBJ multi-material model: crushing wheel with 5 textures
  const uCrush = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  await showBody(makeBody(uCrush, {
    name: '粉碎轮测试', modelHash: 917, blockCount: 1, materialCount: 4,
    palette: [{ name: 'create:crushing_wheel', color: [128, 128, 128], opaque: true, props: { axis: 'y' } }],
    blocks: [0, 0, 0, 0]
  }));
  const mCrush = api._debugMesh(uCrush);
  const crushState = api.getMaterialState();
  ok(mCrush.textured && mCrush.mesh.geometry.attributes.position.count === 1416,
    'OBJ crushing wheel renders all triangles (' + mCrush.mesh.geometry.attributes.position.count + ' vertices)');
  ok(crushState.atlasTextures >= 5, 'OBJ materials load multiple textures into atlas (' + crushState.atlasTextures + ')');

  // NeoForge composite loader: display link combines multiple child element models
  const uLink = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  await showBody(makeBody(uLink, {
    name: '显示链接器测试', modelHash: 918, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'create:display_link', color: [184, 110, 74], opaque: true,
      props: { facing: 'north', powered: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mLink = api._debugMesh(uLink);
  const linkB = boundsOf(mLink.mesh.geometry.attributes);
  const linkSpanY = linkB.maxY - linkB.minY;
  ok(mLink.textured && mLink.mesh.geometry.attributes.position.count === 204,
    'composite display_link renders child elements (' + mLink.mesh.geometry.attributes.position.count + ' vertices)');
  ok(linkSpanY < 0.9, 'composite display_link is not a full cube (y span ' + linkSpanY.toFixed(2) + ')');

  // OBJ parent-loader: blaze burner inherits OBJ geometry from its model JSON
  const uBlaze = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  await showBody(makeBody(uBlaze, {
    name: '烈焰人燃烧室测试', modelHash: 919, blockCount: 1, materialCount: 4,
    palette: [{ name: 'create:blaze_burner', color: [80, 80, 80], opaque: true, props: {} }],
    blocks: [0, 0, 0, 0]
  }));
  const mBlaze = api._debugMesh(uBlaze);
  ok(mBlaze.textured && mBlaze.mesh.geometry.attributes.position.count === 228,
    'OBJ blaze burner renders cage mesh (' + mBlaze.mesh.geometry.attributes.position.count + ' vertices)');

  // multipart state with no matching condition stays empty, never a false full cube
  const uPipe = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
  await showBody(makeBody(uPipe, {
    name: '管道测试', modelHash: 920, blockCount: 1, materialCount: 4,
    palette: [{
      name: 'create:fluid_pipe', color: [192, 107, 79], opaque: false,
      props: { down: 'true', east: 'true', north: 'true', south: 'true', up: 'true', west: 'false', waterlogged: 'false' }
    }],
    blocks: [0, 0, 0, 0]
  }));
  const mPipe = api._debugMesh(uPipe);
  ok(mPipe && mPipe.mesh.geometry.attributes.position.count === 0,
    'unmatched multipart state renders empty instead of full cube (' + mPipe.mesh.geometry.attributes.position.count + ' vertices)');

  // independent contraption attachment (bearing-driven rotor): renders as its own
  // mesh attached to a qualified parent group without changing group/list/POI stats.
  const uRotor = 'f0f0f0f0-f0f0-f0f0-f0f0-f0f0f0f0f0f0';
  const uRotAttach = 'f1f1f1f1-f1f1-f1f1-f1f1-f1f1f1f1f1f1';
  addPoiMarker(uRotor);
  fakeWall += 100;
  const attachTime = fakeWall;
  liveData = {
    time: attachTime,
    bodies: [makeBody(uRotor, {
      name: '旋翼母体', position: [100, 64, 0], origin: [100, 64, 0],
      velocity: [0, 0, 0], modelHash: 930,
      blocks: [0, 0, 0, 0]
    })],
    attachments: [{
      uuid: uRotAttach,
      groupId: uRotor,
      parentId: uRotor,
      kind: 'contraption',
      dimension: 'minecraft:overworld',
      blockCount: 2,
      modelHash: 931,
      origin: [300, 64, 0],
      position: [300, 64, 0],
      originOffset: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      velocity: [0, 0, 0],
      angularVelocity: [0, 0.5, 0],
      palette: [{ name: 'minecraft:oak_planks', color: [162, 130, 78], opaque: true, props: {} }],
      blocks: [0, 0, 0, 0, 1, 0, 0, 0]
    }]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  await new Promise(resolve => setTimeout(resolve, 280));
  await flush();
  cm.distance = 5;
  app.appState.controls.state = 'flat';
  stepFrame(16);
  stepFrame(16);
  await flush();
  ok(api.attachments === 1, 'contraption attachment loaded separately (' + api.attachments + ')');
  ok(api.bodies === 1 && api.groups === 1, 'attachment does not create extra body or group');
  const rotGroupState = api.getState()[0];
  ok(rotGroupState.bodies === 1, 'attachment not added to group body count');
  approx(rotGroupState.center[0], 100.5, 0.6, 'attachment excluded from group center/ring (' + rotGroupState.center[0].toFixed(2) + ')');
  ok(playerSet.data.markers.filter(m => m.id.indexOf('vehiclemap-structure-') === 0).length === 1,
    'attachment does not add player-list rows');
  const attMesh = api._debugMesh(uRotAttach);
  ok(attMesh && attMesh.kind === 'attachment' && attMesh.textured, 'attachment mesh uses textured block model material');
  ok(attMesh.mesh.visible === true, 'attachment visible on parent map');
  ok(attMesh.mesh.geometry.attributes.position.count === 60,
    'attachment rotor geometry renders both blocks with inner face culled (' + attMesh.mesh.geometry.attributes.position.count + ' vertices)');
  ok(!!attMesh.mesh.geometry.attributes.uv, 'attachment geometry has UVs');
  ok(Math.abs(attMesh.mesh.quaternion.y) > 0.01, 'attachment angularVelocity drives smooth spin (' + attMesh.mesh.quaternion.y.toFixed(3) + ')');
  const attMatState = api.getMaterialState();
  ok(attMatState.meshes.some(m => m.uuid === uRotAttach && m.kind === 'attachment' && m.visible),
    'material debug state reports attachment mesh');
  mapViewer.data.map.id = 'world_the_nether';
  if (mapViewer.map && mapViewer.map.data) mapViewer.map.data.id = 'world_the_nether';
  stepFrame(16);
  ok(api._debugMesh(uRotAttach).mesh.visible === false, 'attachment hidden on other dimension map');
  mapViewer.data.map.id = 'world';
  if (mapViewer.map && mapViewer.map.data) mapViewer.map.data.id = 'world';
  stepFrame(16);
  ok(api._debugMesh(uRotAttach).mesh.visible === true, 'attachment visible again on its parent map');
  fakeWall += 100;
  liveData = {
    time: fakeWall,
    bodies: [makeBody(uRotor, {
      name: '旋翼母体', position: [100, 64, 0], origin: [100, 64, 0],
      velocity: [0, 0, 0], modelHash: 930,
      blocks: [0, 0, 0, 0]
    })]
  };
  if (intervalCb) intervalCb();
  await flush(); await flush(); await flush();
  ok(api.attachments === 0 && api._debugMesh(uRotAttach) === null, 'stale attachment removed when absent from snapshot');

  console.log('\nALL PASSED: ' + passCount + ' assertions');
}

let routePanInvalidate = false;
main().catch(err => {
  console.error('TEST FAILED:', err && err.stack || err);
  process.exitCode = 1;
});
