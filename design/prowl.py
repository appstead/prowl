"""Renders the prowl logo: the PeekOwl owl as a reviewer in round glasses, one brow raised, the other frowning.

Usage: Blender -b -P prowl.py -- <logo.png> [size] [samples] [icon.png]
"""
import math
import random
import sys

import bpy
from mathutils import Vector, noise

args = sys.argv[sys.argv.index("--") + 1:]
OUT = args[0]
SIZE = int(args[1]) if len(args) > 1 else 1024
SAMPLES = int(args[2]) if len(args) > 2 else 128
ICON = args[3] if len(args) > 3 else None
random.seed(7)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def lin(hex_color):
    def channel(c):
        c = int(c, 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return Vector([channel(hex_color[i:i + 2]) for i in (0, 2, 4)])


CREAM, BUFF, TAWNY = lin("EAD7B7"), lin("CFA46B"), lin("A8672F")
BROWN, DARK, PALE = lin("6A4426"), lin("2A190F"), lin("F6EBD8")

HEAD = (Vector((0, 0, 0)), Vector((1.16, 0.94, 1.0)))
BODY = (Vector((0, 0.16, -1.38)), Vector((1.16, 0.9, 1.25)))
EYE_X, EYE_Z, EYE_R = 0.43, 0.06, 0.27


def front_y(x, z):
    """Y of the head surface that faces the camera."""
    c, r = HEAD
    k = 1 - (x / r.x) ** 2 - (z / r.z) ** 2
    return -r.y * math.sqrt(max(k, 0.0))


def dimple(p):
    """Shallow bowl of the facial disc around each eye, with a raised rim."""
    if p.y > -0.2:
        return 0.0
    d = min(math.hypot(p.x - s * EYE_X, p.z - EYE_Z) for s in (-1, 1))
    bowl = -0.11 * max(0.0, 1 - (d / 0.5) ** 2)
    rim = 0.06 * math.exp(-((d - 0.56) / 0.07) ** 2)
    return bowl + rim


def material(name, color=None, rough=0.7, coat=0.0, attribute=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nodes = m.node_tree.nodes
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Coat Weight"].default_value = coat
    bsdf.inputs["Coat Roughness"].default_value = 0.02
    if color is not None:
        bsdf.inputs["Base Color"].default_value = (*color, 1)
    if attribute:
        a = nodes.new("ShaderNodeAttribute")
        a.attribute_name = attribute
        m.node_tree.links.new(a.outputs["Color"], bsdf.inputs["Base Color"])
    return m


FEATHER = material("feather", rough=0.62, attribute="col")


def mesh_object(name, verts, faces, mat, colors=None, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    if colors:
        attr = me.color_attributes.new("col", "FLOAT_COLOR", "POINT")
        for i, c in enumerate(colors):
            attr.data[i].color = (*c, 1)
    me.materials.append(mat)
    if smooth:
        for poly in me.polygons:
            poly.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    return ob


class Feathers:
    def __init__(self):
        self.v, self.f, self.c = [], [], []

    def add(self, p, normal, flow, length, width, color, lift=0.22, droop=0.0):
        n = normal.normalized()
        t = flow - n * flow.dot(n)
        if t.length < 1e-4:
            t = n.orthogonal()
        t.normalize()
        s = n.cross(t).normalized()
        base = len(self.v)
        # (along, across, raise, shade): a pointed vane with a darker shaft
        shape = [(0, 0, 0, 0.7), (0.3, 0.5, 0.2, 0.95), (0.3, 0, 0.34, 0.72), (0.3, -0.5, 0.2, 0.95),
                 (0.68, 0.34, 0.6, 1.1), (0.68, 0, 0.74, 0.82), (0.68, -0.34, 0.6, 1.1), (1, 0, 1, 1.18)]
        for u, w, h, shade in shape:
            self.v.append(p + t * (u * length) + s * (w * width)
                          + n * (h * lift * length) - n * (droop * u * u * length))
            self.c.append(color * shade)
        for face in [(0, 1, 2), (0, 2, 3), (1, 4, 5, 2), (2, 5, 6, 3), (4, 7, 5), (5, 7, 6)]:
            self.f.append(tuple(base + i for i in face))

    def build(self, name):
        return mesh_object(name, self.v, self.f, FEATHER, self.c)


def mix(a, b, k):
    k = min(max(k, 0.0), 1.0)
    return a * (1 - k) + b * k


def plumage(p):
    """Colour, flow direction, length and width of the feather rooted at p."""
    jitter = random.uniform(0.82, 1.16)
    mottle = noise.noise(p * 4.3)
    bars = math.sin(p.z * 17 + noise.noise(p * 2.1) * 4)
    on_face = p.y < -0.25 and p.z > -0.75
    if on_face:
        side = -1 if p.x < 0 else 1
        dx, dz = p.x - side * EYE_X, p.z - EYE_Z
        d = math.hypot(dx, dz)
        # pale "eyebrows" rising from the beak towards the ear tufts
        brow = abs(dz - (0.2 + 0.55 * side * dx))
        if brow < 0.1 and -0.34 < side * dx < 0.3 and dz > 0.1:
            return mix(PALE, BUFF, brow * 8) * jitter, Vector((side * 0.8, 0, 0.7)), 0.17, 0.045
        if abs(p.x) < 0.13 and -0.5 < p.z < 0.12:
            return PALE * jitter, Vector((p.x * 2, 0, -1)), 0.14, 0.03
        if d < 0.51:
            color = mix(PALE, BUFF, (d - 0.27) / 0.18)
            color = mix(color, TAWNY, (d - 0.38) / 0.13)
            if d < 0.34:
                color = mix(DARK, color, (d - 0.27) / 0.07)
            if noise.noise(Vector((math.atan2(dz, dx) * 9, side, 0))) < -0.2:
                color = color * 0.65
            return color * jitter, Vector((dx, 0, dz)), 0.16, 0.036
        if d < 0.6:
            color = DARK if random.random() < 0.8 else CREAM
            return color * jitter, Vector((dx, 0, dz)), 0.09, 0.04
    flow = Vector((p.x * 0.3, 0.25, -1))
    chest = p.y < -0.25 and p.z < -0.6 and abs(p.x) < 0.85
    if chest:
        streak = noise.noise(Vector((p.x * 11, p.z * 3.2, 0)))
        color = DARK if streak > 0.32 else mix(BUFF, CREAM, mottle + 0.4)
        return color * jitter, flow, 0.24, 0.075
    color = mix(BROWN, TAWNY, mottle * 1.8 + 0.2)
    if bars > 0.55:
        color = mix(color, DARK, 0.75)
    if random.random() < 0.07:
        color = CREAM
    if p.z > 0.45:
        return color * jitter, Vector((p.x * 0.8, 0.6, 0.55)), 0.13, 0.045
    return color * jitter, flow, 0.2, 0.065


def inside(p, ellipsoid, scale=0.97):
    c, r = ellipsoid
    d = p - c
    return (d.x / r.x) ** 2 + (d.y / r.y) ** 2 + (d.z / r.z) ** 2 < scale ** 2


def cover(feathers, ellipsoid, other, count, face_only=False):
    c, r = ellipsoid
    golden = math.pi * (3 - math.sqrt(5))
    for i in range(count):
        z = 1 - 2 * (i + 0.5) / count
        rad = math.sqrt(1 - z * z)
        a = golden * i
        unit = Vector((math.cos(a) * rad, math.sin(a) * rad, z))
        p = c + Vector((unit.x * r.x, unit.y * r.y, unit.z * r.z))
        if p.z < -2.4 or inside(p, other) or (face_only and not (p.y < -0.3 and p.z > -0.7)):
            continue
        n = Vector((unit.x / r.x, unit.y / r.y, unit.z / r.z)).normalized()
        if p.y < -0.3 and p.z > -0.7 and any(
                math.hypot(p.x - s * EYE_X, p.z - EYE_Z) < EYE_R * 0.98 for s in (-1, 1)):
            continue
        p = p + n * (dimple(p) if ellipsoid is HEAD else 0.0)
        color, flow, length, width = plumage(p)
        feathers.add(p - n * 0.015, n, flow, length * random.uniform(0.8, 1.25),
                     width * random.uniform(0.85, 1.2), color, lift=random.uniform(0.12, 0.3))


def underlay(ellipsoid, name, dent):
    """Dark skin under the feathers so that no gaps show through."""
    c, r = ellipsoid
    seg, rings = 96, 64
    verts, faces = [], []
    for j in range(rings + 1):
        th = math.pi * j / rings
        for i in range(seg):
            ph = 2 * math.pi * i / seg
            p = c + Vector((r.x * math.sin(th) * math.cos(ph), r.y * math.sin(th) * math.sin(ph),
                            r.z * math.cos(th))) * 1.0
            d = p - c
            n = Vector((d.x / r.x ** 2, d.y / r.y ** 2, d.z / r.z ** 2)).normalized()
            verts.append(p + n * ((dimple(p) if dent else 0.0) - 0.05))
    for j in range(rings):
        for i in range(seg):
            a, b = j * seg + i, j * seg + (i + 1) % seg
            faces.append((a, a + seg, b + seg, b))
    mesh_object(name, verts, faces, material(name, lin("5A3A22"), 0.9))


def cap(center, radius, angle, mat, color_at=None, name="cap", rings=48, seg=128):
    """Spherical cap facing the camera; color_at(k, phi) paints it from centre to edge."""
    verts, faces, colors = [], [], []
    for j in range(rings + 1):
        k = j / rings
        th = angle * k
        for i in range(seg):
            ph = 2 * math.pi * i / seg
            verts.append(center + Vector((radius * math.sin(th) * math.cos(ph), -radius * math.cos(th),
                                          radius * math.sin(th) * math.sin(ph))))
            if color_at:
                colors.append(color_at(k, ph))
    for j in range(rings):
        for i in range(seg):
            a, b = j * seg + i, j * seg + (i + 1) % seg
            faces.append((a, b, b + seg, a + seg))
    return mesh_object(name, verts, faces, mat, colors or None)


def tube(points, radii, mat, name, squash=1.0, seg=32):
    verts, faces = [], []
    for k, (p, rad) in enumerate(zip(points, radii)):
        t = (points[min(k + 1, len(points) - 1)] - points[max(k - 1, 0)]).normalized()
        a = Vector((1, 0, 0))
        a = (a - t * a.dot(t)).normalized()
        b = t.cross(a)
        for i in range(seg):
            ph = 2 * math.pi * i / seg
            verts.append(p + a * (math.cos(ph) * rad) + b * (math.sin(ph) * rad * squash))
    for k in range(len(points) - 1):
        for i in range(seg):
            x, y = k * seg + i, k * seg + (i + 1) % seg
            faces.append((x, y, y + seg, x + seg))
    faces.append(tuple(range(seg))[::-1])
    faces.append(tuple(range((len(points) - 1) * seg, len(points) * seg)))
    return mesh_object(name, verts, faces, mat)


def bezier(a, b, c, d, n=24):
    out = []
    for i in range(n + 1):
        t = i / n
        out.append(a * (1 - t) ** 3 + b * 3 * t * (1 - t) ** 2 + c * 3 * t * t * (1 - t) + d * t ** 3)
    return out


def iris_color(k, ph):
    streak = noise.noise(Vector((math.cos(ph) * 14, math.sin(ph) * 14, k * 3)))
    color = mix(lin("FFD04A"), lin("F28A12"), (k - 0.45) / 0.35)
    color = mix(color, lin("B8440A"), (k - 0.78) / 0.16)
    color = color * (1 + streak * 0.55)
    return mix(color, lin("120804"), (k - 0.9) / 0.07)


# --- plumage -----------------------------------------------------------------
underlay(HEAD, "head", True)
underlay(BODY, "body", False)
body_feathers = Feathers()
cover(body_feathers, HEAD, BODY, 26000)
cover(body_feathers, BODY, HEAD, 13000)
cover(body_feathers, HEAD, BODY, 41000, face_only=True)
body_feathers.build("plumage")

# --- ear tufts ---------------------------------------------------------------
tufts = Feathers()
for side in (-1, 1):
    for _ in range(420):
        k = random.random()
        root = Vector((side * (0.38 + 0.5 * k), -0.5 + random.uniform(-0.08, 0.12), 0))
        root.z = 0.5 + 0.28 * math.sin(k * math.pi) + 0.08 * k
        root.y = max(root.y, front_y(root.x, root.z) - 0.02)
        peak = 1 - abs(k - 0.62) * 1.6
        length = 0.2 + 0.55 * max(peak, 0) * random.uniform(0.65, 1.1)
        flow = Vector((side * (0.45 + random.uniform(-0.15, 0.2)), random.uniform(-0.05, 0.1), 1))
        color = random.choice([DARK, DARK, BROWN, TAWNY, BUFF])
        tufts.add(root, Vector((side * 0.2, -1, 0.3)), flow, length, 0.055, color.copy(), lift=0.06)
tufts.build("tufts")

# --- eyes ---------------------------------------------------------------------
lid_mat = material("lid", lin("1E110A"), 0.45)
eye_mat = material("iris", rough=0.08, coat=1.0, attribute="col")
pupil_mat = material("pupil", lin("030202"), 0.02, coat=1.0)


def squint_cut(lx, side):
    """Height of the lowered upper lid: lower towards the beak, a sceptical squint."""
    return EYE_R * 0.42 + 0.26 * side * lx


def squint_lid(center, side):
    r = EYE_R + 0.01
    n, verts, faces, index = 90, [], [], {}
    for i in range(n + 1):
        for j in range(n + 1):
            x, z = -r + 2 * r * i / n, -r + 2 * r * j / n
            if x * x + z * z > r * r or z < squint_cut(x, side) - 0.01:
                continue
            index[(i, j)] = len(verts)
            verts.append(center + Vector((x, -math.sqrt(max(r * r - x * x - z * z, 0)), z)))
    for i in range(n):
        for j in range(n):
            quad = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            if all(k in index for k in quad):
                faces.append(tuple(index[k] for k in quad))
    mesh_object("squint lid", verts, faces, lid_mat)
    lid = Feathers()
    for _ in range(700):
        th = math.sqrt(random.random()) * 1.35
        ph = random.uniform(0, 2 * math.pi)
        n_ = Vector((math.sin(th) * math.cos(ph), -math.cos(th), math.sin(th) * math.sin(ph)))
        if n_.z * r < squint_cut(n_.x * r, side) + 0.02:
            continue
        p = center + n_ * (r + 0.004)
        lid.add(p, n_, Vector((n_.x * 0.3, 0, -1)), 0.07, 0.022, mix(BUFF, CREAM, random.random()), lift=0.08, droop=0.3)
    lid.build("squint feathers")
    line = []
    for i in range(41):
        lx = -r + 2 * r * i / 40
        lz = squint_cut(lx, side)
        if lx * lx + lz * lz >= r * r:
            continue
        line.append(center + Vector((lx, -math.sqrt(max((r + 0.02) ** 2 - lx * lx - lz * lz, 0)), lz)))
    tube(line, [0.006 + 0.02 * math.sin(math.pi * i / (len(line) - 1)) for i in range(len(line))], lid_mat, "lash line")


EYE_CENTERS = {}
for side in (-1, 1):
    x = side * EYE_X
    center = Vector((x, front_y(x, EYE_Z) + 0.2, EYE_Z))
    EYE_CENTERS[side] = center
    cap(center, EYE_R, 1.45, eye_mat, iris_color, "iris")
    cap(center, EYE_R + 0.004, 0.52, pupil_mat, name="pupil")
    squint_lid(center, side)

# --- beak --------------------------------------------------------------------
base_y = front_y(0, -0.12)
spine = bezier(Vector((0, base_y + 0.08, -0.04)), Vector((0, base_y - 0.24, -0.1)),
               Vector((0, base_y - 0.26, -0.3)), Vector((0, base_y - 0.09, -0.47)))
radii = [0.125 * (1 - (i / 24) ** 1.7) + 0.004 for i in range(25)]
tube(spine, radii, material("beak", lin("4A3E36"), 0.24, coat=0.5), "beak", squash=1.25)
bristles = Feathers()
for _ in range(260):
    side = random.choice((-1, 1))
    root = Vector((side * random.uniform(0.02, 0.17), 0, random.uniform(-0.1, 0.08)))
    root.y = front_y(root.x, root.z) - 0.03
    bristles.add(root, Vector((0, -1, 0)), Vector((side * 0.5, -0.1, -1)), random.uniform(0.15, 0.3), 0.012,
                 mix(PALE, CREAM, random.random()), lift=0.3, droop=0.1)
bristles.build("bristles")

# --- brows: the left raised in an arch, the right lowered towards the beak ----------------
brows = Feathers()
for side, (inner, peak, outer) in ((-1, (0.56, 0.80, 0.62)), (1, (0.36, 0.46, 0.60))):
    for _ in range(900):
        t = random.random()
        x = side * (0.14 + 0.62 * t)
        thick = 0.05 * math.sin(math.pi * min(max(t, 0.05), 0.95))
        z = (1 - t) ** 2 * inner + 2 * t * (1 - t) * peak + t * t * outer + random.uniform(-thick, thick)
        root = Vector((x, front_y(x, z) - 0.09, z))
        dz = 2 * (1 - t) * (peak - inner) + 2 * t * (outer - peak)
        flow = Vector((side * 0.62, -0.05, dz * 0.62 + 0.05))
        color = mix(DARK, BROWN, random.random() * 0.5) * random.uniform(0.7, 1.0)
        brows.add(root, Vector((side * 0.1, -1, 0.3)), flow, random.uniform(0.17, 0.27), 0.055, color, lift=0.1)
brows.build("brows")

# --- round glasses: thin real lenses, so the eyes grow only a little ----------------------
PR_PURPLE = lin("8250DF")
LENS_R, LENS_T, GLASS_Y = 0.35, 0.028, -1.13
glass = material("glass", lin("F4F8FF"), 0.0)
glass.node_tree.nodes["Principled BSDF"].inputs["Transmission Weight"].default_value = 1.0
glass.node_tree.nodes["Principled BSDF"].inputs["IOR"].default_value = 1.5
frame = material("frame", PR_PURPLE, 0.28, coat=0.6)
frame.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 0.55
for side in (-1, 1):
    c = Vector((side * EYE_X, GLASS_Y, EYE_Z + 0.02))
    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, radius=1, location=c)
    lens = bpy.context.active_object
    lens.scale = (LENS_R, LENS_T, LENS_R)
    lens.data.materials.append(glass)
    bpy.ops.object.shade_smooth()
    bpy.ops.mesh.primitive_torus_add(major_radius=LENS_R, minor_radius=0.032, major_segments=128, minor_segments=24,
                                     location=c, rotation=(math.pi / 2, 0, 0))
    bpy.context.active_object.data.materials.append(frame)
    bpy.ops.object.shade_smooth()
    hinge = c + Vector((side * LENS_R, 0, 0.04))
    temple = bezier(hinge, hinge + Vector((side * 0.25, 0.25, 0.02)), Vector((side * 1.1, -0.55, 0.14)),
                    Vector((side * 1.16, -0.1, 0.14)))
    tube(temple, [0.026] * len(temple), frame, "temple")
inner = EYE_X - LENS_R
bridge = bezier(Vector((-inner, GLASS_Y, EYE_Z + 0.1)), Vector((-inner * 0.4, GLASS_Y - 0.06, EYE_Z + 0.22)),
                Vector((inner * 0.4, GLASS_Y - 0.06, EYE_Z + 0.22)), Vector((inner, GLASS_Y, EYE_Z + 0.1)))
tube(bridge, [0.028] * len(bridge), frame, "bridge")

# --- camera, light, render ---------------------------------------------------
target = Vector((0, 0, -0.2))
cam_data = bpy.data.cameras.new("cam")
cam_data.lens = 100
cam = bpy.data.objects.new("cam", cam_data)
cam.location = (0, -10.2, 0.35)
cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(cam)
scene.camera = cam


def area(name, location, energy, size, color):
    light = bpy.data.lights.new(name, "AREA")
    light.energy, light.size, light.color = energy, size, color
    ob = bpy.data.objects.new(name, light)
    ob.location = location
    ob.rotation_euler = (target - ob.location).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(ob)


area("key", (-3.2, -4.2, 3.0), 330, 1.6, (1.0, 0.9, 0.78))
area("fill", (3.6, -4.0, 0.2), 90, 3.5, (0.72, 0.8, 1.0))
area("rim right", (3.0, 2.2, 1.8), 420, 1.2, (0.45, 0.58, 1.0))
area("rim left", (-3.0, 2.4, 1.0), 250, 1.2, (1.0, 0.62, 0.3))

world = bpy.data.worlds.new("w")
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = (0.05, 0.06, 0.12, 1)
bg.inputs["Strength"].default_value = 1.0
scene.world = world

scene.render.engine = "CYCLES"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
try:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for device in prefs.devices:
        device.use = True
    scene.cycles.device = "GPU"
except Exception as error:  # CPU rendering still works
    print("GPU unavailable:", error)

scene.render.resolution_x = scene.render.resolution_y = SIZE
scene.render.film_transparent = True
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "Standard"
scene.render.filepath = OUT
bpy.ops.render.render(write_still=True)

if ICON:
    import numpy as np

    img = bpy.data.images.load(OUT)
    w, h = img.size
    fg = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u, v = (xx + 0.5) / w * 2 - 1, (yy + 0.5) / h * 2 - 1
    # sRGB gradient, top lighter: the dark navy of PeekOwl's background
    top, bottom = np.array([0.16, 0.13, 0.30]), np.array([0.05, 0.05, 0.12])
    t = ((v + 1) / 2)[..., None]
    bg = bottom * (1 - t) + top * t
    glow = np.exp(-((u + 0.1) ** 2 + (v - 0.05) ** 2) / 0.35)[..., None]
    bg = bg + glow * np.array([0.10, 0.06, 0.20])
    radius, half = 0.42, 1.0
    q = np.maximum(np.abs(np.stack([u, v], -1)) - (half - radius), 0)
    dist = np.sqrt((q ** 2).sum(-1)) - radius
    mask = np.clip(0.5 - dist * w / 2, 0, 1)
    a = fg[..., 3:4]
    rgb = fg[..., :3] * a + bg * (1 - a)
    out = np.concatenate([rgb, mask[..., None]], -1)
    icon = bpy.data.images.new("icon", w, h, alpha=True)
    icon.pixels[:] = out.ravel()
    icon.filepath_raw = ICON
    icon.file_format = "PNG"
    icon.save()
