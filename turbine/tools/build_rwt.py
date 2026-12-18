"""Build a glTF of the IEA-15-240-RWT (monopile) from its windIO ontology file.
Usage: python build_rwt.py IEA-15-240-RWT.yaml turbine_only.glb [site_model.glb]
The optional third file adds the translucent sea surface; that is the file served on the site.
An optional fourth file gets the separate, animatable parts used by turbine-simulation.html.
Also writes turbine_only_zup.stl (Z-up, metres) for checks.
Frame (before export): x = upwind (shaft direction), z = up, origin at tower axis / mean sea level."""
import sys, yaml, numpy as np, trimesh
from scipy.interpolate import PchipInterpolator as P

d = yaml.safe_load(open(sys.argv[1]))
C = d['components']; B = C['blade']; O = B['outer_shape']
f = lambda e: P(e['grid'], e['values'])

# ---------- airfoil family, resampled to a common parametrisation ----------
NP = 70
xc = 0.5 * (1 - np.cos(np.linspace(0, np.pi, NP)))            # 0 (LE) .. 1 (TE), cosine spaced
def resample(a):
    x = np.array(a['coordinates']['x']); y = np.array(a['coordinates']['y'])
    i = np.argmin(x)
    xu, yu = x[:i+1][::-1], y[:i+1][::-1]                        # LE -> TE upper
    xl, yl = x[i:], y[i:]                                        # LE -> TE lower
    yu = np.interp(xc, xu, yu); yl = np.interp(xc, xl, yl)
    return yu, yl
afs = {a['name']: (a['rthick'], *resample(a)) for a in d['airfoils']}
fam = sorted(afs.values(), key=lambda t: t[0])
def airfoil(rt):
    th = np.array([t[0] for t in fam])
    j = np.clip(np.searchsorted(th, rt), 1, len(th) - 1)
    t0, t1 = fam[j-1], fam[j]
    w = np.clip((rt - t0[0]) / (t1[0] - t0[0]), 0, 1)
    yu = (1-w)*t0[1] + w*t1[1]; yl = (1-w)*t0[2] + w*t1[2]
    s = rt / max(np.max(yu - yl), 1e-9)                         # rescale to exact rel. thickness
    yc = 0.5*(yu + yl)
    return yc + s*(yu - yc), yc + s*(yl - yc)

# ---------- blade in blade-root frame: zb span, xb flapwise (+ = downwind/suction), yb edgewise ----------
L = B['reference_axis']['z']['values'][-1]
s = np.unique(np.concatenate([np.linspace(0, 1, 90), 1 - np.geomspace(1e-3, 0.08, 15), np.linspace(0, 0.3, 40)]))
s = s[(s >= 0) & (s <= 1)]
chord, twist = f(O['chord'])(s), np.radians(f(O['twist'])(s))
off, rth = f(O['section_offset_y'])(s), np.clip(f(O['rthick'])(s), 0.2, 1.0)
zb = f(B['reference_axis']['z'])(s); xb = f(B['reference_axis']['x'])(s)
loops = []
for k in range(len(s)):
    yu, yl = airfoil(rth[k])
    cx = np.concatenate([xc, xc[::-1][1:-1]])                  # LE->TE upper, TE->LE lower (closed)
    cy = np.concatenate([yu, yl[::-1][1:-1]])
    a = (off[k] - cx * chord[k])                                # along chord, + toward leading edge
    t = cy * chord[k]                                           # + toward suction side
    th = twist[k]
    # LE direction = cos(th)*rot - sin(th)*upwind ; suction normal = sin(th)*rot + cos(th)*downwind
    rot = a*np.cos(th) + t*np.sin(th)
    flap = -a*np.sin(th) + t*np.cos(th)                         # + downwind (LE turns upwind with twist)
    loops.append(np.c_[xb[k] + flap, rot, np.full_like(rot, zb[k])])
loops.insert(0, loops[0] + [0, 0, -1.0])                     # root sleeve 1 m into the hub
loops = np.array(loops); nL, nP, _ = loops.shape
V = loops.reshape(-1, 3); F = []
for k in range(nL - 1):
    for i in range(nP):
        a, b = k*nP + i, k*nP + (i+1) % nP
        c, e = a + nP, b + nP
        F += [[a, b, e], [a, e, c]]
