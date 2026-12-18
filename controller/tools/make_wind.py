"""Write InflowWind uniform-wind (.uni) files for the controller cases.
usage: make_wind.py <out_dir>   writes stair.uni (staircase 4-25 m/s) and step.uni (13 -> 15 -> 13 m/s)."""
import sys, os, numpy as np
PL = 0.14   # power-law shear exponent, as on the Simulation page
RAMP = 0.5  # s, a near-instant step
def write(out, name, pts):
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, name), 'w') as f:
        f.write('! Time WindSpeed WindDir VertSpeed HorizShear PwrLawVertShr LinVertShear GustSpeed UpflowAngle\n')
        for t, u in pts: f.write(f'{t:9.2f} {u:7.3f} 0 0 0 {PL} 0 0 0\n')
def stair(levels, dwell):
    pts = [(0.0, levels[0])]
    for i, u in enumerate(levels[1:], 1):
        t = i * dwell; pts += [(t, levels[i-1]), (t + RAMP, u)]
    pts.append((len(levels) * dwell + 10, levels[-1])); return pts
LEVELS = [4, 5, 6, 7, 8, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13] + list(range(14, 26))
DWELL = 60.0
STEP = [(0, 13), (40, 13), (40 + RAMP, 15), (130, 15), (130 + RAMP, 13), (240, 13)]
if __name__ == '__main__':
    write(sys.argv[1], 'stair.uni', stair(LEVELS, DWELL)); write(sys.argv[1], 'step.uni', STEP)
    print(len(LEVELS), 'levels,', len(LEVELS) * DWELL, 's')
