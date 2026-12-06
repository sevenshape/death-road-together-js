"""Packages the merged mod: target/online/Online-Mod.zip (an "Online Mod" folder with the freshly built
dr_online.dll, the manifest's hash and version updated). Prints the version and the zip's SHA-256.
Usage: python package.py <version, e.g. 0.4.29+drt.2> [output zip] [--frida <frida-gadget-...-windows-x86.dll>]
--frida: the production JS host goes in too: the Gadget as overlay/drt-gadget.dll, its config
(drt-gadget.config: the script, V8) and frida/dist/index.js as drt-online.js (run `node frida/tools/bundle.js`
first). dr_online.dll loads the Gadget at the bridge's start. The Gadget is never in Git: pass the 32-bit
Windows build from Frida's releases."""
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
gadget = None
if '--frida' in args:
    i = args.index('--frida')
    if i + 1 >= len(args):
        sys.exit('--frida needs the Gadget DLL path')
    gadget = os.path.abspath(args[i + 1])
    del args[i:i + 2]
version = args[0]
out = args[1] if len(args) > 1 else os.path.join(repo, 'target', 'online', 'Online-Mod.zip')
src = os.path.join(repo, 'Online Mod')
stage = os.path.join(repo, 'target', 'online', 'stage')
shutil.rmtree(stage, ignore_errors=True)
shutil.copytree(src, os.path.join(stage, 'Online Mod'), ignore=shutil.ignore_patterns('GameCache*', 'Profile', 'install-backups', '*.log'))
mod = os.path.join(stage, 'Online Mod')
shutil.copy(os.path.join(repo, 'target', 'online', 'dr_online.dll'), os.path.join(mod, 'overlay', 'dr_online.dll'))
manifest_path = os.path.join(mod, 'overlay-manifest.json')
manifest = json.load(open(manifest_path, encoding='utf-8'))
manifest['version'] = version
FRIDA_FILES = ('drt-gadget.dll', 'drt-gadget.config', 'drt-online.js')
for name in FRIDA_FILES:
    manifest['files'].pop(name, None)
if gadget:
    data = open(gadget, 'rb').read()
    pe = struct.unpack_from('<I', data, 0x3c)[0]
    if data[:2] != b'MZ' or data[pe:pe + 4] != b'PE\0\0' or struct.unpack_from('<H', data, pe + 4)[0] != 0x14c:
        sys.exit(f'{gadget}: not a 32-bit Windows DLL (the game is 32-bit: use frida-gadget-<version>-windows-x86.dll)')
    script = os.path.join(repo, 'frida', 'dist', 'index.js')
    if not os.path.exists(script):
        sys.exit('frida/dist/index.js is missing: run `node frida/tools/bundle.js` first')
    shutil.copy(gadget, os.path.join(mod, 'overlay', 'drt-gadget.dll'))
    shutil.copy(script, os.path.join(mod, 'overlay', 'drt-online.js'))
    config = {'interaction': {'type': 'script', 'path': 'drt-online.js', 'on_change': 'ignore'}, 'runtime': 'v8'}
    open(os.path.join(mod, 'overlay', 'drt-gadget.config'), 'w', encoding='utf-8', newline='\n').write(json.dumps(config, indent=2) + '\n')
    for name in FRIDA_FILES:
        manifest['files'][name] = ''
for name in manifest['files']:  # every overlay file's hash (scripts change too)
    path = os.path.join(mod, 'overlay', name)
    if os.path.exists(path):
        manifest['files'][name] = hashlib.sha256(open(path, 'rb').read()).hexdigest()
open(manifest_path, 'w', encoding='utf-8').write(json.dumps(manifest, indent=2) + '\n')
os.makedirs(os.path.dirname(out), exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for folder, _, files in os.walk(mod):
        for f in files:
            path = os.path.join(folder, f)
            z.write(path, os.path.relpath(path, stage))
print(version, hashlib.sha256(open(out, 'rb').read()).hexdigest(), out, '(with the Frida JS host)' if gadget else '')
