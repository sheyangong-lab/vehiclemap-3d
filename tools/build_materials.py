#!/usr/bin/env python3
"""Build VehicleMap 3D block models + texture manifest from local Minecraft/mod jars.

Reads the BlueMap client jar and all enabled mod jars (including nested jarjar
jars), resolves blockstate -> model -> elements/faces/UV/textures, copies the
referenced PNGs under <out>/tex/, and writes <out>/materials.json (version 3).

Only reads jars and writes output files; it never removes files or modifies mods.
"""
import argparse
import glob
import io
import json
import os
import sys
import time
import zipfile
from urllib.parse import quote

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_SERVER_DIR = os.environ.get('MC_SERVER_DIR', '')
DEFAULT_CLIENT = os.environ.get('BLUEMAP_CLIENT_JAR') or (
    os.path.join(_SERVER_DIR, 'bluemap', 'minecraft-client-1.21.1.jar')
    if _SERVER_DIR else 'minecraft-client-1.21.1.jar')
DEFAULT_MODS = os.environ.get('MODS_DIR') or (
    os.path.join(_SERVER_DIR, 'mods') if _SERVER_DIR else 'mods')
DEFAULT_OUT = os.environ.get('VEHICLEMAP_MATERIALS_OUT') or os.path.join(REPO_ROOT, 'build', 'materials')

FACE_NAMES = ('down', 'up', 'north', 'south', 'west', 'east')
FACE_INDEX = {name: i for i, name in enumerate(FACE_NAMES)}
FACE_KEYS = ('up', 'down', 'north', 'east', 'south', 'west')


class ResourceIndex:
    def __init__(self):
        self.resources = {}
        self.zip_count = 0

    def add_jar(self, source, label, depth=0):
        try:
            z = zipfile.ZipFile(source)
        except Exception as exc:
            print('skip bad jar', label, exc, file=sys.stderr)
            return
        try:
            names = z.namelist()
        except Exception:
            return
        self.zip_count += 1
        for name in names:
            if name.endswith('/'):
                continue
            self.resources[name] = (z, label)
        if depth >= 4:
            return
        nested = [n for n in names
                  if n.endswith('.jar') and (n.startswith('META-INF/jarjar/') or n.startswith('META-INF/jars/'))]
        for name in nested:
            try:
                data = z.read(name)
            except Exception:
                continue
            self.add_jar(io.BytesIO(data), label + '!' + os.path.basename(name), depth + 1)

    def json(self, path):
        entry = self.resources.get(path)
        if not entry:
            return None
        try:
            return json.loads(entry[0].read(path).decode('utf-8-sig'))
        except Exception:
            return None

    def png_bytes(self, path):
        entry = self.resources.get(path)
        if not entry:
            return None
        try:
            data = entry[0].read(path)
        except Exception:
            return None
        if not data.startswith(b'\x89PNG\r\n\x1a\n'):
            return None
        return data


def split_ref(ref, default_ns='minecraft'):
    if not isinstance(ref, str):
        return None
    ref = ref.strip()
    if not ref:
        return None
    if ':' in ref:
        ns, path = ref.split(':', 1)
    else:
        ns, path = default_ns, ref
    return ns, path


def pick_model(blockstate):
    """Pick one representative model (for legacy fallback textures)."""
    if not isinstance(blockstate, dict):
        return None
    variants = blockstate.get('variants')
    if isinstance(variants, dict) and variants:
        def first_model(v):
            if isinstance(v, list):
                v = v[0] if v else None
            if isinstance(v, dict) and isinstance(v.get('model'), str):
                return v['model']
            return None
        if '' in variants:
            model = first_model(variants[''])
            if model:
                return model
        for key in variants:
            model = first_model(variants[key])
            if model:
                return model
    multipart = blockstate.get('multipart')
    if isinstance(multipart, list):
        for part in multipart:
            if not isinstance(part, dict):
                continue
            apply = part.get('apply')
            if isinstance(apply, list):
                apply = apply[0] if apply else None
            if isinstance(apply, dict) and isinstance(apply.get('model'), str):
                return apply['model']
    return None


