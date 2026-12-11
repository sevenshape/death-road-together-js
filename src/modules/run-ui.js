'use strict';
// The shared run's UI, ported from src/online/run_ui.h:
//  - the road between stops: the host's state (driving / paused / unavailable) goes to the guests
//    (RoadPause) whenever it changes; Space / Esc (or PAUSE ROAD) pauses or drives on; a guest asks the host;
//  - the host's Activity packets on a guest: the run starts (town / road), ends (victory / defeat), the
//    party goes back to the lobby, or the host removed you;
//  - ReturnLobby from a guest (the run is over, or QUIT TO MAIN MENU);
//  - the run's end: victory / defeat shown everywhere; on the host's game-over RESTART RUN above QUIT TO
//    MAIN MENU (DRTC_TEST_RESTART=1 presses it after 3 s);
//  - SETTINGS / MULTIPLAYER / LANGUAGE tabs over the Options, multiplayer and language pages, and CONTROLS for the
//    controls page's heading.
// Still native: the spectator HUD (it hooks the game's screens' draw functions) and the text size.

const log = require('../log');
const vm = require('../vm');
const win = require('../win32');
const { labelText, label } = require('./i18n');

const f = Math.fround;
const Road = { Unavailable: 0, Driving: 1, Paused: 2 };
const Type = { Activity: 8, ReturnLobby: 29, RoadPause: 30 }; // protocol.js (checked by tests/protocol.test.js)
const Screen = { Driving1: 0x4d1364, Driving2: 0x4d1374, Popup: 0x4d14ec, GameOver: 0x4d13f0, Options: 0x4d14bc, Controls: 0x4d153c,
    Title1: 0x4d147c, Title2: 0x4d145c };
// the tabs: each one's label, its page (the script page's title) and the word that opens it (SETTINGS: the game's Options)
const TABS = [['SETTINGS'], ['MULTIPLAYER', 'MULTIPLAYER SETTINGS', 'dr-multiplayer-settings'], ['LANGUAGE', 'LANGUAGE SETTINGS', 'dr-language-settings']];
const PAUSE_POPUP = 0x4b4420;
const TAB_DEFAULT = 0x479050;

// the host's road state from the game's screens (host_road_state)
function hostRoadState({ inLobby, partyActive, inSharedRun, runEnding, voteShowing, screen, popup, depth, stack }) {
    if (!inLobby || !partyActive || !inSharedRun || runEnding || voteShowing) return Road.Unavailable;
    const driving = s => s === Screen.Driving1 || s === Screen.Driving2;
    if (driving(screen)) return Road.Driving;
    if (screen === Screen.Popup && popup === PAUSE_POPUP && depth > 0 && depth <= 20 && driving(stack[depth - 1])) return Road.Paused;
    return Road.Unavailable;
}

class RunUi {
    constructor(core) {
        this.core = core;
        const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
        this.screen = fn(0x4069e0, 'int', []);
        this.openPopup = fn(0x48ae20, 'void', ['int']);
        this.closePopup = fn(0x4749f0, 'void', []);
        this.tabDefault = fn(TAB_DEFAULT, 'int', ['pointer', 'int']);
        this.width = fn(0x404e00, 'float', []); this.height = fn(0x404e20, 'float', []);
        this.setW = fn(0x41ca70, 'void', ['pointer', 'float']); this.setH = fn(0x41caf0, 'void', ['pointer', 'float']);
        this.addButton = fn(0x41cb70, 'pointer', ['float', 'float', 'int', 'pointer', 'pointer']);
        const k32 = Process.getModuleByName('kernel32.dll');
        const ticks = new NativeFunction(k32.getExportByName('GetTickCount64'), 'uint64', [], 'stdcall');
        this.now = () => ticks().toNumber();
        this.strings = {};
        this.str = label; // (a label in the game's language, kept)
        this.testRestart = !!win.getEnv('DRTC_TEST_RESTART'); this.restartSeen = 0;
        const cb = (name, f2, ret, args, fallback) => new NativeCallback((...a) => {
            try { return f2(...a); } catch (e) { this.fail(name, e); return fallback; }
        }, ret, args, 'mscdecl');
        this.tabEvent = cb('tab', (button, event) => this.onTab(button, event), 'int', ['pointer', 'int'], 0);
        this.callbacks = [
            cb('road_key', () => (this.roadKey() ? 1 : 0), 'int', [], 0),
            cb('receive_road', value => (this.receiveRoad(value) ? 1 : 0), 'int', ['int'], 0),
            cb('receive_return', action => (this.receiveReturn(action) ? 1 : 0), 'int', ['int'], 0),
            cb('receive_activity', activity => (this.receiveActivity(activity) ? 1 : 0), 'int', ['int'], 0),
            cb('frame', () => this.frame(), 'void', [], undefined),
        ];
        core.runClaim(...this.callbacks); // before drt_start
    }

