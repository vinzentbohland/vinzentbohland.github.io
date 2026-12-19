"""Reference numbers from the official windIO beam properties of the blade (an independent check of the FE model).
usage: beam_check.py IEA-15-240-RWT.yaml [load_U12.json]
Clamped Euler-Bernoulli beam: natural frequencies with flap/edge coupling (K44, K45, K55), tip sag under 1 g along the
flapwise axis, mass, and (optionally) the tip deflection under an OpenFAST flapwise moment distribution."""
import sys, json, yaml, numpy as np
from scipy.linalg import eigh

def props(path):
    d = yaml.safe_load(open(path)); B = d['components']['blade']; EP = B['structure']['elastic_properties']
    return B['reference_axis']['z']['values'][-1], EP['stiffness_matrix'], EP['inertia_matrix']

def freqs(path, n=120, nmodes=4):
    L, K, I = props(path); g = np.array(K['grid']); gi = np.array(I['grid']); m = np.array(I['mass'])
    z = np.linspace(0, L, n + 1); N = 4*(n + 1); Kg = np.zeros((N, N)); Mg = np.zeros((N, N))
    for e in range(n):
        zm = 0.5*(z[e] + z[e+1]); l = z[e+1] - z[e]; q = zm/L
        D = np.array([[np.interp(q, g, K['K44']), np.interp(q, g, K['K45'])], [np.interp(q, g, K['K45']), np.interp(q, g, K['K55'])]])
        mm = np.interp(q, gi, m)
        kb = 1/l**3*np.array([[12, 6*l, -12, 6*l], [6*l, 4*l*l, -6*l, 2*l*l], [-12, -6*l, 12, -6*l], [6*l, 2*l*l, -6*l, 4*l*l]])
        mb = mm*l/420*np.array([[156, 22*l, 54, -13*l], [22*l, 4*l*l, 13*l, -3*l*l], [54, 13*l, 156, -22*l], [-13*l, -3*l*l, -22*l, 4*l*l]])
        ix = [np.array([4*e, 4*e+1, 4*e+4, 4*e+5]), np.array([4*e+2, 4*e+3, 4*e+6, 4*e+7])]
        for a in range(2):
            Mg[np.ix_(ix[a], ix[a])] += mb
            for b in range(2): Kg[np.ix_(ix[a], ix[b])] += D[a, b]*kb
    w = eigh(Kg[4:, 4:], Mg[4:, 4:], eigvals_only=True)[:nmodes]
    return (np.sqrt(w)/2/np.pi).tolist()

def deflection(path, z, M, k='K55'):
    L, K, I = props(path); kap = M/np.interp(z/L, np.array(K['grid']), K[k])
    th = np.r_[0, np.cumsum(0.5*(kap[1:] + kap[:-1])*np.diff(z))]
    return float(np.r_[0, np.cumsum(0.5*(th[1:] + th[:-1])*np.diff(z))][-1])

def gravity_sag(path, gacc=9.81):
    L, K, I = props(path); z = np.linspace(0, L, 4001); q = np.interp(z/L, np.array(I['grid']), I['mass'])*gacc
    V = np.r_[np.cumsum((0.5*(q[1:] + q[:-1])*np.diff(z))[::-1])[::-1], 0]
    M = np.r_[np.cumsum((0.5*(V[1:] + V[:-1])*np.diff(z))[::-1])[::-1], 0]
    return deflection(path, z, M, 'K55')

def mass(path):
    L, K, I = props(path); return float(np.trapezoid(I['mass'], np.array(I['grid'])*L))

if __name__ == '__main__':
    p = sys.argv[1]
    print('coupled bending frequencies (Hz):', np.round(freqs(p), 3))
    print('mass (kg):', round(mass(p)), ' tip sag under 1 g flapwise (m):', round(gravity_sag(p), 3))
    if len(sys.argv) > 2:
        J = json.load(open(sys.argv[2])); z = np.linspace(0, 117, 2001)
        print('tip deflection under the OpenFAST moment distribution (m):', round(deflection(p, z, np.interp(z, J['r'], J['My_of'])), 2))
