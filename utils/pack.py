"""Packages the mod: target/online/Online-Mod.zip (an "Online Mod" folder whose overlay has the JS host, the
manifest's hashes and version updated). Prints the version and the zip's SHA-256.
Usage: npm run build:package -- <version, e.g. 0.4.29+drt.2> [output zip]
The JS host (step 38: no DLL of ours): overlay/SDL2.dll (in Git) is frida-gadget-sdl's 32-bit build, the Frida Gadget
with SDL2 in it (https://github.com/sevenshape/frida-gadget-sdl); SDL2.config makes it run main.js, which is
dist/main.js (run `npm run build` first). On the player's PC `node prepare.js` in
Online Mod makes GameCache from the game; then GameCache/prog.exe is the game."""
import hashlib
import json
import os
import shutil
import sys
import zipfile

here = os.path.dirname(os.path.abspath(__file__))
repo = os.path.dirname(here)
args = sys.argv[1:]
if not args:
    sys.exit(__doc__)
version = args[0]
out = args[1] if len(args) > 1 else os.path.join(repo, 'target', 'online', 'Online-Mod.zip')

script = os.path.join(repo, 'dist', 'main.js')
if not os.path.exists(script):
    sys.exit('dist/main.js is missing: run `npm run build` first')

src = os.path.join(repo, 'Online Mod')
stage = os.path.join(repo, 'target', 'online', 'stage')
shutil.rmtree(stage, ignore_errors=True)
shutil.copytree(src, os.path.join(stage, 'Online Mod'), ignore=shutil.ignore_patterns('GameCache*', 'Profile', 'install-backups', '*.log', 'reports', 'cloud'))
mod = os.path.join(stage, 'Online Mod')
overlay = os.path.join(mod, 'overlay')
shutil.copy(script, os.path.join(overlay, 'main.js'))

manifest_path = os.path.join(mod, 'overlay-manifest.json')
manifest = json.load(open(manifest_path, encoding='utf-8'))
manifest['version'] = version
for name in ('online-probe.exe', 'drt-gadget.dll', 'drt-gadget.config', 'dr_online.dll', 'dr_online.config', 'drt-online.js'):  # (older packages' files)
    manifest['files'].pop(name, None)
for name in ('SDL2.dll', 'SDL2_mixer.dll', 'SDL2.config', 'main.js'):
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
