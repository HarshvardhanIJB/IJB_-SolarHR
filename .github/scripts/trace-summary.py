# MEASURING ONLY (this branch never lands). Reads the compiler's trace (tsc --generateTrace) line by
# line and says where the check time went: by file, by area of the repository, and the slowest single
# steps. Usage: trace-summary.py <trace.json> <repository root>
import json
import re
import sys
from collections import defaultdict

trace, root = sys.argv[1], sys.argv[2].rstrip('/') + '/'
files = defaultdict(float)
open_file = None
slow = []
kinds = defaultdict(float)
for raw in open(trace, encoding='utf8', errors='replace'):
    line = raw.strip().rstrip(',')
    if not line.startswith('{'):
        continue
    try:
        event = json.loads(line)
    except ValueError:
        continue
    name, phase = event.get('name'), event.get('ph')
    args = event.get('args') or {}
    if name == 'checkSourceFile':
        if phase == 'B':
            open_file = (args.get('path', '?'), event['ts'])
        elif phase == 'E' and open_file:
            files[open_file[0]] += (event['ts'] - open_file[1]) / 1e6
            open_file = None
        elif phase == 'X':
            files[args.get('path', '?')] += event.get('dur', 0) / 1e6
    elif phase == 'X' and event.get('dur', 0) >= 500_000:
        kinds[name] += event['dur'] / 1e6
        slow.append((event['dur'] / 1e6, name, args.get('path', ''), args.get('pos', args.get('kind', ''))))


def short(path):
    return path[len(root):] if path.startswith(root) else re.sub(r'^.*/node_modules/', 'node_modules/', path)


def area(path):
    p = short(path).split('/')
    if p[0] == 'node_modules':
        return 'declaration files of dependencies'
    if p[:3] == ['apps', 'web', 'src']:
        return '/'.join(p[:5]) if len(p) > 5 and p[3] in ('components', 'server', 'app') else '/'.join(p[:4])
    if p[:2] == ['apps', 'web']:
        return '/'.join(p[:3])
    if p[:2] == ['packages', 'modules']:
        return 'packages/modules (all)'
    return '/'.join(p[:2])


total = sum(files.values())
by_area = defaultdict(float)
count = defaultdict(int)
for path, seconds in files.items():
    by_area[area(path)] += seconds
    count[area(path)] += 1
out = [f'{len(files)} files checked, {total:.0f} s in all.']
out.append('By area: ' + '; '.join(f'{a} {s:.0f} s ({count[a]} files)' for a, s in sorted(by_area.items(), key=lambda x: -x[1])[:22]))
print('::notice title=Trace areas::' + ' '.join(out)[:3800])
top = sorted(files.items(), key=lambda x: -x[1])[:28]
print('::notice title=Trace slowest files::' + '; '.join(f'{short(p)} {s:.1f} s' for p, s in top)[:3800])
share = sum(s for _, s in sorted(files.items(), key=lambda x: -x[1])[:50])
over = sum(1 for s in files.values() if s >= 1)
print(f'::notice title=Trace spread::The 50 slowest files take {share:.0f} s of {total:.0f} s; {over} files take 1 s or more each.')
slow.sort(reverse=True)
print('::notice title=Trace slowest steps::' + '; '.join(f'{d:.1f} s {n} {short(p)}:{pos}' for d, n, p, pos in slow[:22])[:3800])
print('::notice title=Trace step kinds::Steps of half a second or more, added up by kind: ' + '; '.join(f'{k} {s:.0f} s' for k, s in sorted(kinds.items(), key=lambda x: -x[1])[:12]))