def collect_model_chain(index, model_ref=None, inline=None):
    """Collect model JSON chain root -> node (inline node first, then parent)."""
    chain = []
    seen = set()
    cur = None
    if isinstance(inline, dict):
        chain.append(inline)
        parent = inline.get('parent')
        cur = parent if isinstance(parent, str) and parent else None
    else:
        cur = model_ref
    while cur:
        if cur in seen:
            break
        seen.add(cur)
        parsed = split_ref(cur)
        if not parsed:
            break
        ns, path = parsed
        data = index.json(f'assets/{ns}/models/{path}.json')
        if not isinstance(data, dict):
            break
        chain.append(data)
        parent = data.get('parent')
        cur = parent if isinstance(parent, str) and parent else None
    chain.reverse()
    return chain


def chain_textures(chain):
    textures = {}
    for model in chain:
        tex = model.get('textures')
        if isinstance(tex, dict):
            textures.update(tex)
    return textures


def load_model_chain(index, model_ref):
    chain = collect_model_chain(index, model_ref=model_ref)
    textures = chain_textures(chain)
    elements = None
    for model in chain:
        elems = model.get('elements')
        if isinstance(elems, list) and elems:
            elements = elems
    return textures, elements


def read_asset_text(index, resource):
    entry = index.resources.get(resource)
    if not entry:
        return None
    try:
        return entry[0].read(resource).decode('utf-8-sig', errors='replace')
    except Exception:
        return None


def resolve_texture_ref(index, ref, textures, depth=0):
    if depth > 16 or not isinstance(ref, str):
        return None
    ref = ref.strip()
    if not ref:
        return None
    if ref.startswith('#'):
        return resolve_texture_ref(index, textures.get(ref[1:]), textures, depth + 1)
    if ref.startswith('{'):
        return None
    parsed = split_ref(ref)
    if not parsed:
        return None
    ns, path = parsed
    if path.endswith('.png'):
        path = path[:-4]
    resource = f'assets/{ns}/textures/{path}.png'
    if resource in index.resources:
        return resource
    return None


def element_face_refs(elements):
    refs = {}
    if not isinstance(elements, list) or not elements:
        return refs

    def volume(el):
        try:
            a = el.get('from', [0, 0, 0])
            b = el.get('to', [16, 16, 16])
            return abs((b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]))
        except Exception:
            return 0

    for el in sorted((e for e in elements if isinstance(e, dict)), key=volume, reverse=True):
        faces = el.get('faces')
        if not isinstance(faces, dict):
            continue
        for face_name, face in faces.items():
            if face_name not in FACE_KEYS or face_name in refs:
                continue
            if isinstance(face, dict) and isinstance(face.get('texture'), str):
                refs[face_name] = face['texture']
        if len(refs) == len(FACE_KEYS):
            break
    return refs


def resolve_faces(index, textures, elements):
    """Legacy face heuristic used only for blocks with no real model elements."""
    refs = element_face_refs(elements)
    all_tex = textures.get('all')
    candidates = {
        'top': [refs.get('up'), textures.get('top'), textures.get('up'), all_tex,
                textures.get('side'), textures.get('particle'), textures.get('texture')],
        'bottom': [refs.get('down'), textures.get('bottom'), textures.get('down'), all_tex,
                   textures.get('side'), textures.get('particle'), textures.get('texture')],
        'side': [refs.get('north'), refs.get('east'), refs.get('south'), refs.get('west'),
                 textures.get('side'), textures.get('front'), all_tex,
                 textures.get('particle'), textures.get('texture')],
    }
    if not any(candidates['side']):
        for key, value in textures.items():
            if key != 'particle':
                candidates['side'].append(value)
    if not any(candidates['top']):
        candidates['top'] = list(candidates['side'])
    if not any(candidates['bottom']):
        candidates['bottom'] = list(candidates['top'])

    out = {}
    for face, refs_list in candidates.items():
        path = None
        for ref in refs_list:
            path = resolve_texture_ref(index, ref, textures)
            if path:
                break
        out[face] = path
    if not out['side']:
        out['side'] = out['top'] or out['bottom']
    if not out['top']:
        out['top'] = out['side'] or out['bottom']
    if not out['bottom']:
        out['bottom'] = out['top'] or out['side']
    return out if (out['top'] or out['bottom'] or out['side']) else None