    fail(what, e) {
        if (this.failed) return;
        this.failed = true;
        log.error(`run ui ${what} failed`, e);
    }
    bind() {}
    begin() {}
    tick() {}

    get st() { return this._st || (this._st = this.core.runState()); }
    get refs() { return this._refs || (this._refs = { restart: this.core.restartRunPtr(), dismiss: new NativeFunction(this.core.dismissLocalPanelPtr(), 'void', [], 'mscdecl') }); }
    atTitle() { const s = this.screen(); return s === Screen.Title1 || s === Screen.Title2; }
    flags() {
        const st = this.st, l = this.core.lobby();
        return { inLobby: !l.lobby.equals(0), hosting: l.hosting, partyActive: !!st.partyActive.readU8(), guestOnRoad: !!st.guestOnRoad.readU8(),
            inSharedRun: !!st.inSharedRun.readU8(), runEnding: st.runEnding.readU32() };
    }
    hostRoad() {
        const fl = this.flags(), depth = ptr(0x86db90).readS32();
        return hostRoadState({ ...fl, voteShowing: this.core.voteShowing(), screen: this.screen(), popup: ptr(0x87b164).readS32(),
            depth, stack: depth > 0 && depth <= 20 ? [...Array(depth)].map((_, i) => ptr(0x86db40).add(4 * i).readS32()) : [] });
    }
    setRoadPause(desired) {
        const current = this.hostRoad();
        if (current === Road.Driving && desired === Road.Paused) this.openPopup(PAUSE_POPUP);
        if (current === Road.Paused && desired === Road.Driving) this.closePopup();
    }

    // RoadPause from the host (guest) or a guest's request (host)
    receiveRoad(value) {
        const fl = this.flags();
        if (value > Road.Paused || (fl.hosting && value === Road.Unavailable)) return false;
        if (fl.hosting) this.setRoadPause(value);
        else if (fl.partyActive && fl.guestOnRoad && !fl.runEnding) { this.st.roadState.writeU8(value); log.info(`road (host): ${['unavailable', 'driving', 'paused'][value]}`); }
        return true;
    }
    // Space / Esc, or PAUSE ROAD: pause or drive on (a guest asks the host)
    roadKey() {
        const fl = this.flags();
        const current = fl.hosting ? this.hostRoad() : this.st.roadState.readU8();
        if (current === Road.Unavailable) return false;
        const desired = current === Road.Driving ? Road.Paused : Road.Driving;
        if (fl.hosting) this.setRoadPause(desired);
        else {
            if (!this.atTitle() || !fl.guestOnRoad || fl.runEnding || this.core.voteShowing()) return false;
            this.core.sendHost(Type.RoadPause, [desired]); log.info(`road: asked the host to ${desired === Road.Paused ? 'pause' : 'drive on'}`);
        }
        return true;
    }
    // ReturnLobby from a guest: 1 = the run is over, back to the lobby; 2 = QUIT TO MAIN MENU
    receiveReturn(action) {
        const fl = this.flags();
        if (!fl.hosting || action < 1 || action > 2) return false;
        if (!fl.partyActive) return true; // a second player may click as the party returns
        if (fl.runEnding) this.st.returnRequested.writeU8(1);
        else if (action === 2 && !this.core.voteModal()) this.st.quitRequested.writeU8(1);
        return true;
    }
    // Activity from the host: 0 back to the lobby, 1 town, 2 road, 3 victory, 4 defeat, 5 you were removed
    receiveActivity(activity) {
        const fl = this.flags(), st = this.st;
        if (fl.hosting || activity > 5) return false;
        if (activity === 5) { this.core.leave(); this.core.setStatus('The host removed you from the lobby.'); return true; }
        if (activity === 3 || activity === 4) {
            if (!fl.partyActive || !fl.guestOnRoad) return false;
            this.core.voteClearPrompt(); this.core.missionClearView(); st.runEnding.writeU32(activity);
            return true;
        }
        if (!activity && fl.partyActive) {
            this.core.voteClearPrompt(); this.core.missionReset();
            if (!this.atTitle()) vm.evaluate('quit-to-title');
        }
        this.core.resetRunNavigation();
        st.partyActive.writeU8(activity !== 0 ? 1 : 0); st.guestOnRoad.writeU8(activity === 2 ? 1 : 0); st.townSession.writeU8(activity === 1 ? 1 : 0);
        return true;
    }

