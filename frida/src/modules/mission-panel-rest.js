'use strict';
// The mission panel, step 10b: the rest of src/online/mission_panel.h, added to MissionPanel.
//  - sample / refresh (host): the panel state read from the game (supplies, each deployed player's health,
//    stats, carried items, gear slots, who's near whom, every inventory), revision bumped when an inventory
//    changes, sent to each guest with a view of this location at most every 100 ms;
//  - project / restore (guest): the host's roster written into the guest's own game while its panel is
//    open (the native panel draws it), and the guest's own records put back after;
//  - the panel opening and closing (Esc, the game's focus and pop-ups), the crew pages (CREW n/m >),
//    FOLLOWS Pn for a selected NPC on the host's Status tab, the gear swap buttons, freezing the world while
//    everyone is in the panel, and the host's tab builders scoped to the current crew page.
// The game's hooks stay native functions (the game needs native pointers); they forward here.
// Test: DRT_CHECK_PANEL=1 (host) runs the native sample too each refresh and compares what both read.

const log = require('../log');
const win = require('../win32');

const f = Math.fround;
const CREW = 8, FIRST_MENU_BODY = 599 - CREW + 1, CHARACTER_BYTES = 0x2e0, BODY_BYTES = 0x304;
const STATE_BYTES = 208, INVENTORIES = 12;
const Action = { OpenMenu: 1, CloseMenu: 2, SwapGear: 3 };
const Screen = { Mission: 0x4d1400, Options: 0x4d14bc, Popup: 0x4d14ec };
const Layout = { Status: 0x4b4640, Other1: 0x4b4530, Other2: 0x4b0d10 };
const STOCK_GATE = [0xa1, 0x90, 0xdb, 0x86, 0x00];

