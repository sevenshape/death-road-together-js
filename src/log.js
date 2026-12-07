'use strict';
// Logging for the Frida host. Lines go to Frida's console (the dev runner prints them) and, once the
// save folder is known, to <save>/online-js.log next to the DLL's online.log.

let file = null;

function stamp() {
    return new Date().toISOString().slice(11, 23);
}

function write(level, args) {
    const text = args.map(a => (a instanceof Error ? a.stack || String(a) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const line = `${stamp()} [drt-js] ${level} ${text}`;
    if (level === 'ERROR') console.error(line); else console.log(line);
    if (file) {
        try { file.write(line + '\n'); file.flush(); } catch (e) { file = null; }
    }
}

function openLogFile(path) {
    try { file = new File(path, 'a'); } catch (e) { write('WARN', ['cannot open log file', path, e]); }
}

module.exports = {
    openLogFile,
    info: (...a) => write('INFO', a),
    warn: (...a) => write('WARN', a),
    error: (...a) => write('ERROR', a),
};