    // --- the game's buttons ---
    count() { return ptr(0x6ca2e0).readS32(); }
    btn(i) { return ptr(0x6ca300).add(0x150 * i); }
    labelOf(b) { try { return labelText(b.add(0xc8).readPointer()); } catch (e) { return null; } } // (English in any language)
    findLabel(text) { for (let i = 0; i < this.count(); i++) { const b = this.btn(i); if (this.labelOf(b) === text) return b; } return null; }
    position(b, x, y, w, h) {
        const sw = this.width(), sh = this.height();
        b.add(16).writeFloat(f(sw * x)); b.add(20).writeFloat(f(sh * y));
        this.setW(b, f(sw * w)); this.setH(b, f(sh * h));
    }
    controlFor(handlerOrAction) {
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if (b.add(0xe4).readPointer().equals(handlerOrAction)) return b;
            if (b.add(0xe4).readPointer().equals(ptr(0x47b960)) && b.add(0xe8).readPointer().equals(handlerOrAction)) return b;
        }
        return null;
    }

    // --- SETTINGS / MULTIPLAYER / LANGUAGE tabs (run_ui.h options_tabs, and one more) ---
    onTab(button, event) {
        const result = this.tabDefault(button, event);
        if (event === 3) {
            const i = button.add(4).readS32(), at = this.tabPage();
            if (i === 0 && at > 0) this.refs.dismiss();
            else if (TABS[i] && i !== at && at >= 0 && i > 0) vm.evaluate(TABS[i][2]);
            return 1;
        }
        return result;
    }
    // the tab whose page is open, -1 when none is
    tabPage() {
        if (this.screen() === Screen.Options) return 0;
        const page = this.core.voteSettingsPage();
        return TABS.findIndex(t => t[1] && t[1] === page);
    }
    layoutTabs(title, open) {
        if (this.controlFor(this.tabEvent) || this.count() > 300 - TABS.length) return;
        const heading = this.findLabel(title);
        if (!heading) return;
        const sw = this.width(), sh = this.height();
        const y = f(heading.add(20).readFloat() / sh), h = f(heading.add(36).readFloat() / sh);
        if (y > f(0.18) || h <= 0) return;
        let left = 0;
        // leave the native back arrow and any other controls in the band accessible
        for (let i = 0; i < this.count(); i++) {
            const b = this.btn(i);
            if (b.equals(heading) || b.add(0xbd).readU8() || b.add(0xbe).readU8()) continue;
            if (Math.abs(f(f(b.add(20).readFloat() / sh) - y)) > f(h * f(0.48))) continue;
            const end = f(f(b.add(16).readFloat() + f(b.add(32).readFloat() * f(0.5))) / sw);
            if (end <= f(0.30)) left = Math.max(left, end);
            else return;
        }
        // keep the full-width backdrop; each tab uses the heading's renderer, flags and palette
        heading.add(0xc8).writePointer(this.str(''));
        const edge = i => f(left + f(f(f(1 - left) * i) / TABS.length));
        for (let i = 0; i < TABS.length; i++) {
            const b = this.addButton(0, 0, i, this.str(TABS[i][0]), this.tabEvent);
            b.add(4).writeS32(i); b.add(8).writeS32(heading.add(8).readS32());
            b.add(0x30).writeByteArray(heading.add(0x30).readByteArray(0x40));
            if (i === open)
                for (let c = 0; c < 3; c++) b.add(0x40 + 4 * c).writeFloat(f(b.add(0x40 + 4 * c).readFloat() * f(1.18)));
            const start = edge(i), end = edge(i + 1);
            this.position(b, f(f(start + end) * f(0.5)), y, f(f(end - start) - f(0.003)), h);
        }
        for (let c = 0; c < 3; c++) heading.add(0x40 + 4 * c).writeFloat(f(heading.add(0x40 + 4 * c).readFloat() * f(0.55)));
    }

    // --- every frame (the rest of update_online_ui) ---
    frame() {
        const screen = this.screen(), open = this.tabPage();
        if (open >= 0) this.layoutTabs(TABS[open][1] || TABS[open][0], open);
        else if (screen === Screen.Controls) { const h = this.findLabel('PLAYER 1 INPUT'); if (h) h.add(0xc8).writePointer(this.str('CONTROLS')); }
        const fl = this.flags(), st = this.st;
        if (!fl.inLobby || !fl.partyActive) return;
        if (fl.hosting) {
            const current = this.hostRoad();
            if (current !== st.roadState.readU8()) { st.roadState.writeU8(current); this.core.broadcast(Type.RoadPause, [current]); log.info(`road: ${['unavailable', 'driving', 'paused'][current]}`); }
        }
        if (fl.hosting && fl.inSharedRun && this.screen() === Screen.GameOver) st.runEnding.writeU32(4);
        const ending = st.runEnding.readU32();
        if (ending && !st.shownEnding.readU32()) {
            st.shownEnding.writeU32(ending); log.info(`run ended (${ending === 3 ? 'victory' : 'everyone down'})`);
            if (fl.hosting) {
                this.core.voteCloseHost();
                this.core.missionEnd();
                this.core.broadcast(Type.Activity, [ending & 0xff]);
            }
            if (ending === 3) vm.evaluate('dr-show-victory');
            else if (!fl.hosting) vm.evaluate('dr-show-defeat');
        }
        if (fl.hosting && st.runEnding.readU32() === 4 && this.screen() === Screen.GameOver) {
            // everyone is down: QUIT TO MAIN MENU (the lobby) or RESTART RUN (the same party, a new run)
            let quit = null;
            for (let i = 0; i < this.count(); i++) {
                const b = this.btn(i);
                if (b.add(0xe0).readS32() === Screen.Title1) { b.add(0xc8).writePointer(this.str('QUIT TO MAIN MENU')); quit = b; }
            }
            let restart = this.controlFor(this.refs.restart);
            if (!restart && quit && this.count() < 299) {
                restart = this.addButton(0, 0, 0, this.str('RESTART RUN'), ptr(0x47b960));
                restart.add(0xe8).writePointer(this.refs.restart); restart.add(8).writeS32(128);
            }
            if (restart && quit) {
                const sw = this.width(), sh = this.height();
                const qx = quit.add(16).readFloat(), qy = quit.add(20).readFloat(), qw = quit.add(0x20).readFloat(), qh = quit.add(0x24).readFloat();
                if (sw > 0 && sh > 0 && qw > 0 && qh > 0) this.position(restart, f(qx / sw), f(f(qy - f(qh * f(1.25))) / sh), f(qw / sw), f(qh / sh));
            }
            if (this.testRestart && restart) { // (tests) the host presses RESTART RUN after 3 s
                const now = this.now();
                if (!this.restartSeen) this.restartSeen = now;
                if (now - this.restartSeen > 3000) { this.restartSeen = 0; log.info('test: pressing RESTART RUN'); new NativeFunction(this.refs.restart, 'void', [], 'mscdecl')(); }
            }
        }
        if (fl.hosting && st.returnRequested.readU8()) {
            st.returnRequested.writeU8(0); vm.evaluate('quit-to-title');
        } else if (fl.hosting && st.quitRequested.readU8()) {
            st.quitRequested.writeU8(0);
            if (!this.core.voteModal()) vm.evaluate('mission{ handle-quit }');
        }
    }
}

module.exports = { RunUi, hostRoadState, Road, Type };