module.exports = function addRest(MissionPanel) {
    // (descriptors, not Object.assign: that would run the getters below while copying them)
    Object.defineProperties(MissionPanel.prototype, Object.getOwnPropertyDescriptors({
        claimRest(cb) {
            const fn = (a, ret, args) => new NativeFunction(ptr(a), ret, args, 'mscdecl');
            this.g = {
                screen: fn(0x4069e0, 'int', []), characterRecord: fn(0x428ae0, 'pointer', ['int']), slotCount: fn(0x429b50, 'int', ['pointer']),
                slotWeapon: fn(0x429b80, 'int', ['pointer', 'int']), openPopup: fn(0x48ae20, 'void', ['int']), closePopup: fn(0x4749f0, 'void', []),
                optionsReturn: fn(0x478490, 'void', ['int']), backTo: fn(0x474780, 'void', ['int']), focused: fn(0x4051b0, 'int', []),
                updateWorld: fn(0x457500, 'void', []), rebuildTab: fn(0x478e70, 'void', []), portraitDefault: fn(0x4b1f20, 'int', ['pointer', 'int']),
                buttonDefault: fn(0x47acf0, 'int', ['pointer', 'int']), swap: fn(0x4b0350, 'void', ['pointer', 'pointer']),
                addButton: fn(0x41cb70, 'pointer', ['float', 'float', 'int', 'pointer', 'pointer']),
                width: fn(0x404e00, 'float', []), height: fn(0x404e20, 'float', []),
                setW: fn(0x41ca70, 'void', ['pointer', 'float']), setH: fn(0x41caf0, 'void', ['pointer', 'float']),
            };
            this.saved = { team: null, supplies: null, selection: 0, characters: [], bodies: [] };
            this.sent = [null, new Uint8Array(STATE_BYTES), new Uint8Array(STATE_BYTES), new Uint8Array(STATE_BYTES)];
            this.owners = ['0', '0', '0', '0'];
            this.nextSend = 0;
            this.selectedFollow = 0;
            this.followLabel = Memory.alloc(64);
            this.pageLabel = Memory.alloc(32);
            this.check = !!win.getEnv('DRT_CHECK_PANEL'); this.checked = 0; this.differences = 0;
            // the buttons this module makes or takes over
            this.statusPortrait = cb('status_portrait', (b, e) => this.onStatusPortrait(b, e), 'int', ['pointer', 'int'], 0);
            this.followButton = cb('follow_button', (b, e) => this.onFollowButton(b, e), 'int', ['pointer', 'int'], 0);
            this.crewPageButton = cb('crew_page_button', (b, e) => this.onCrewPage(b, e), 'int', ['pointer', 'int'], 0);
            this.rest = [
                cb('sample', () => this.sample(), 'void', [], undefined),
                cb('refresh', () => this.refresh(), 'void', [], undefined),
                cb('reset', () => this.reset(), 'void', [], undefined),
                cb('project', () => this.projectChecked(), 'void', [], undefined),
                cb('restore', () => this.restore(), 'void', [], undefined),
                cb('native_menu', () => (this.nativeMenu() ? 1 : 0), 'int', [], 0),
                cb('shared', () => (this.shared() ? 1 : 0), 'int', [], 0),
                cb('open_menu', layout => this.openMenu(layout), 'void', ['int'], undefined),
                cb('options_return', original => this.g.optionsReturn(this.isOpened() && !this.hosting() ? this.m.guestState.toInt32() : original), 'void', ['int'], undefined),
                cb('refresh_menu', () => this.refreshMenu(), 'void', [], undefined),
                cb('key', scan => (this.key(scan) ? 1 : 0), 'int', ['int'], 0),
                cb('swap_buttons', (a, b) => this.swapButtons(a, b), 'void', ['pointer', 'pointer'], undefined),
                cb('focus', () => this.focus(), 'int', [], 0),
                cb('popup', layout => this.popup(layout), 'void', ['int'], undefined),
                cb('update_world', () => { if (!this.shared() || !this.freeze()) this.g.updateWorld(); }, 'void', [], undefined),
                cb('host_layout', (tab, original) => this.hostLayout(tab, original), 'void', ['int', 'pointer'], undefined),
            ];
            const table = Memory.alloc(4 * this.rest.length);
            this.rest.forEach((c, i) => table.add(4 * i).writePointer(c));
            this.core.panelClaimMore(table);
        },

        get m() { return this._m || (this._m = this.core.panelMore()); },
        hosting() { return this.core.lobby().hosting; },
        isOpened() { return !!this.p.opened.readU8(); },
        setOpened(v) { this.p.opened.writeU8(v ? 1 : 0); },
        mySeat() { return this.hosting() ? 0 : this.core.localSlot(); },
        survivor(i) { return this.p.survivor.add(4 * i).readPointer(); },
        thing(id) { return ptr(0x9632e0).add(id * BODY_BYTES); },
        projectedCharacter(slot) { return this.g.characterRecord(240 + slot); },
        crewEntry(i) { return this.p.crew.add(this.p.crewBytes * i); },
        shownSlots() { return [0, 1, 2, 3].map(i => this.m.shownSlots.add(4 * i).readS32()); },
        freeze() { const d = this.p.view.add(8).readU8(); return d !== 0 && this.p.view.add(9).readU8() === d; },
        advance() { const r = this.p.view.add(4); let v = (r.readU32() + 1) >>> 0; if (!v) v = 1; r.writeU32(v); },

        // --- the panel state from the game (host) ---
        sample() {
            const p = this.p, v = p.view, m = this.m;
            const inventoryBytes = p.inventoryBytes, current = new Uint8Array(INVENTORIES * inventoryBytes), cur = new DataView(current.buffer);
            v.writeU32(p.epoch.readU32()); v.add(8).writeU8(0);
            v.add(14).writeByteArray(new Uint8Array(4)); v.add(26).writeByteArray(new Uint8Array(24)); v.add(10).writeByteArray(new Uint8Array(4));
            for (let k = 0; k < 7; k++) v.add(50 + 2 * k).writeU16(Math.min(Math.max(ptr(0x9e2260).add(4 * k).readS32(), 0), 65535));
            let deployed = 0;
            const weaponLimit = p.weaponLimit.readS32();
            for (let i = 0; i < 4; i++) {
                const seatId = this.core.seatId(i).toString();
                if (this.owners[i] !== seatId) {
                    v.add(9).writeU8(v.add(9).readU8() & ~(1 << i)); v.add(18 + i).writeU8(0);
                    if (i) this.sent[i] = new Uint8Array(STATE_BYTES);
                    this.owners[i] = seatId;
                }
                const hero = this.survivor(i);
                if (hero.isNull() || seatId === '0' || (i && !this.core.peerReady(i - 1)) || hero.add(2).readU8() !== 1 ||
                    hero.add(0x148).readS32() !== m.character.add(4 * i).readS32()) continue;
                const c = this.characterOf(hero);
                const health = c.isNull() ? 0 : Math.min(Math.max(c.add(0x140).readS32(), 0), 255);
                v.add(22 + i).writeU8(health);
                if (!health) continue;
                for (let k = 0; k < 13; k++) v.add(156 + 13 * i + k).writeS8(Math.min(Math.max(c.add(457 + k).readS8(), -32), 63));
                for (let k = 0; k < 8; k++) v.add(64 + 16 * i + 2 * k).writeU16(Math.min(Math.max(c.add(0x288 + 4 * k).readS32(), 0), 65535));
                let bound = 0;
                deployed |= 1 << i;
                const at = i * inventoryBytes;
                cur.setInt32(at, m.character.add(4 * i).readS32(), true);
                const slots = Math.min(Math.max(this.g.slotCount(c), 0), 3);
                current[at + 4] = slots; v.add(14 + i).writeU8(slots);
                for (let s = 0; s < slots; s++) {
                    current.set(new Uint8Array(c.add(0x2b0 + 12 * s).readByteArray(12)), at + 5 + 12 * s);
                    v.add(128 + 6 * i + 2 * s).writeU16(Math.min(Math.max(c.add(688 + 12 * s).readS32(), 0), 999));
                    if (c.add(696 + 12 * s).readS32()) bound |= 1 << s;
                    const id = this.g.slotWeapon(c, s);
                    if (id >= 0 && id < weaponLimit && id <= 1025) v.add(26 + 6 * i + 2 * s).writeU16(id);
                }
                v.add(152 + i).writeU8(bound);
            }
            v.add(8).writeU8(deployed);
            for (let i = 0; i < 8; i++) {
                const id = p.roadTeam.add(4 * i).readS32();
                if (!this.core.fieldNpc(id) || this.core.crewBody(id).isNull()) continue;
                const c = this.g.characterRecord(id), at = (4 + i) * inventoryBytes;
                cur.setInt32(at, id, true);
                const slots = Math.min(Math.max(this.g.slotCount(c), 0), 3);
                current[at + 4] = slots;
                if (slots) current.set(new Uint8Array(c.add(0x2b0).readByteArray(12 * slots)), at + 5);
            }
            let opened = v.add(9).readU8() & deployed;
            if (!deployed) opened = 0;
            v.add(9).writeU8(opened);
            for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++)
                if ((deployed & (1 << i)) && (deployed & (1 << j)) && this.closeEnough(i, j)) {
                    v.add(10 + i).writeU8(v.add(10 + i).readU8() | (1 << j)); v.add(10 + j).writeU8(v.add(10 + j).readU8() | (1 << i));
                }
            const previous = new Uint8Array(p.previous.readByteArray(INVENTORIES * inventoryBytes));
            if (!v.add(4).readU32() || current.some((x, i) => x !== previous[i])) { p.previous.writeByteArray(current); this.advance(); }
        },
        characterOf(hero) { return this.characterOfFn ? this.characterOfFn(hero) : (this.characterOfFn = new NativeFunction(ptr(0x45c500), 'pointer', ['pointer'], 'mscdecl'))(hero); },
        closeEnough(a, b) {
            const x = this.survivor(a), y = this.survivor(b);
            if (x.isNull() || y.isNull() || x.add(4).readU8() !== y.add(4).readU8()) return false;
            const dx = f(x.add(0x2c).readFloat() - y.add(0x2c).readFloat()), dy = f(x.add(0x30).readFloat() - y.add(0x30).readFloat());
            return f(f(dx * dx) + f(dy * dy)) <= 32 * 32;
        },

        // every frame on the host in a location: sample, the crew, and each guest's copy (100 ms apart)
        refresh() {
            if (this.check) this.checkSample(); else this.sample();
            this.core.publishCrew();
            const now = this.now();
            if (now < this.nextSend) return;
            this.nextSend = now + 100;
            const view = new Uint8Array(this.p.view.readByteArray(STATE_BYTES)), epoch = this.p.epoch.readU32();
            for (let i = 1; i < 4; i++) {
                if (!this.core.peerConnected(i - 1) || !this.core.peerHasView(i - 1) || this.core.peerMissionEpoch(i - 1) !== epoch) { this.sent[i] = new Uint8Array(STATE_BYTES); continue; }
                if (view.some((x, k) => x !== this.sent[i][k]) && this.core.sendPeer(i - 1, 19, view)) this.sent[i] = view.slice();
            }
        },
        // DRT_CHECK_PANEL: the native sample and this one from the same state; compare the state and inventories
        checkSample() {
            const p = this.p, before = { view: p.view.readByteArray(STATE_BYTES), previous: p.previous.readByteArray(INVENTORIES * p.inventoryBytes) };
            this.core.panelSampleNative();
            const native = { view: new Uint8Array(p.view.readByteArray(STATE_BYTES)), previous: new Uint8Array(p.previous.readByteArray(INVENTORIES * p.inventoryBytes)) };
            p.view.writeByteArray(before.view); p.previous.writeByteArray(before.previous);
            this.sample();
            const js = { view: new Uint8Array(p.view.readByteArray(STATE_BYTES)), previous: new Uint8Array(p.previous.readByteArray(INVENTORIES * p.inventoryBytes)) };
            this.checked++;
            const diff = [];
            native.view.forEach((x, i) => { if (x !== js.view[i]) diff.push(`state byte ${i}: js ${js.view[i]} native ${x}`); });
            native.previous.forEach((x, i) => { if (x !== js.previous[i]) diff.push(`inventory byte ${i}: js ${js.previous[i]} native ${x}`); });
            if (diff.length && ++this.differences <= 5) log.warn(`panel check ${this.checked}: ${diff.slice(0, 6).join('; ')}`);
            if (this.checked % 600 === 0) log.info(`panel check: ${this.checked} samples compared, ${this.differences} with differences`);
        },

        reset() {
            this.restore();
            this.setOpened(false); this.nextSend = 0;
            this.p.view.writeByteArray(new Uint8Array(STATE_BYTES));
            this.sent = [null, new Uint8Array(STATE_BYTES), new Uint8Array(STATE_BYTES), new Uint8Array(STATE_BYTES)];
            this.p.previous.writeByteArray(new Uint8Array(INVENTORIES * this.p.inventoryBytes));
            this.owners = ['0', '0', '0', '0'];
        },

        // --- the guest's projection of the host's roster ---
        project() {
            if (this.hosting()) return;
            const p = this.p, s = this.saved, initialize = !p.projected.readU8();
            if (initialize) {
                s.team = ptr(0x9e2250).readByteArray(16); s.supplies = ptr(0x9e2260).readByteArray(28); s.selection = ptr(0xa10334).readS32();
                for (let i = 0; i < CREW; i++) { s.characters[i] = this.projectedCharacter(i).readByteArray(CHARACTER_BYTES); s.bodies[i] = this.thing(FIRST_MENU_BODY + i).readByteArray(BODY_BYTES); }
                p.projected.writeU8(1);
            }
            for (let k = 0; k < 7; k++) ptr(0x9e2260).add(4 * k).writeS32(p.view.add(50 + 2 * k).readU16());
            const shown = this.shownSlots();
            for (let i = 0; i < 4; i++) ptr(0x9e2250).add(4 * i).writeS32(shown[i] >= 0 ? 240 + shown[i] : 0);
            const statsAt = this.core.crewStatsOffset();
            const mySeat = this.core.localSlot();
            for (let i = 0; i < CREW; i++) {
                const e = this.crewEntry(i);
                if (!e.add(7).readU8()) continue;
                const c = this.projectedCharacter(i);
                c.writeByteArray(new Uint8Array(CHARACTER_BYTES));
                this.core.applyCrewLook(c, i);
                const pet = e.add(8).readU8();
                if (pet) { c.add(0x96).writeU16(pet); c.add(0xbc).writeU16(e.add(9).readU8()); }
                const body = this.thing(FIRST_MENU_BODY + i);
                body.writeByteArray(new Uint8Array(BODY_BYTES)); body.writeU16(FIRST_MENU_BODY + i); body.add(2).writeU8(1);
                body.add(0x148).writeS32(240 + i); c.add(4).writeU16(FIRST_MENU_BODY + i);
                c.add(15).writeU8(2); c.add(16).writeU8(1); c.add(684).writeU8(e.add(11).readU8()); c.add(320).writeS32(e.add(10).readU8());
                if (initialize && e.add(6).readU8() === mySeat + 1) ptr(0xa10334).writeS32(240 + i);
                c.add(457).writeByteArray(e.add(statsAt).readByteArray(13));
                const weapons = statsAt + 13, stacks = weapons + 6, carried = stacks + 6;
                for (let k = 0; k < 8; k++) c.add(0x288 + 4 * k).writeS32(e.add(carried + 2 * k).readU16());
                const bound = e.add(12).readU8();
                for (let k = 0; k < 3; k++) {
                    c.add(692 + 12 * k).writeS32(e.add(weapons + 2 * k).readU16()); c.add(688 + 12 * k).writeS32(e.add(stacks + 2 * k).readU16());
                    c.add(696 + 12 * k).writeS32((bound >> k) & 1);
                }
            }
        },
        // DRT_CHECK_PANEL on a guest: the native projection and this one from the same memory; compare it all
        projectionMemory() {
            const parts = [ptr(0x9e2250).readByteArray(16), ptr(0x9e2260).readByteArray(28), ptr(0xa10334).readByteArray(4), this.p.projected.readByteArray(1)];
            for (let i = 0; i < CREW; i++) { parts.push(this.projectedCharacter(i).readByteArray(CHARACTER_BYTES)); parts.push(this.thing(FIRST_MENU_BODY + i).readByteArray(BODY_BYTES)); }
            return parts.map(b => new Uint8Array(b));
        },
        writeProjectionMemory(parts) {
            ptr(0x9e2250).writeByteArray(parts[0]); ptr(0x9e2260).writeByteArray(parts[1]); ptr(0xa10334).writeByteArray(parts[2]); this.p.projected.writeByteArray(parts[3]);
            for (let i = 0; i < CREW; i++) { this.projectedCharacter(i).writeByteArray(parts[4 + 2 * i]); this.thing(FIRST_MENU_BODY + i).writeByteArray(parts[5 + 2 * i]); }
        },
        checkProject() {
            const before = this.projectionMemory();
            this.core.panelProjectNative();
            const native = this.projectionMemory();
            this.writeProjectionMemory(before);
            this.project();
            const js = this.projectionMemory();
            const names = ['team', 'supplies', 'selection', 'projected'];
            const diff = [];
            native.forEach((part, k) => part.forEach((x, i) => { if (x !== js[k][i] && diff.length < 6) diff.push(`${k < 4 ? names[k] : (k % 2 === 0 ? 'character ' : 'body ') + Math.floor((k - 4) / 2)} byte ${i}: js ${js[k][i]} native ${x}`); }));
            this.projectionChecks = (this.projectionChecks || 0) + 1;
            if (diff.length) log.warn(`projection check ${this.projectionChecks}: ${diff.join('; ')}`);
            else if (this.projectionChecks <= 3 || this.projectionChecks % 100 === 0) log.info(`projection check ${this.projectionChecks}: identical`);
        },
        projectChecked() { if (this.check) this.checkProject(); else this.project(); },
        restore() {
            const p = this.p, s = this.saved;
            if (!p.projected.readU8()) return;
            ptr(0x9e2250).writeByteArray(s.team); ptr(0x9e2260).writeByteArray(s.supplies); ptr(0xa10334).writeS32(s.selection);
            for (let i = 0; i < CREW; i++) { this.projectedCharacter(i).writeByteArray(s.characters[i]); this.thing(FIRST_MENU_BODY + i).writeByteArray(s.bodies[i]); }
            p.projected.writeU8(0);
        },

        // --- opening and closing ---
        baseScreen() { return this.hosting() ? Screen.Mission : this.m.guestState.toInt32(); },
        nativeMenu() {
            if (!this.isOpened()) return false;
            const current = this.g.screen();
            if (current === Screen.Options) return true; // the native mission options return through options_return
            const base = this.baseScreen();
            if (current === base) return false;
            const depth = ptr(0x86db90).readS32();
            for (let i = 0; i < depth && i < 20; i++) { const s = ptr(0x86db40).add(4 * i).readS32(); if (s === base || s === Screen.Options) return true; }
            return false;
        },
        shared() {
            const run = this.core.runState();
            return !!this.m.installed.readU8() && !this.core.lobby().lobby.equals(0) && !!run.partyActive.readU8() && this.p.view.add(8).readU8() !== 0 &&
                (this.core.peerConnected(0) || this.core.peerConnected(1) || this.core.peerConnected(2));
        },
        openMenu(layout) {
            const seat = this.mySeat();
            if (this.isOpened() || seat < 0 || !(this.p.view.add(8).readU8() & (1 << seat))) return;
            this.setOpened(true); this.p.page.writeS32(0); this.m.lastTab.writeS32(-1);
            this.pageLayoutInto(0, this.m.shownSlots); this.projectChecked(); this.command(Action.OpenMenu);
            this.g.openPopup(layout);
        },
        key(scan) {
            if (scan !== 41 || !this.shared() || this.core.voteShowing()) return false;
            const base = this.baseScreen();
            if (this.g.screen() === base) { this.openMenu(Layout.Status); return true; }
            if (this.isOpened() && this.g.screen() === Screen.Options) {
                const back = ptr(0x86daec).readPointer(), first = ptr(0x6ca300), end = first.add(0x150 * ptr(0x6ca2e0).readS32());
                if (!back.isNull() && back.compare(first) >= 0 && back.compare(end) < 0 && back.add(0xe0).readS32() === base) {
                    this.g.backTo(base); this.refreshMenu(); return true;
                }
            }
            if (this.isOpened() && this.g.screen() === Screen.Popup) { this.g.closePopup(); this.refreshMenu(); return true; }
            return false;
        },
        focus() {
            const focused = this.g.focused();
            if (this.shared() && !focused) { if (!this.isOpened()) this.openMenu(Layout.Status); return 1; }
            return focused;
        },
        popup(layout) {
            if (this.shared()) { if (!this.m.background.readU8()) this.openMenu(layout); return; }
            this.g.openPopup(layout);
        },

        // --- the gear swap buttons: a swap between the player and someone else is a command ---
        buttonSeat(button) {
            const c = button.add(0x110).readPointer(), hosting = this.hosting();
            for (let i = 0; i < CREW; i++) {
                const e = this.crewEntry(i);
                if (!e.add(7).readU8()) continue;
                const member = hosting ? this.g.characterRecord(e.add(5).readU8()) : this.projectedCharacter(i);
                if (c.equals(member)) { const owner = e.add(6).readU8(); return owner ? owner - 1 : 4 + i; }
            }
            return -1;
        },
        swapButtons(first, second) {
            if (!this.shared()) { this.g.swap(first, second); return; }
            if (!this.isOpened()) return;
            let a = first, b = second, src = this.buttonSeat(a), dst = this.buttonSeat(b);
            const me = this.mySeat();
            if (dst === me && src !== dst) { [a, b] = [b, a]; [src, dst] = [dst, src]; }
            if (src === me && dst >= 0) {
                const from = a.add(4).readS32(), to = b.add(4).readS32();
                if (from >= 0 && from < 3 && to >= 0 && to < 3) this.command(Action.SwapGear, dst, from, to);
            }
        },

        // --- the host's tab builders, scoped to the crew page ---
        hostLayout(tab, original) {
            const build = new NativeFunction(original, 'void', [], 'mscdecl');
            if (!this.hosting() || !this.isOpened() || ptr(0x87b164).readS32() !== Layout.Status) { build(); return; }
            const slots = Memory.alloc(16); this.pageLayoutInto(tab, slots);
            const team = ptr(0x9e2250), original4 = team.readByteArray(16);
            for (let i = 0; i < 4; i++) { const s = slots.add(4 * i).readS32(); team.add(4 * i).writeS32(s < 0 ? 0 : this.crewEntry(s).add(5).readU8()); }
            build();
            team.writeByteArray(original4);
        },

        // --- buttons ---
        count() { return ptr(0x6ca2e0).readS32(); },
        btn(i) { return ptr(0x6ca300).add(0x150 * i); },
        controlFor(handler) { for (let i = 0; i < this.count(); i++) { const b = this.btn(i); if (b.add(0xe4).readPointer().equals(handler)) return b; } return null; },
        position(b, x, y, w, h) {
            const sw = this.g.width(), sh = this.g.height();
            b.add(16).writeFloat(f(sw * x)); b.add(20).writeFloat(f(sh * y)); this.g.setW(b, f(sw * w)); this.g.setH(b, f(sh * h));
        },
        statusOpen() {
            return this.isOpened() && this.hosting() && this.shared() && this.g.screen() === Screen.Popup && ptr(0x87b164).readS32() === Layout.Status && ptr(0x86d9f4).readS32() === 1;
        },
        onStatusPortrait(button, event) {
            const id = button.add(4).readS32();
            if (event === 3 && this.statusOpen()) this.selectedFollow = id;
            return this.g.portraitDefault(button, event);
        },
        selectedFollower() {
            const id = this.selectedFollow;
            if (!this.statusOpen() || !id || id !== ptr(0xa10334).readS32() || !this.core.fieldNpc(id)) return 0;
            for (const slot of this.shownSlots()) if (slot >= 0 && this.crewEntry(slot).add(5).readU8() === id) return id;
            return 0;
        },
        onFollowButton(button, event) {
            if (event !== 3) return this.g.buttonDefault(button, event);
            const id = this.selectedFollower();
            if (!id || id !== button.add(4).readS32()) return 0;
            const current = this.core.followSeat(id);
            if (current < 0) return 0;
            for (let step = 1; step <= 4; step++) {
                const next = (current + step) % 4;
                if (this.core.seatId(next).equals(0) || this.survivor(next).isNull() || (next && !this.core.peerReady(next - 1))) continue;
                this.m.followPlayer.add(8 * id).writeU64(this.core.seatId(next)); break;
            }
            return 1;
        },
        followerControls() {
            if (!this.statusOpen()) { this.selectedFollow = 0; return; }
            for (let i = 0; i < this.count(); i++) { const b = this.btn(i); if (b.add(0xe4).readPointer().equals(ptr(0x4b1f20))) b.add(0xe4).writePointer(this.statusPortrait); }
            const id = this.selectedFollower(), seat = id ? this.core.followSeat(id) : -1;
            let b = this.controlFor(this.followButton);
            if (seat < 0) {
                if (b) { b.add(0xbd).writeU8(1); b.add(0xbe).writeU8(1); b.add(4).writeS32(0); b.add(24).writeFloat(f(-4 * this.g.width())); }
                return;
            }
            const raw = this.core.playerName(seat).readCString() || '';
            let name = ''; for (const ch of raw.slice(0, 19)) { const c = ch.charCodeAt(0); name += (c >= 32 && c <= 126 && ch !== '"' && ch !== '\\' && ch !== '$') ? ch : '?'; }
            this.followLabel.writeAnsiString(`FOLLOWS P${seat + 1}: ${name.slice(0, 16)}`);
            if (!b && this.count() < 299) b = this.g.addButton(0, 0, id, this.followLabel, this.followButton);
            if (b) { b.add(4).writeS32(id); b.add(0xbd).writeU8(0); b.add(0xbe).writeU8(0); this.position(b, f(0.26), f(0.77), f(0.44), f(0.078)); }
        },
        rebuildTab(tab) {
            this.pageLayoutInto(tab, this.m.shownSlots); this.m.lastTab.writeS32(tab);
            const shown = this.shownSlots();
            for (let i = 0; i < 4; i++) this.m.shownIds.add(4 * i).writeS32(shown[i] < 0 ? 0 : this.crewEntry(shown[i]).add(5).readU8());
            if (this.hosting()) this.core.wrapHostLayouts(); else this.projectChecked();
            this.g.rebuildTab();
        },
        onCrewPage(button, event) {
            if (event !== 3) return this.g.buttonDefault(button, event);
            const pageCount = this.p.pageCount.readS32();
            if (this.isOpened() && this.g.screen() === Screen.Popup && pageCount > 1) {
                this.selectedFollow = 0; this.p.page.writeS32((this.p.page.readS32() + 1) % pageCount); this.rebuildTab(ptr(0x86d9f4).readS32());
            }
            return 1;
        },
        rosterControls() {
            if (!this.isOpened() || this.g.screen() !== Screen.Popup || ptr(0x87b164).readS32() !== Layout.Status) return;
            if (this.hosting()) this.core.wrapHostLayouts();
            const tab = ptr(0x86d9f4).readS32(), slotsMem = Memory.alloc(16);
            this.pageLayoutInto(tab, slotsMem);
            const slots = [0, 1, 2, 3].map(i => slotsMem.add(4 * i).readS32()), shown = this.shownSlots();
            let changed = this.m.lastTab.readS32() !== tab || slots.some((s, i) => s !== shown[i]);
            for (let i = 0; i < 4; i++) if (this.m.shownIds.add(4 * i).readS32() !== (slots[i] < 0 ? 0 : this.crewEntry(slots[i]).add(5).readU8())) changed = true;
            if (changed) this.rebuildTab(tab);
            else if (this.p.projected.readU8() && this.m.crewDirty.readU8()) this.projectChecked();
            this.m.crewDirty.writeU8(0);
            let b = this.controlFor(this.crewPageButton);
            const pageCount = this.p.pageCount.readS32();
            if (pageCount <= 1) { if (b) { b.add(0xbd).writeU8(1); b.add(0xbe).writeU8(1); } return; }
            this.pageLabel.writeAnsiString(`CREW ${this.p.page.readS32() + 1}/${pageCount} >`);
            if (!b && this.count() < 299) b = this.g.addButton(0, 0, 0, this.pageLabel, this.crewPageButton);
            if (b) { b.add(0xbd).writeU8(0); b.add(0xbe).writeU8(0); this.position(b, f(0.78), f(0.77), f(0.30), f(0.078)); }
        },
        refreshMenu() {
            const current = this.g.screen();
            if (this.isOpened() && !this.hosting() && current === Screen.Popup && ptr(0x87b164).readS32() === Layout.Status) {
                // the shared runtime allows the native Gear layout only above a native mission: a guest uses it
                // with its projected records
                const stockGear = ptr(0x4b4680).readU32();
                for (let i = 0; i < Math.min(4, ptr(0x86d9f8).readS32()); i++) {
                    const entry = ptr(0x86d920).add(0x30 * i), fnAt = entry.readU32();
                    if (fnAt === stockGear && entry.add(4).readCString() === 'Gear' &&
                        (fnAt === 0x4b0d00 || Array.from(new Uint8Array(ptr(fnAt).readByteArray(5))).every((x, k) => x === STOCK_GATE[k]))) entry.writeU32(0x4b0310);
                }
            }
            this.rosterControls(); this.followerControls();
            if (this.isOpened() && !this.nativeMenu()) { this.setOpened(false); this.restore(); this.command(Action.CloseMenu); }
            else if (!this.isOpened() && this.shared() && current === Screen.Popup) {
                const layout = ptr(0x87b164).readS32();
                if (layout === Layout.Status || layout === Layout.Other1 || layout === Layout.Other2) { this.setOpened(true); this.command(Action.OpenMenu); }
            }
        },
    }));
};
