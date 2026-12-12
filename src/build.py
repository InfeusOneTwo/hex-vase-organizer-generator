# Build the single-file app: src/index.src.html + core.js + mesh.js -> ../index.html
import os, re
here = os.path.dirname(os.path.abspath(__file__))
read = lambda n: open(os.path.join(here, n), encoding='utf-8').read()
src = read('index.src.html')
core = read('core.js').replace('export function', 'function').replace('export const', 'const')
mesh = read('mesh.js').replace('export function', 'function').replace("import earcut from 'earcut';", 'let earcut = null;')
# the import map must come before module scripts
im = re.search(r'<script type="importmap">.*?</script>\n', src, re.S).group(0)
src = src.replace(im, '').replace('</head>', im + '</head>')
src = src.replace('/*CORE*/', core).replace('/*MESH*/', mesh)
open(os.path.join(here, '..', 'index.html'), 'w', encoding='utf-8').write(src)
print('index.html written')