def fallback_faces(index, block_id):
    parsed = split_ref(block_id)
    if not parsed:
        return None
    ns, path = parsed
    special = {
        'minecraft:water': 'assets/minecraft/textures/block/water_still.png',
        'minecraft:flowing_water': 'assets/minecraft/textures/block/water_still.png',
        'minecraft:lava': 'assets/minecraft/textures/block/lava_still.png',
        'minecraft:flowing_lava': 'assets/minecraft/textures/block/lava_still.png',
    }
    if block_id in special:
        p = special[block_id]
        return {'top': p, 'bottom': p, 'side': p} if p in index.resources else None
    # Beds/chests use block-entity models in-game; their blockstate models only
    # carry an oak_planks particle. Give beds their matching wool colour.
    if ns == 'minecraft' and path.endswith('_bed') and len(path) > 4:
        p = f'assets/minecraft/textures/block/{path[:-4]}_wool.png'
        if p in index.resources:
            return {'top': p, 'bottom': p, 'side': p}
    blockstate = index.json(f'assets/{ns}/blockstates/{path}.json')
    model = pick_model(blockstate) if blockstate else None
    if not model:
        model = f'{ns}:block/{path}'
    textures, elements = load_model_chain(index, model)
    if not textures:
        return None
    return resolve_faces(index, textures, elements)


def first_apply(value):
    """Normalize a blockstate variant 'apply'/value to [model, x, y, uvlock]."""
    if isinstance(value, list):
        value = value[0] if value else None
    if not isinstance(value, dict):
        return None
    model = value.get('model')
    if not isinstance(model, str) or not model:
        return None
    x = value.get('x', 0) or 0
    y = value.get('y', 0) or 0
    try:
        x = round(float(x), 4)
        y = round(float(y), 4)
    except Exception:
        x = y = 0
    return [model, x, y, 1 if value.get('uvlock') else 0]


def apply_list(value):
    if isinstance(value, dict):
        value = [value]
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        app = first_apply(item)
        if app:
            out.append(app)
    return out


def num(v, default=0.0):
    try:
        return round(float(v), 4)
    except Exception:
        return default


def face_default_uv(face_dir, fx, fy, fz, tx, ty, tz):
    if face_dir in ('down', 'up'):
        return [fx, fz, tx, tz]
    if face_dir in ('north', 'south'):
        return [fx, fy, tx, ty]
    return [fz, fy, tz, ty]


# Block entities that draw a static partial model which is not part of the
# blockstate JSON (e.g. Aeronautics propellers render their blades from a
# separate partial model in a BlockEntityRenderer). The element arrays are
# authored in the same block coordinates as the base model, so concatenating
# them before applying the blockstate variant rotation keeps them aligned.
BE_PARTIAL_MODELS = {
    'aeronautics:andesite_propeller': (
        'aeronautics:block/andesite_propeller/propeller',
        'aeronautics:block/andesite_propeller/propeller_reversed',
    ),
    'aeronautics:wooden_propeller': (
        'aeronautics:block/wooden_propeller/propeller',
        'aeronautics:block/wooden_propeller/propeller_reversed',
    ),
    'aeronautics:smart_propeller': (
        'aeronautics:block/smart_propeller/propeller',
        'aeronautics:block/smart_propeller/propeller_reversed',
    ),
}


