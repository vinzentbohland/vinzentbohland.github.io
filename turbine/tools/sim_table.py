# Fill the case table in turbine-simulation.html from the extracted case metadata.
import json, re, sys
site = '/home/user/site'
cases = [('U08', 1.316, 8.006), ('U12', 1.836, 7.441), ('U18', 3.061, 8.047), ('U24', 4.516, 9.452)]
rows = []
for cid, hs, tp in cases:
    m = json.load(open(f'{site}/turbine/sim/{cid}.json')); st = m['stats']; s = m['summary']
    rows.append(f'                <tr><td>{int(cid[1:])} m/s</td><td>{st["wind"]["mean"]:.1f} m/s</td><td>{100*s["ti"]:.1f} %</td>'
                f'<td>H<sub>s</sub> {hs:.2f} m, T<sub>p</sub> {tp:.1f} s</td><td>{st["power"]["mean"]:.1f} MW</td><td>{s["tip_flap_max_m"]:.1f} m</td></tr>')
for cid, name, hs, tp in [('E_ECD', 'Gust (DLC 1.4)', 1.836, 7.441), ('E_GRID', 'Grid loss (DLC 2.1)', 1.836, 7.441), ('E_PARK', 'Storm, parked (DLC 6.1)', 11.307, 18.505)]:
    m = json.load(open(f'{site}/turbine/sim/{cid}.json')); st = m['stats']; s = m['summary']; T = round(m['n'] * m['dt'])
    ti = '–' if cid == 'E_ECD' else f'{100*s["ti"]:.1f} %'
    rows.append(f'                <tr><td>{name}, {T} s</td><td>{st["wind"]["mean"]:.1f} m/s</td><td>{ti}</td>'
                f'<td>H<sub>s</sub> {hs:.2f} m, T<sub>p</sub> {tp:.1f} s</td><td>{st["power"]["mean"]:.1f} MW</td><td>{s["tip_flap_max_m"]:.1f} m</td></tr>')
p = f'{site}/turbine-simulation.html'; h = open(p).read()
h = re.sub(r'(<tbody id="sim-table-body">\n).*?(\s*</tbody>)', lambda mm: mm.group(1) + '\n'.join(rows) + mm.group(2), h, flags=re.S)
open(p, 'w').write(h)
print('\n'.join(rows))
