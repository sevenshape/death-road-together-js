"""Dev runner: start the game under Frida with dist/index.js injected before its first instruction runs.

    py -I frida/tools/spawn.py <game exe> [script]   (script defaults to frida/dist/index.js)

Needs the frida Python package (pip/pipx frida-tools). The game inherits this process's environment
and working directory, so "Online Mod/Launch Online.ps1 -Frida <frida folder>" uses it in place of
Start-Process, and tests/two_copies.ps1 -Frida runs one per copy. Prints the script's console, waits for
the game and exits with its exit code.
  DRT_SPAWN_PIDFILE=<path>: write the game's process id there once it runs (the bench finds its window).
  DRT_SPAWN_LOG=<path>: write what it would print to that file instead.
"""
import os
import sys
import threading

import frida


LOG = None


def say(*parts):
    text = ' '.join(str(p) for p in parts)
    if not LOG:
        print(text, flush=True)
    else:
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(text + '\n')


def main():
    global LOG
    LOG = os.environ.get('DRT_SPAWN_LOG')
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    exe = os.path.abspath(sys.argv[1])
    here = os.path.dirname(os.path.abspath(__file__))
    script_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(here, '..', 'dist', 'index.js')
    source = open(script_path, encoding='utf-8').read()

    device = frida.get_local_device()
    # (DRT_NO_GADGET: a game folder with the production Gadget (drt-gadget.dll) must not load a second JS host)
    pid = device.spawn([exe], cwd=os.path.dirname(exe), env=dict(os.environ, DRT_NO_GADGET='1'))
    session = device.attach(pid)
    done = threading.Event()
    exit_code = {'code': 0}

    def on_message(message, data):
        if message['type'] == 'error':
            say('[drt-js] SCRIPT ERROR', message.get('stack') or message.get('description'))
        else:
            say(message.get('payload'))

    def on_detached(reason, crash):
        if crash is not None:
            say('[spawn] game crashed:', crash.summary)
            exit_code['code'] = 3
        elif reason not in ('process-terminated', 'application-requested'):
            say('[spawn] detached:', reason)
        done.set()

    session.on('detached', on_detached)
    # V8, not Frida's default QuickJS: the vote art's per-frame drawing is several times faster
    script = session.create_script(source, name='death-road-together', runtime=os.environ.get('DRT_FRIDA_RUNTIME', 'v8'))
    script.on('message', on_message)
    script.set_log_handler(lambda level, text: say(text))
    script.load()
    device.resume(pid)
    pidfile = os.environ.get('DRT_SPAWN_PIDFILE')
    if pidfile:
        with open(pidfile, 'w') as f:
            f.write(str(pid))
    say(f'[spawn] game pid {pid} running with {os.path.basename(script_path)}')
    try:
        done.wait()
    except KeyboardInterrupt:
        session.detach()
    sys.exit(exit_code['code'])


if __name__ == '__main__':
    main()
