"""Packages the mod: target/online/Online-Mod.zip (an "Online Mod" folder whose overlay has the JS host, the
manifest's hashes and version updated). Prints the version and the zip's SHA-256.
Usage: python package.py <version, e.g. 0.4.29+drt.2> --gadget <frida-gadget-...-windows-x86.dll> [output zip]
The JS host (step 38: no DLL of ours): the Frida Gadget goes in as overlay/dr_online.dll (the feature pack's
bridge loads that file), dr_online.config (the Gadget's config: run drt-online.js with V8) and
frida/dist/index.js as drt-online.js (run `node frida/tools/bundle.js` first). The Gadget is never in Git: pass
the 32-bit Windows build from Frida's releases."""
import hashlib
import json
import os
import shutil
import struct
import sys
import zipfile

here = os.path.dirname(os.path.abspath(__file__))
repo = os.path.dirname(here)
args = sys.argv[1:]
if '--gadget' not in args:
    sys.exit(__doc__)
i = args.index('--gadget')
if i + 1 >= len(args):
    sys.exit('--gadget needs the Gadget DLL path')
gadget = os.path.abspath(args[i + 1])
del args[i:i + 2]
if not args:
    sys.exit(__doc__)
version = args[0]
out = args[1] if len(args) > 1 else os.path.join(repo, 'target', 'online', 'Online-Mod.zip')

data = open(gadget, 'rb').read()
pe = struct.unpack_from('<I', data, 0x3c)[0]
if data[:2] != b'MZ' or data[pe:pe + 4] != b'PE\0\0' or struct.unpack_from('<H', data, pe + 4)[0] != 0x14c:
    sys.exit(f'{gadget}: not a 32-bit Windows DLL (the game is 32-bit: use frida-gadget-<version>-windows-x86.dll)')
script = os.path.join(repo, 'frida', 'dist', 'index.js')
if not os.path.exists(script):
    sys.exit('frida/dist/index.js is missing: run `node frida/tools/bundle.js` first')

src = os.path.join(repo, 'Online Mod')
stage = os.path.join(repo, 'target', 'online', 'stage')
shutil.rmtree(stage, ignore_errors=True)
shutil.copytree(src, os.path.join(stage, 'Online Mod'), ignore=shutil.ignore_patterns('GameCache*', 'Profile', 'install-backups', '*.log', 'reports', 'cloud'))
mod = os.path.join(stage, 'Online Mod')
overlay = os.path.join(mod, 'overlay')
shutil.copy(gadget, os.path.join(overlay, 'dr_online.dll'))
shutil.copy(script, os.path.join(overlay, 'drt-online.js'))
config = {'interaction': {'type': 'script', 'path': 'drt-online.js', 'on_change': 'ignore'}, 'runtime': 'v8'}
open(os.path.join(overlay, 'dr_online.config'), 'w', encoding='utf-8', newline='\n').write(json.dumps(config, indent=2) + '\n')

manifest_path = os.path.join(mod, 'overlay-manifest.json')
manifest = json.load(open(manifest_path, encoding='utf-8'))
manifest['version'] = version
for name in ('online-probe.exe', 'drt-gadget.dll', 'drt-gadget.config'):  # (older packages' files)
    manifest['files'].pop(name, None)
for name in ('dr_online.dll', 'dr_online.config', 'drt-online.js'):
    manifest['files'][name] = ''
for name in manifest['files']:  # every overlay file's hash (scripts change too)
    path = os.path.join(overlay, name)
    if not os.path.exists(path):
        sys.exit(f'overlay/{name} is in the manifest but missing')
    manifest['files'][name] = hashlib.sha256(open(path, 'rb').read()).hexdigest()
open(manifest_path, 'w', encoding='utf-8').write(json.dumps(manifest, indent=2) + '\n')
os.makedirs(os.path.dirname(out), exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for folder, _, files in os.walk(mod):
        for f in files:
            path = os.path.join(folder, f)
            z.write(path, os.path.relpath(path, stage))
print(version, hashlib.sha256(open(out, 'rb').read()).hexdigest(), out)