tip = len(V); V = np.vstack([V, loops[-1].mean(0)]); F += [[(nL-1)*nP + i, (nL-1)*nP + (i+1) % nP, tip] for i in range(nP)]
root = len(V); V = np.vstack([V, loops[0].mean(0)]); F += [[(i+1) % nP, i, root] for i in range(nP)]
blade = trimesh.Trimesh(V, F, process=True)
if blade.volume < 0: blade.invert()                            # outward-facing normals (else back-face culling hides the outer skin)
assert blade.is_watertight and blade.is_winding_consistent and blade.volume > 0

# ---------- assemble rotor ----------
hubD = C['hub']['diameter']; cone = np.radians(C['hub']['cone_angle'])
dt = C['drivetrain']['outer_shape']; tilt = np.radians(dt['uptilt'])
tower_top = C['tower']['reference_axis']['z']['values'][-1]
hub_c = np.array([dt['overhang'], 0.0, tower_top + dt['distance_tt_hub']])
R = trimesh.transformations.rotation_matrix
T = trimesh.transformations.translation_matrix
# blade frame -> rotor frame (rotor frame: X = upwind along shaft, Z = blade-1 radial direction, Y = rotation)
# flap(+downwind) maps to -X, edge maps to Y, span to Z; precone leans blade upwind (+X)
to_rotor = np.array([[-1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], float)
parts = []
for ib in range(3):
    M = T([0, 0, hubD/2]) @ to_rotor
    M = R(cone, [0, 1, 0]) @ M                                 # precone: span leans upwind (+X)
    M = R(np.radians(120*ib), [1, 0, 0]) @ M
    M = T(hub_c) @ R(-tilt, [0, 1, 0]) @ M                     # shaft nose up
    parts.append(blade.copy().apply_transform(M))
# hub / spinner: ellipsoidal nose on a short cylinder, along the tilted shaft
sp = trimesh.creation.capsule(height=hubD*0.35, radius=hubD/2, count=[128, 64])
sp.apply_transform(R(np.pi/2, [0, 1, 0])); sp.apply_scale([1.0, 1, 1])
parts.append(sp.apply_transform(T(hub_c) @ R(-tilt, [0, 1, 0]) @ T([0.5, 0, 0])))
# direct-drive generator (radius/length from the ontology) + schematic nacelle housing
g = C['drivetrain']['generator']
gen = trimesh.creation.cylinder(radius=g['radius'], height=g['length'], sections=128)
gen.apply_transform(R(np.pi/2, [0, 1, 0]))
parts.append(gen.apply_transform(T(hub_c) @ R(-tilt, [0, 1, 0]) @ T([-hubD/2 - g['length']/2 - 0.6, 0, 0])))
nac = trimesh.creation.box(extents=[11.0, 7.5, 6.5])
parts.append(nac.apply_transform(T([0.5, 0, tower_top + 2.4]) @ R(-tilt, [0, 1, 0])))   # sits 0.6 m over the tower top so the tilt leaves no gap
# tower + monopile from outer diameters (cones between stations), down to the seabed
def column(z, dia):
    pts = [[0, z[0]]] + [[di/2, zi] for zi, di in zip(z, dia)] + [[0, z[-1]]]
    return trimesh.creation.revolve(np.array(pts), sections=128)
tw = C['tower']; mp = C['monopile']
water_depth = 30.0                                              # IEA 15 MW monopile site (Gaertner et al. 2020)
zm = np.array(mp['reference_axis']['z']['values']); dm = np.array(mp['outer_shape']['outer_diameter']['values'])
keep = (zm >= -water_depth) & (zm < tw['reference_axis']['z']['values'][0])
zc = np.r_[-water_depth, zm[keep], tw['reference_axis']['z']['values']]
dc = np.r_[dm[keep][0], dm[keep], tw['outer_shape']['outer_diameter']['values']]
parts.append(column(zc, dc))                                    # monopile (seabed to 15 m) + tower as one closed surface

for p_ in parts:
    if p_.volume < 0: p_.invert()
    assert p_.is_watertight and p_.is_winding_consistent and p_.volume > 0
print('part volumes', [round(p_.volume) for p_ in parts])
# split vertices at sharp edges (>35 deg) so boxes, caps and the blade trailing edge shade crisply
parts = [trimesh.graph.smooth_shade(p_, angle=np.radians(35)) for p_ in parts]
mesh = trimesh.util.concatenate(parts)
print("blade faces", len(blade.faces), "total faces", len(mesh.faces))
tips = [p.vertices[np.argmax(np.linalg.norm(p.vertices - hub_c, axis=1))] for p in parts[:3]]
for t in tips: print("tip", np.round(t, 2))
print("hub centre", hub_c.round(3))
mesh.export(sys.argv[2].replace('.glb', '_zup.stl'))
# to glTF (Y-up)
mesh.apply_transform(R(-np.pi/2, [1, 0, 0]))
mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
    baseColorFactor=[170, 178, 188, 255], metallicFactor=0.1, roughnessFactor=0.55))