class ModelBaker:
    def __init__(self, index):
        self.index = index
        self.tex_paths = []      # resource paths in manifest.tex order
        self.tex_index = {}
        self.models = []
        self.model_index = {}

    def tex_id(self, resource, quote_paths=True):
        if not resource:
            return -1
        idx = self.tex_index.get(resource)
        if idx is None:
            idx = len(self.tex_paths)
            self.tex_index[resource] = idx
            self.tex_paths.append(resource)
        return idx

    def partial_model_ref(self, block_id, cond):
        spec = BE_PARTIAL_MODELS.get(block_id)
        if not spec:
            return None
        reversed_flag = 'reversed=true' in str(cond or '')
        return spec[1] if reversed_flag else spec[0]

    def combine_models(self, base_idx, extra_ref):
        if not extra_ref:
            return base_idx
        extra_idx = self.bake(extra_ref)
        if extra_idx is None:
            return base_idx
        if base_idx is None:
            return extra_idx
        key = ('combo', base_idx, extra_idx)
        cached = self.model_index.get(key)
        if cached is not None:
            return cached
        base = self.models[base_idx]
        extra = self.models[extra_idx]
        combo = {
            'e': list(base.get('e', [])) + list(extra.get('e', [])),
            'm': list(base.get('m', [])) + list(extra.get('m', [])),
        }
        idx = len(self.models)
        self.models.append(combo)
        self.model_index[key] = idx
        return idx

    def bake(self, model_ref):
        if model_ref in self.model_index:
            return self.model_index[model_ref]
        chain = collect_model_chain(self.index, model_ref=model_ref)
        result = self._bake_chain(chain)
        if not result['e'] and not result['m']:
            self.model_index[model_ref] = None
            return None
        idx = len(self.models)
        self.models.append(result)
        self.model_index[model_ref] = idx
        return idx

    def _bake_chain(self, chain):
        textures = chain_textures(chain)
        elements = None
        for model in chain:
            elems = model.get('elements')
            if isinstance(elems, list) and elems:
                elements = elems
        loader_node = None
        loader = None
        for model in reversed(chain):
            ld = model.get('loader')
            if isinstance(ld, str) and ld:
                loader = ld
                loader_node = model
                break
        baked_elements = []
        meshes = []
        if loader == 'neoforge:composite' and isinstance(loader_node.get('children'), dict):
            for child in loader_node['children'].values():
                if not isinstance(child, dict):
                    continue
                sub_chain = collect_model_chain(self.index, inline=child)
                sub = self._bake_chain(sub_chain)
                baked_elements.extend(sub['e'])
                meshes.extend(sub['m'])
        elif loader == 'neoforge:obj':
            meshes.extend(self._bake_obj(loader_node, textures))
            if isinstance(elements, list):
                baked_elements.extend(self._bake_elements(elements, textures))
        else:
            if isinstance(elements, list):
                baked_elements.extend(self._bake_elements(elements, textures))
        return {'e': baked_elements, 'm': meshes}

    def _bake_elements(self, elements, textures):
        baked_elements = []
        for el in elements:
            if not isinstance(el, dict):
                continue
            fr = el.get('from')
            to = el.get('to')
            if not (isinstance(fr, list) and len(fr) == 3 and isinstance(to, list) and len(to) == 3):
                fr = [0, 0, 0]
                to = [16, 16, 16]
            fx, fy, fz = (num(fr[0]), num(fr[1]), num(fr[2]))
            tx, ty, tz = (num(to[0]), num(to[1]), num(to[2]))
            if fx > tx:
                fx, tx = tx, fx
            if fy > ty:
                fy, ty = ty, fy
            if fz > tz:
                fz, tz = tz, fz
            rot_data = None
            rot = el.get('rotation')
            if isinstance(rot, dict):
                angle = num(rot.get('angle', 0))
                axis = rot.get('axis', 'y')
                if abs(angle) > 1e-9 and axis in ('x', 'y', 'z'):
                    origin = rot.get('origin', [8, 8, 8])
                    if not (isinstance(origin, list) and len(origin) == 3):
                        origin = [8, 8, 8]
                    rot_data = [
                        ('x', 'y', 'z').index(axis),
                        angle,
                        num(origin[0]), num(origin[1]), num(origin[2]),
                        1 if rot.get('rescale') else 0
                    ]
            faces = el.get('faces')
            if not isinstance(faces, dict):
                continue
            baked_faces = []
            for fname, fdata in faces.items():
                if fname not in FACE_INDEX or not isinstance(fdata, dict):
                    continue
                tex_resource = resolve_texture_ref(self.index, fdata.get('texture'), textures)
                tex = self.tex_id(tex_resource) if tex_resource else -1
                uv = fdata.get('uv')
                if isinstance(uv, list) and len(uv) == 4:
                    u1, v1, u2, v2 = (num(uv[0]), num(uv[1]), num(uv[2]), num(uv[3]))
                else:
                    du = face_default_uv(fname, fx, fy, fz, tx, ty, tz)
                    u1, v1, u2, v2 = du
                uv_rot = int(round(num(fdata.get('rotation', 0)))) % 360
                if uv_rot not in (0, 90, 180, 270):
                    uv_rot = 0
                cull = fdata.get('cullface')
                cull_idx = FACE_INDEX.get(cull, -1) if isinstance(cull, str) else -1
                tint_idx = fdata.get('tintindex', -1)
                try:
                    tint_idx = int(tint_idx)
                except Exception:
                    tint_idx = -1
                baked_faces.append([FACE_INDEX[fname], tex, u1, v1, u2, v2, uv_rot, cull_idx, tint_idx])
            if baked_faces:
                baked_elements.append([fx, fy, fz, tx, ty, tz, rot_data, baked_faces])
        return baked_elements

    @staticmethod
    def _parse_mtl(text):
        mats = {}
        cur = None
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            parts = line.split()
            if not parts:
                continue
            key = parts[0]
            if key == 'newmtl':
                name = ' '.join(parts[1:]).strip()
                cur = {'map': None, 'tint': -1}
                mats[name] = cur
            elif cur is None:
                continue
            elif key == 'map_Kd':
                cur['map'] = parts[-1]
            elif key in ('neoforge_TintIndex', 'forge_TintIndex'):
                try:
                    cur['tint'] = int(parts[1])
                except Exception:
                    pass
        return mats

    @staticmethod
    def _norm3(x, y, z):
        ln = (x * x + y * y + z * z) ** 0.5
        if ln < 1e-9:
            return None
        return (x / ln, y / ln, z / ln)

    def _bake_obj(self, node, textures):
        model_ref = node.get('model')
        if not isinstance(model_ref, str) or not model_ref.strip():
            return []
        parsed = split_ref(model_ref.strip())
        if not parsed:
            return []
        ns, path = parsed
        obj_resource = f'assets/{ns}/{path}'
        text = read_asset_text(self.index, obj_resource)
        if text is None:
            return []
        base_dir = obj_resource.rsplit('/', 1)[0]
        flip_v = bool(node.get('flip_v'))
        positions = []
        texcoords = []
        normals = []
        materials = {}
        current_material = None
        groups = {}
        default_uv = ((0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 0.0))

        def load_mtl(lib):
            lib = lib.strip()
            if not lib:
                return
            if ':' in lib:
                lns, lpath = lib.split(':', 1)
                res = f'assets/{lns}/{lpath}'
            else:
                res = base_dir + '/' + lib
            mt = read_asset_text(self.index, res)
            if mt is not None:
                materials.update(self._parse_mtl(mt))

        def tex_index(value, depth=0):
            if not isinstance(value, str) or not value.strip() or depth > 10:
                return -1
            v = value.strip()
            if v.startswith('#'):
                return tex_index(textures.get(v[1:]), depth + 1)
            res = resolve_texture_ref(self.index, v, textures)
            return self.tex_id(res) if res else -1

        def resolve_index(token, count):
            if token == '':
                return None
            try:
                i = int(token)
            except Exception:
                return None
            return i - 1 if i > 0 else count + i

        def emit_tri(tri, uv_tri, normals_tri, tex, tint, fallback_mat):
            pts = [positions[c[0]] for c in tri]
            uv = []
            for k, (_, ti) in enumerate(uv_tri):
                if ti is not None and 0 <= ti < len(texcoords):
                    u, v = texcoords[ti]
                else:
                    u, v = default_uv[min(k, 3)]
                if flip_v:
                    v = 1.0 - v
                uv.append((u, v))
            normal = None
            for ni in normals_tri:
                if ni is not None and 0 <= ni < len(normals):
                    normal = self._norm3(*normals[ni])
                    if normal:
                        break
            if normal is None:
                a, b, c = pts
                ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
                vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
                normal = self._norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
            if normal is None:
                return
            nx, ny, nz = (round(normal[0], 4), round(normal[1], 4), round(normal[2], 4))
            key = (tex, tint, nx, ny, nz)
            g = groups.get(key)
            if g is None:
                g = {'pos': [], 'uv': [], 'idx': [], 'vmap': {}}
                groups[key] = g
            for k in range(3):
                p = pts[k]
                q = uv[k]
                pk = (round(p[0], 5), round(p[1], 5), round(p[2], 5))
                qk = (round(q[0], 5), round(q[1], 5))
                vk = (pk, qk)
                vi = g['vmap'].get(vk)
                if vi is None:
                    vi = len(g['pos']) // 3
                    g['vmap'][vk] = vi
                    g['pos'].extend(pk)
                    g['uv'].extend(qk)
                g['idx'].append(vi)

        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            # Strip inline comments except material reference tokens like map_Kd #0.
            parts = line.split()
            if not parts:
                continue
            tag = parts[0]
            if tag == 'mtllib':
                for lib in parts[1:]:
                    load_mtl(lib)
            elif tag == 'usemtl':
                current_material = ' '.join(parts[1:]).strip()
            elif tag == 'v':
                try:
                    x, y, z = float(parts[1]), float(parts[2]), float(parts[3])
                    if len(parts) >= 5:
                        w = float(parts[4])
                        if abs(w) > 1e-12:
                            x, y, z = x / w, y / w, z / w
                    positions.append((x, y, z))
                except Exception:
                    positions.append((0.0, 0.0, 0.0))
            elif tag == 'vt':
                try:
                    u = float(parts[1]) if len(parts) > 1 else 0.0
                    v = float(parts[2]) if len(parts) > 2 else 0.0
                    texcoords.append((u, v))
                except Exception:
                    texcoords.append((0.0, 0.0))
            elif tag == 'vn':
                try:
                    normals.append((float(parts[1]), float(parts[2]), float(parts[3])))
                except Exception:
                    pass
            elif tag == 'f':
                corners = []
                for token in parts[1:]:
                    seg = token.split('/')
                    vi = resolve_index(seg[0] if len(seg) > 0 else '', len(positions))
                    ti = resolve_index(seg[1] if len(seg) > 1 else '', len(texcoords))
                    ni = resolve_index(seg[2] if len(seg) > 2 else '', len(normals))
                    if vi is not None and 0 <= vi < len(positions):
                        corners.append((vi, ti, ni))
                if len(corners) < 3:
                    continue
                mat = materials.get(current_material) if current_material is not None else None
                tex = -1
                tint = -1
                if mat is not None:
                    tex = tex_index(mat.get('map'))
                    tint = mat.get('tint', -1)
                    try:
                        tint = int(tint)
                    except Exception:
                        tint = -1
                elif current_material is not None:
                    tex = tex_index(current_material)
                # Fan triangulation covers triangles, quads and n-gons.
                for j in range(1, len(corners) - 1):
                    tri = (corners[0], corners[j], corners[j + 1])
                    emit_tri(tri, [(c[0], c[1]) for c in tri], [c[2] for c in tri], tex, tint, current_material)
        meshes = []
        for (tex, tint, nx, ny, nz), g in groups.items():
            if not g['idx']:
                continue
            meshes.append([tex, g['pos'], g['uv'], g['idx'], nx, ny, nz, tint])
        return meshes

    def bake_blockstate(self, block_id):
        parsed = split_ref(block_id)
        if not parsed:
            return None
        ns, path = parsed
        blockstate = self.index.json(f'assets/{ns}/blockstates/{path}.json')
        entry = {}
        if isinstance(blockstate, dict):
            variants = blockstate.get('variants')
            if isinstance(variants, dict) and variants:
                vlist = []
                for cond, value in variants.items():
                    app = first_apply(value)
                    if not app:
                        continue
                    mid = self.bake(app[0])
                    if mid is None:
                        continue
                    extra_ref = self.partial_model_ref(block_id, cond)
                    if extra_ref:
                        mid = self.combine_models(mid, extra_ref)
                    vlist.append([str(cond), mid, app[1], app[2], app[3]])
                if len(vlist) == 1 and vlist[0][0] == '':
                    item = vlist[0]
                    entry['s'] = [item[1], item[2], item[3], item[4]]
                elif vlist:
                    entry['v'] = vlist
            multipart = blockstate.get('multipart')
            if not entry and isinstance(multipart, list) and multipart:
                plist = []
                for part in multipart:
                    if not isinstance(part, dict):
                        continue
                    apps = apply_list(part.get('apply'))
                    baked_apps = []
                    for app in apps:
                        mid = self.bake(app[0])
                        if mid is not None:
                            baked_apps.append([mid, app[1], app[2], app[3]])
                    if baked_apps:
                        plist.append([part.get('when'), baked_apps])
                if plist:
                    entry['p'] = plist
        if not entry:
            faces = fallback_faces(self.index, block_id)
            if faces:
                vals = []
                for key in ('top', 'bottom', 'side'):
                    res = faces.get(key)
                    if not res or res not in self.index.resources:
                        vals = []
                        break
                    vals.append(self.tex_id(res))
                if len(vals) == 3:
                    entry['f'] = vals
        return entry or None

    def texture_rel(self, resource):
        # assets/<ns>/textures/<rel.png> -> <ns>/<rel.png>
        rest = resource[len('assets/'):]
        ns, path = rest.split('/textures/', 1)
        return ns + '/' + path


