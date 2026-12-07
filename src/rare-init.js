'use strict';
// One hook on dr_rare_unlocks.dll's dr_rare_init for the modules that act after it (each VM boot): Frida
// skipped the onLeave of a listener attached there after qa-words.js's (whose onLeave detaches listeners),
// so the dispatch-slot modules share this one, attached by the first of them.
const log = require('./log');

const subscribers = [];
let hooked = false, arg = null;

function hook(m) {
    if (hooked || m.name.toLowerCase() !== 'dr_rare_unlocks.dll') return;
    const init = m.findExportByName('dr_rare_init');
    if (!init) return;
    hooked = true;
    Interceptor.attach(init, {
        onEnter(a) { arg = a[0]; },
        onLeave() {
            for (const s of subscribers) {
                try { s.after(m, arg); } catch (e) { log.error(`${s.name}: after dr_rare_init`, e); }
            }
        },
    });
}

// after(module, the struct .drmod passed) runs when each dr_rare_init returns
function afterRareInit(name, after) {
    subscribers.push({ name, after });
    if (subscribers.length > 1) return;
    const m = Process.findModuleByName('dr_rare_unlocks.dll');
    if (m) hook(m); else Process.attachModuleObserver({ onAdded: hook });
}

module.exports = { afterRareInit };