mesh.export(sys.argv[2])

# ---------- optional scene with translucent sea surface ----------
if len(sys.argv) > 3:
    water = trimesh.creation.cylinder(radius=45.0, height=0.2, sections=96)
    water.apply_transform(R(-np.pi/2, [1, 0, 0]))
    water.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        baseColorFactor=[40, 110, 160, 90], metallicFactor=0.0, roughnessFactor=0.2, alphaMode='BLEND', doubleSided=True))
    sc = trimesh.Scene(); sc.add_geometry(mesh, node_name='turbine'); sc.add_geometry(water, node_name='sea_surface')
    sc.export(sys.argv[3])

# ---------- optional: separate, animatable parts for turbine/animate (4th argument) ----------
# Parts are written in OpenFAST/ElastoDyn axes (x downwind, y to port, z up; Z-up, not glTF's Y-up), each in its own local frame:
#   blade    : ElastoDyn blade frame b at the blade root (xb toward the suction side/downwind, yb toward the trailing edge, zb along the span)
#   hub      : shaft frame at the hub centre (x along the tilted shaft, downwind)
#   nacelle  : yaw-bearing frame at the tower top (nacelle box + generator, tilt included)
#   tower    : tower from its base, finely sliced in z so it can bend; monopile: static, seabed to transition piece
if len(sys.argv) > 4:
    S2E = np.diag([-1.0, -1.0, 1.0, 1.0])                        # script frame (X upwind) -> ElastoDyn frame (x downwind): 180 deg about z
    bl = blade.copy(); bl.apply_transform(np.diag([1.0, -1.0, 1.0, 1.0]));   # trimesh flips the winding for mirror transforms; mesh frame (y = direction of motion) -> b frame (yb = toward TE)
    assert bl.volume > 0
    tilt_inv = R(tilt, [0, 1, 0]) @ T(-hub_c)                   # undo the hub placement: script frame -> shaft frame (X upwind)
    hub = parts[3].copy().apply_transform(S2E @ tilt_inv)
    top = T([0, 0, -tower_top])
    nacelle = trimesh.util.concatenate([parts[4].copy().apply_transform(S2E), parts[5].copy().apply_transform(S2E)]).apply_transform(top)
    zt = np.array(tw['reference_axis']['z']['values']); dt_ = np.array(tw['outer_shape']['outer_diameter']['values'])
    zf = np.unique(np.r_[zt, np.arange(zt[0], zt[-1], 2.0)])
    tower = column(zf, np.interp(zf, zt, dt_))
    mono = column(np.r_[-water_depth, zm[keep], zt[0]], np.r_[dm[keep][0], dm[keep], dt_[0]])
    sc = trimesh.Scene()
    for nm, m_ in [('blade', bl), ('hub', hub), ('nacelle', nacelle), ('tower', tower), ('monopile', mono)]:
        m_ = trimesh.graph.smooth_shade(m_, angle=np.radians(35))
        m_.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
            baseColorFactor=[170, 178, 188, 255], metallicFactor=0.1, roughnessFactor=0.55))
        sc.add_geometry(m_, node_name=nm, geom_name=nm)
    sc.export(sys.argv[4])
    print('parts: hub centre rel. tower top (x downwind, z up)', (S2E[:3, :3] @ hub_c - [0, 0, tower_top]).round(3),
          'tower top', tower_top, 'tower base', zt[0], 'hub radius', hubD/2, 'tilt', np.degrees(tilt), 'cone', np.degrees(cone))