def texture_rel(resource):
    # assets/<ns>/textures/<rel.png> -> <ns>/<rel.png>
    rest = resource[len('assets/'):]
    ns, path = rest.split('/textures/', 1)
    return ns + '/' + path


def localize_block_entry(entry, models, tex_paths):
    model_ids = set()
    if 's' in entry:
        model_ids.add(entry['s'][0])
    for item in entry.get('v', []):
        model_ids.add(item[1])
    for _when, apps in entry.get('p', []):
        for app in apps:
            model_ids.add(app[0])

    tex_ids = []

    def add_tex(t):
        if t >= 0 and t not in tex_ids:
            tex_ids.append(t)

    if 'f' in entry:
        for t in entry['f']:
            add_tex(t)
    for mid in sorted(model_ids):
        m = models[mid]
        for el in m.get('e', []):
            for face in el[7]:
                add_tex(face[1])
        for mg in m.get('m', []):
            add_tex(mg[0])

    tmap = {g: i for i, g in enumerate(tex_ids)}
    sorted_models = sorted(model_ids)
    mmap = {g: i for i, g in enumerate(sorted_models)}
    local_models = []
    for g in sorted_models:
        m = models[g]
        lm = []
        for el in m.get('e', []):
            faces = []
            for face in el[7]:
                nf = list(face)
                nf[1] = tmap.get(face[1], -1) if face[1] >= 0 else -1
                faces.append(nf)
            lm.append([el[0], el[1], el[2], el[3], el[4], el[5], el[6], faces])
        mesh_groups = []
        for mg in m.get('m', []):
            local_mg = list(mg)
            local_mg[0] = tmap.get(mg[0], -1) if mg[0] >= 0 else -1
            mesh_groups.append(local_mg)
        local_model = {}
        if lm:
            local_model['e'] = lm
        if mesh_groups:
            local_model['m'] = mesh_groups
        local_models.append(local_model)

    def ref(item):
        return [mmap[item[0]], item[1], item[2], item[3]]

    out = {}
    if 's' in entry:
        out['s'] = ref(entry['s'])
    if 'v' in entry:
        out['v'] = [[item[0]] + ref(item[1:]) for item in entry['v']]
    if 'p' in entry:
        out['p'] = [[when, [ref(app) for app in apps]] for when, apps in entry['p']]
    if 'f' in entry:
        out['f'] = [tmap[t] for t in entry['f']]
    out['models'] = local_models
    out['tex'] = [quote(texture_rel(tex_paths[t]), safe='/') for t in tex_ids]
    return out


def write_atomic(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'wb') as fh:
        fh.write(data)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--client', default=DEFAULT_CLIENT)
    ap.add_argument('--mods', default=DEFAULT_MODS)
    ap.add_argument('--out', default=DEFAULT_OUT)
    ap.add_argument('--quiet', action='store_true')
    args = ap.parse_args()

    started = time.time()
    index = ResourceIndex()
    if not os.path.isfile(args.client):
        print('client jar not found:', args.client, file=sys.stderr)
        return 2
    index.add_jar(args.client, os.path.basename(args.client))
    for jar in sorted(glob.glob(os.path.join(args.mods, '*.jar'))):
        index.add_jar(jar, os.path.basename(jar))

    block_ids = []
    for path in list(index.resources):
        if path.startswith('assets/') and '/blockstates/' in path and path.endswith('.json'):
            parts = path.split('/')
            if len(parts) == 4:
                block_ids.append(parts[1] + ':' + parts[3][:-5])
    block_ids = sorted(set(block_ids))

    baker = ModelBaker(index)
    blocks = {}
    for block_id in block_ids:
        entry = baker.bake_blockstate(block_id)
        if entry:
            blocks[block_id] = entry

    out_dir = os.path.abspath(args.out)

    # Per-block model files: the webapp fetches only blocks actually used by the
    # live palette, so the huge modded model database never loads all at once.
    models_root = os.path.join(out_dir, 'models')
    block_file_count = 0
    block_json_bytes = 0
    used_textures = set()
    for block_id, entry in blocks.items():
        local = localize_block_entry(entry, baker.models, baker.tex_paths)
        block_file_count += 1
        ns, path = block_id.split(':', 1)
        dst = os.path.join(models_root, ns, *path.split('/')) + '.json'
        payload = json.dumps(local, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        write_atomic(dst, payload)
        block_json_bytes += len(payload)
        for rel in local.get('tex', []):
            used_textures.add(rel)

    tex_root = os.path.join(out_dir, 'tex')
    written = 0
    copied_bytes = 0
    for resource in baker.tex_paths:
        data = index.png_bytes(resource)
        if not data:
            continue
        rel_url = quote(texture_rel(resource), safe='/')
        dst = os.path.join(tex_root, *rel_url.split('/'))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        write_atomic(dst, data)
        written += 1
        copied_bytes += len(data)

    manifest = {
        'version': 3,
        'tile': 16,
        'blockCount': len(blocks),
        'textureCount': len(used_textures),
        'modelsBase': 'vehiclemap/models/',
        'texturesBase': 'vehiclemap/tex/',
    }
    manifest_path = os.path.join(out_dir, 'materials.json')
    payload = json.dumps(manifest, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    write_atomic(manifest_path, payload)

    if not args.quiet:
        elem_count = sum(len(m.get('e', [])) for m in baker.models)
        face_count = sum(len(el[7]) for m in baker.models for el in m.get('e', []))
        mesh_count = sum(len(m.get('m', [])) for m in baker.models)
        mesh_tris = sum(len(mg[3]) // 3 for m in baker.models for mg in m.get('m', []))
        print(f'jars={index.zip_count} blockstates={len(block_ids)} blocks={block_file_count} '
              f'models={len(baker.models)} elements={elem_count} faces={face_count} '
              f'meshGroups={mesh_count} meshTris={mesh_tris} '
              f'textures={written} bytes={copied_bytes} blockJson={block_json_bytes}B '
              f'manifest={len(payload)}B out={out_dir} time={time.time() - started:.2f}s')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
