# Where we left off

**2026-12-11: the language changes at once (owner's request, as dr2c-mod-loader's); not run yet.** `i18n.js`: the
translated scripts and their words go in in any language, `use()` swaps the text, `relabel()` redoes the buttons on
screen. What a script made as it loaded (game mode, perk and place names) keeps its language until the next VM rebuild (a
run's start) and a status line until the next one. To look at: going both ways on the LANGUAGE page, the title after it.

**2026-12-11: BACK in the title's CUSTOM CHARACTERS goes to the title; not run yet.** The button (.drmod) opened the
game's "- SELECT -" page under the character maker; `title-layout.js` now opens the maker itself. The maker's BACK
(0x42b360) also posts MAIN_EVENT_DO_SELECT (START GAME's event: "- SELECT -", or the tutorial while it isn't done):
replaced, it posts it only when the screen it goes back to isn't the title. The characters are saved elsewhere (0x42ca40).

**2026-12-11: the title screen, the settings, the lobby and cheat pages and the lobby messages in Chinese; not run yet.**
Their text is in `i18n/en.strings.json` and `zh.strings.json` (837 entries each); how it gets there: "Translation" in
`docs/js-host.md`. `npm run dev` runs `build:i18n` now: forgotten, the game kept the old text (only UNLOCKS in Chinese on
the title). To look at: the alternate title menu's buttons (START GAME, OPTIONS,
EXIT: .drmod sets them, `title-layout.js` translates them every frame), long Chinese labels.

**2026-12-11: a LANGUAGE tab right of MULTIPLAYER in the settings (owner's request, after dr2c-mod-loader's page); not run
yet.** `party.df`'s `dr-language-settings` (party action 98, labels 10 and 11), `i18n.js` (`available`, `chooseLanguage`),
`run-ui.js` (`TABS`: three equal tabs). To look at: the
tabs' widths, going between MULTIPLAYER and LANGUAGE, Chinese names drawn in English. party.df changed: new fingerprint.

**2026-12-11: fixed, not run yet: no MULTIPLAYER tab on the settings page in Chinese.** The tabs go over the heading
found by its text, `SETTINGS`, which is translated by then. Such lookups now use `labelText` (`i18n.js`): the tabs, the
input page's heading, the title's UNLOCKS, Fast Text, and a guest's BACK on the locked pages (it was greyed out).
The tab's own label is in `i18n/*.strings.json` (run `npm run build:i18n` again for it).

**2026-12-11: the Chinese text is in Git (owner's request): `i18n/zh.json` (dr2c-mod-loader's,
unchanged), `en.strings.json` and `zh.strings.json` (its lang.json, split by language).**
`npm run build:i18n` uses them by default (no `--zh`, `--strings`). English is the default: prepare.js puts `[Display]`,
`Language=en` in the Profile's online-ui.ini unless it has a Language. Not run yet.

**2026-12-11: no PowerShell launcher (owner's idea: GameCache's SDL2.dll is frida-gadget-sdl's, the Frida Gadget with
SDL2 in it, so prog.exe runs main.js by itself).** Removed: every `.ps1` and `.cmd` in `Online Mod`. New: `Online Mod/prepare.js`
(makes GameCache, in Node), `src/standalone.js` (saves, fingerprint, app id, at process start), a wait at prog.exe's
entry point until the script is in (`gate()` in prepare.js). See "Build and run" in `docs/js-host.md`, also for what
went with the launcher (Steam Cloud, the Steam check, the smoke / title tests). Everyone's fingerprint changes: all
players need this version; the protocol is the same. The Gadget is in Git now (owner's request): SDL2.dll (Frida
17.15.0 Gadget + SDL 2.32.8, sha256 c6e92cb1...), SDL2_mixer.dll 2.8.2 (64d33b4d...), SDL2.config, their licences, in
`Online Mod/overlay`; so no `--gadget` option (run.js, pack.py). Not tested since that move.
Tested (scratch copies): GameCache as the old scripts made it, 748 files, only prog.exe (the wait) and the receipt
differ; prog.exe started directly 5 times: the saves in Profile each time, nothing in %APPDATA%; without main.js it
ends by itself after 32 s; `npm test`. The two-copy bench started both copies with the Gadget, but Steam wasn't
running then, so the lobby and the join are NOT tested; nor are real Steam, `npm run dev`'s injected start with the Gadget
also in place, `--vanilla`, a main mod install, packaging.

**2026-12-09: no dr_rare_unlocks.dll, always (owner: the feature pack's features off, the DLL and the
logic that turns it on removed, no switch to bring it back).** Removed: `overlay/r5-bridge.dll` (and its
manifest and `.gitignore` lines), the DLL's entry in `overlay/stock-runtime.json`, the r28-r39 fullscreen
feature marker in `Sync Online.ps1`, `tests/two_copies.ps1 -Features`. A main mod install's own DLL is left
out of GameCache too. `no-dll.js` (step 46) does its part; Start Game.ps1 is the only loader of the
Gadget. The overlay's hashes changed, so an old GameCache is rebuilt on the next start. Tested (scratch
bench, fake Steam, the Gadget host, two copies; first with the interim `-NoFeatureDll` switch, then the
final scripts): no DLL in GameCache and none put back on the next start, both copies log
"no dr_rare_unlocks.dll: its part runs in JS" at each boot, the lobby, the join, the run started, the guest
draws the host's world over several maps, no errors. Not tested: the run's end; a main mod (r5) install as
the source. Note: the committed overlay-manifest.json has stale hashes for script-edits.json and party.df
(from before this change; utils/run.js and utils/pack.py rewrite them).
  Owner then: the title changed with no DLL (the stock title, news panel). Measured on a scratch copy with
  HEAD's mod (the DLL, no feature files), at dr_rare_init's return: the DLL writes the flags 0x40000001
  (main-menu's bit, and 0x40000000), every dr-feature-* switch stays 0, and the struct's tables are .drmod's
  fixed ones (originals 0xab0ad0, dispatch 0xab04a0, 0xab0b80, 0xab0b90, flags 0xa60080, cell 0xab0a80;
  [0xab0b80] = the DLL's +0x118f0). Fixed: no-dll.js writes 0x40000001 (0 if the handlers can't go in) and
  main-menu.js's `withoutDll()` puts its slot 13 / 14 / 35 / 36 handlers in .drmod's dispatch table (checked:
  the slots hold the originals). With no DLL [0xab0b80] is 0xab0b70 (.drmod's own). Bench (two copies, no
  DLL): the alternate title on both (the lobby row, the scene, the menu list), the run started, the guest
  draws the host's world, no errors; `node tests/main-menu.test.js` 50 checks. Not compared: the title
  scene's details against the DLL's +0x118f0 (its scene, vehicles and colours vary by run anyway).

**2026-12-08: the translation (i18n), ported from dr2c-mod-loader; protocol 23** (https://github.com/sevenshape/dr2c-mod-loader
at e476cad: build-df.js, its i18n words, its lang.json hooks on the Windows path). Owner's choices: the
translation stays out of the repo (made locally, `npm run build:i18n -- --zh ... --strings ...`); scripts
first, then the game's own strings; a setting (`Language=zh` under `[Display]` in `online-ui.ini`), English
by default; perk / trait names stay English (no `--lang` identity). `utils/build-i18n.js`: the same output as
the mod loader's tool on the same scripts (323 files, 10100 zh entries; only cyoa.df differs, by intent: its
`choice-card` names a card's word from the English via `i18n.source`), plus `manifest.json` (source hashes)
and `zh.strings.json`. `src/modules/i18n.js`: the redirect of `file_data_path` / `file_open_data_read` to
`Online Mod\i18n\deathforth` for scripts whose GameCache copy matches the manifest; the words at each
`forth_init`; the lang.json hooks at this exe's addresses (the mod loader's symbols +0x240 at >= 0x474840,
+0x40 from 0x472BB0), each checked by its first bytes. `vote-flow.js`: an event's text and choices go to the
guests as whole UTF-8 characters (the colour codes still dropped), the guest keeps them as bytes: before,
a Chinese host's events reached guests as punctuation and blank buttons (a validation change: protocol 23). `party-words.js`: the PICK A
GAME MODE page's mode names keep their UTF-8 (before, translated names came out empty: no mode choices,
only OK). Test switch `DRTC_TEST_LANGUAGE`. `tests/i18n.test.js` (41 checks).
Tested (scratch bench, fake Steam): one copy in Chinese: CYOA pages with colours and names, the quit dialog,
206 scripts redirected, the words at the first boot and the run's rebuild; English default unchanged. Two
copies in Chinese: weapon names, the stats, the death screen (你已经死了), ~0.5-1.2 ms a frame, 60 FPS.
Chinese host + English guest: the guest shows the host's Chinese event (after the vote-flow fix), no errors.
Gaps: the feature pack's title menu (its labels rewritten each frame), this mod's own labels (RESTART RUN,
SPECTATING...), the mod loader's own Chinese additions (`nothing`, `NONE`, `LOOT in the car`: honoured if a
strings file has them), 1321 of 10100 script blocks untranslated (feature-pack / online text), the event
buttons on the guest not seen in a screenshot (tested in Node), no Chinese text input; a Gadget that loads
late shows an English title until the first run.

**2026-12-08: UTF-8 text on screen, ported from dr2c-mod-loader** (https://github.com/sevenshape/dr2c-mod-loader
at e476cad, its Windows path; the UTF-8 code came in its 7833407). `src/modules/unicode-text.js` (CModule):
the font (`Online Mod/overlay/unicode-font.png`, Fusion Pixel Font by TakWolf, SIL OFL 1.1, in the overlay
manifest) in atlas 15; the string drawing borrows unused single-byte glyphs for the multi-byte characters;
`text_w`, the scaled width and `wrap_text_ex` count characters by their advance. Changed from the mod loader:
advance 5 for characters below U+1100 and halfwidth katakana (8 spaced Latin and Cyrillic out), a count
cut inside a character draws up to it (the labels showed stray bytes as junk glyphs), the slot-36 label cut
in `main-menu.js` measures characters (`utf8.js`: font.ready / advance / charAt), so labels are cut and
scroll between characters. Not ported: the mod loader's mobile paths, its translation (`.df` i18n) build.
Names: `lobby-frame.js` (cards) and `vm.js` (StringSlot) pass UTF-8, cut at a character boundary, control
and private-use characters as `?` (`src/utf8.js`, `tests/utf8.test.js`). `utils/run.js` copies the new
`Online Mod` files Git doesn't ignore too. Test switch `DRTC_TEST_PERSONAS` (Steam names shown as others).
Tested (one copy, `-NoHost`, scratch bench, no Steam client): the font loads after the main atlas upload;
a cyoa page in Chinese / Japanese / Cyrillic / Ölçü / emoji draws, wraps between characters and centres;
ASCII drawing unchanged; lobby cards with long names (temporary, in a scratch build) cut whole characters
and the hovered one scrolls; ~0.15-0.7 ms a frame. Not tested: `DRTC_TEST_PERSONAS` in a two-copy lobby
(the fake Steam needs the Steam client running), the main-menu A/B on non-ASCII labels (differs from the
DLL, which counts bytes; with the DLL's own slot 36 labels are cut early, no junk).

**2026-12-08: the repo's layout follows dr2c-mod-loader (owner's choice, fully).** `frida/src/index.js` ->
`index.js`, the rest of `frida/src/` -> `src/`, `frida/tools/spawn.py` -> `utils/spawn.py`, `tools/package.py`
-> `utils/pack.py`, `frida/README.md` -> `docs/js-host.md`; `package.json` at the root with npm scripts (build,
test, dev, bench, build:package), jsconfig / tsconfig (`@types/frida-gum`), cliff.toml, CHANGELOG.md. The
build is frida-compile now (`npm run build` -> `dist/main.js`; frida-tools 14.10.2 / Frida 17.11.0, pinned in
CI as in dr2c-mod-loader), bundle.js gone: the version comes from `require('./package.json')` in index.js.
That bundle is Frida's package format: it can't run as a dr2c-mod-loader nested mod any more (the loader
`new Function`s a mod's index.js; checked: a syntax error), owner's choice. `npm test` runs every test (CI
too). Older entries below name the old paths.
Tested: 10 test files pass; bench (two copies, the pack's exe, cheats + rare-rewards, a run started) with the
dev runner and with the Gadget (17.15.0, `drt-online.js` = `dist/main.js`): join, the run, the guest draws
the host's world, no errors. `npm run bench` can't pass arguments with spaces (`-HostEval`): npm / cmd
escape them (`eval 0^ saveslot^!^ ...`); call `tests\two_copies.ps1 -Frida .` directly for those. In
PowerShell use `npm.cmd` (npm.ps1 drops the `--`).

**2026-12-06: the new repo (death-road-together-js): the JS version, the C++ down to Steam.** The owner's
goal: only Steam networking left in C++. Everything else moves to frida/, and the native copies (`*_native`,
the claims, `DRT_NATIVE_MODULES`) are deleted, not kept as a fallback (owner's choice). What counts as
"Steam networking" (stays in C++ for now, ported last on request): Steam init, lobby create / join / poll,
friends and invites, connections, the session handshake (drnet::Session), sending and receiving packets,
cloud storage. The order (each: port, parity check where it can be extracted, bench, delete the C++):
- 26. Dead and test-only code: particle_sync.h / particle_frames.h (only with DRTC_TEST_NO_WORLD /
  DRTC_TEST_PARTICLE_OVERLAY), particle_probe / thing_probe.
- 27. title_check.h (the QA title test) to JS.
- 28. run_ui.h's native rest: road pause, the native spectator render, the options tabs, update_online_ui.
- 29. text_size / lobby_ui.h: the text scaling wrappers (every text draw: measure), KICK, the slider.
- 30. vote_game.h's native rest: choice buttons, marks drawing, impact sounds, locked settings.
- 31. mission_panel.h's native rest.
- 32. party_game.h's native rest: roll, the run's setup, enter / restart run, game modes, the script words.
- 33. mission_game.h's hooks: hook_sites (input, timers, events, follow, dialogue), and its native copies.
- 34. mouse_feature.c (the feature pack's mouse aiming).
- 35. world_mirror.h and light::apply / tile (step 24 measured up to ~13 ms a send in JS on the largest
  map: needs a cheaper diff, e.g. 64-bit compares and only the units that can change), with the guest's
  drawing that uses them (moved here from 33: render / native_view, the sketch renderer, the clock, the
  spectator HUD, the car menu drawing, the replica's pan and mouse angle).
- 36. The core's frame and dispatch: online_tick, packet routing by type, seats and party state, test
  switches, VM words, boot hook, keys, content catalog / fingerprint, the allowlist.
- 37. Strip: C++ keeps only the Steam pieces above, with a small export surface for JS.

Done so far (one commit each, bench-checked):
- 26: particle sync and the probes deleted (Particles packets are read and ignored).
- 27: qa-title.js (the QA town / title checks, dr-qa-* words); title_check.h deleted.
- 28: run_ui.h down to the forwarders and update_online_ui.
- 29: text-size.js patches the 8 text call sites itself (Memory.patchCode; ~600-2,600 draws a second in
  JS); menu_layout.h / display_modes.h deleted.
- 30: draw.js: the game's turtle and sprites from JS, and a CModule for many squares a frame (the vote's
  tags and dice). Measured with DRTC_TEST_DICE (~200,000 squares a second): native 0.063 us a square, JS
  calling the game per square 2.2 us (~7 ms a frame), CModule 0.063 us; works under the Gadget too. Rule
  from here: hot loops a CModule in JS, the rest plain JS. vote_paint.h deleted, vote_game.h / vote_dice.h
  down to state.
- 31: mission_panel.h down to state and the game's hook forwarders (no JS: stock behaviour). The host's
  tab builders are JS callbacks put in the game's tab table (wrapHostLayouts), the guest's "no longer in
  the panel" is JS (guestOut). DRT_CHECK_PANEL and drt_panel_sample(_native) / project(_native) /
  advance / guest_out / drt_wrap_host_layouts removed. Bench: the guest's swap "swapped", host Esc panel.
- 32: party_game.h 776 -> 259 lines, rare_library.h 84 -> 10: the characters, picker, run setup, title
  layout and labels, rare library and the party words forward to JS (no JS: nothing / invalid). C++ keeps
  the Steam ops of the party words (steam_party_number / label: friends page 16 / 17, invite 24, the invite
  screen 70-73, a friend's name), the state JS reads, and the title buttons' actions (until step 36).
  party-words.js now answers ops 28-33 (vote settings: lobby-rules.js; 31 mission_owned; 32) and labels
  5 / 7. DRT_CHECK_TITLE / PARTY / RARE and the *_native exports deleted. Bench: lobby + run + panel
  test, QA title EXTRA path PASS (and the known "rare portrait" stop on these copies).
- 33: mission-hooks.js patches the game's 21 call sites and the world-update pointer itself (with_owner,
  input_poll, read_human_input, dialogue, thing timers, actor events, links, new_actor's life counters,
  the car-follow stub written with X86Writer, the panel's and the vote's hooks); cycle_weapon and the
  car menu pick are JS. mission_game.h 1029 -> 478 lines: the hooks and the native copies of the tick,
  receive, send (collect / frame / publish) and the crew are gone; DRT_CHECK_MISSION / CREW removed.
  Measured (DRT_PROFILE, host in a location, 1 guest): ~3,700 hooked calls a second, 4-6 ms a second in
  them (game work included): plain JS is enough. Bench: panel swap, the guest out of the car walking into
  the exit raises the same LEAVING vote as the step 32 build (A/B). Fixed on the way: the world-update
  pointer's page is the game's data, its protection is put back as it was (read-only hung the game).
- 34: mouse.js: mouse_feature.c as a CModule (its five dispatch slots, the wheel, the options file
  dr-mouse-options.v1.data, SDL mouse events from host.js's key hook); the remote aim angle is
  mission-hooks.js remoteMouseAngle. C++ keeps js_mouse forwarders for the renderer (until 35) and
  dr_online_weapon_aim (the bridge looks it up). drt_mouse / drt_input_features removed. Found: Frida's
  CModule on 32-bit leaves the module's own writable globals unmapped (a static that isn't const faults
  on first touch; const tables are fine), so a CModule's state is one block JS allocates and passes in
  as an extern (mouse.js MouseState). Bench: no errors, lobby + location + panel swap; the bench copy
  has no mouse feature ("not available", as native), so the hooks themselves weren't run here.
- 35: world-view.js: world_mirror.h (host diff and the guest's replica), light apply / tile and the
  guest's drawing (render / native_view, the sketch, the clock, the spectator HUD over 7 native screens,
  the car menu, the replica's pan, the mouse angle) as one CModule; sync.js keeps the light block.
  world_mirror.h / light_sync.h deleted; drt_replica* / drt_world_* / drt_pointer_angle replaced by
  drt_view_claim (+ drt_pending_reliable, drt_ready_guests). The diff takes never-sent words into the
  baseline, so an unchanged unit is one memcmp. Removed test switches: STRING_LOG, TEXT_LOG, CODE_PTRS,
  SMOOTH_LOG, NEAR_LOG, LIGHT_LOG, SKIP_LAYERS (NO_SMOOTH kept). TinyCC lessons: it emits libgcc's
  __fixsfdi / __fixdfdi / __fixuns* for float -> 64-bit casts (defined in the source), and it miscompiles a
  float field of an `extern` struct used as an x87 memory operand (reads the import slot + offset): CModule
  state is reached through a pointer cell (`extern WV *stp; #define S (*stp)`; mouse.js likewise). Bench
  (the real Steam client must be running: fake Steam forwards SteamAPI_Init): the guest draws the host's
  world, SPECTATING HUD, no errors.
- 36 + 37 (together: the core and the strip are one change): frida/src/native.js is the online core
  (OnlineCore, same method names, so the 26 modules didn't change): the frame (tick: Steam run, lobby
  answers, invites, peers, drops, test switches, the modules' frame callbacks, the report each second),
  packet routing by type, seats / party state, VM words and the boot hook (0x4901a1), keys, access.ini /
  fingerprint / content catalog, the allowlist, online.log / online-probe.json. State blocks are allocated
  in JS with the old struct layouts; the modules' claims are wrapped as NativeFunctions. online.cpp is now
  the Steam layer only (529 lines; 14 headers deleted, protocol.h / party.h / mission_wire.h / vote.h /
  content.h kept for protocol_test): init, lobby create / join / data / members, friends, invites,
  connections + the session handshake (Challenge / Hello / Ready / Ping / Pong; Hello and Ready are passed
  on to JS), send / receive, cloud storage. JS gets packets and permit questions through two callbacks;
  closes C++ makes itself (timeouts, revoked, invalid, closed by peer) come back through drt_drops.
  Exports: drt_steam_init / state / run / poll_peers / stop, drt_drops, drt_lobby_take / create / join /
  listen / connect / leave / owner / member / member_limit / data / set_data / set_type / invite,
  drt_joinable, drt_logged_on, drt_persona, drt_is_friend, drt_friend_count / at / lobby, drt_take_invite,
  drt_queue_invite, drt_peer_id / connected / ready, drt_send_peer, drt_broadcast, drt_close_peer,
  drt_pending_reliable, drt_ready_guests, plus the bridge's (dr_online_start loads the Gadget;
  dr_online_tick / key / stop do nothing; dr_online_weapon_aim, drt_mouse_claim, drt_claim_host,
  drt_gadget_pending, drt_set_js_start). Test switches left: DRTC_TEST_HOST / EVAL / AUTOPLAY /
  KEEP_FOCUS / DICE. Bench: lobby, invite, "Joined the party.", run, the guest draws the host's world
  (61 fps), run end; no errors in either copy. tools/build.py is stale (mouse_feature.c,
  steam_lobby_loopback.h); tools/build_dll.sh is the build.
- 38: no DLL of ours (as dr2c-mod-loader does it: a Frida Gadget and a script). The Steam layer is
  frida/src/steam.js: steam_api.dll's flat SteamAPI_* functions for the user, friends, matchmaking and
  utils, and the networking interfaces (ISteamNetworkingSockets013 / Utils004) through their vtables
  (thiscall; slots and struct offsets computed with Zig on the SDK headers, listed in steam.js); the
  invite callback is an MSVC-layout callback object built in JS; the nonce from BCryptGenRandom.
  frida/src/protocol.js is the wire format and the handshake (pure JS); tests/protocol.test.js ports
  protocol_test.cpp to Node and checks every module's `const Type` against it. online-probe.exe is
  `Online Mod/Steam Probe.ps1` (32-bit PowerShell, C# through Add-Type: the launcher's probe / host test and
  the Steam Cloud transfer; the same JSON and exit codes; probe / host-test / cloud-account / cloud-status
  compared with the old exe; cloud-pull / push not run against a real account). Loading: the overlay has
  the Gadget itself as dr_online.dll (the name the feature pack's bridge LoadLibrary's),
  dr_online.config and drt-online.js (tools/package.py --gadget). The Gadget runs the script after
  LoadLibrary returns, so the bridge's GetProcAddress lookups miss at first and it retries at the run's
  start; host.js can answer them (kernel32 and kernelbase GetProcAddress hooked, only for dr_online.dll's
  handle), but only before the core has started, which in practice is never: the late lookups get nothing,
  as the first ones did. Answering them (dr_online_start 1, and in a later run even 0 with the other four
  answered) made the bridge reopen the host's road panel (0x4b4420) every ~3 s. Deleted: src/online/ (all), tools/build_dll.sh, build.py,
  tests/protocol_test.cpp, the committed dr_online.dll and online-probe.exe. CI is Node (bundle, check,
  protocol tests). C/C++ left: src/steam_entry.c (the committed steam-entry.exe) and the bench's fake Steam
  (tests/fake_steam, test only). One JS host a process (DRT_JS_HOST = the pid), so the dev runner on a
  folder with the Gadget doesn't start a second. Bench (Gadget mode): lobby, invite, "Joined the party.",
  the run, the host sends the world (63-82 KB/s), the guest draws it (60 fps), back on the road; no errors
  in either copy.
- 38, then a plain game copy (no feature pack; install.ps1 -Zip, direct install): the Steam probe passes.
  Found: the Gadget's script is ready after the VM's first boot, so the feature pack's QA file
  (DRTC_RARE_QA_FILE) compiled without our words. The VM boot hook now goes in when the script loads and
  starts the core at the first boot if in time; when the core starts only at the first frame, qa-title.js
  runs the QA file again. update.js evaluated `"dr-update-now" find if ... then` outside a definition
  (`if` is compile-only), so EXTRA's UPDATE entry was never wired: the check is in JS now. On that copy
  -SmokeTest stops at "Vehicle capacities" (vehicle seats are a feature-pack feature, off there) and
  -TitleTest at the known "rare portrait" (0 rares); both are the copy, not the JS.
- 39: the JS at process start. `Online Mod/Start Game.ps1` (32-bit PowerShell, C# through Add-Type, no
  build) creates the game suspended, loads <game>\dr_online.dll (the Gadget) with a remote LoadLibraryW
  thread, waits for the script's "ready" (it sets Local\drt-js-ready-<pid>, index.js) up to 15 s, then
  resumes it. Launch Online.ps1 (normal and smoke / title tests) and the bench start the game through it.
  The feature pack's own LoadLibrary of dr_online.dll then gets the module already loaded. The core now
  starts at the VM's first boot, before the game has initialized Steam: the Steam part is retried every
  250 ms from the frame (native.js startSteam) and gives its reason after 15 s. The bridge's late lookups
  stay unanswered (the core has started). Bench: core started at the VM boot, Steam ready, join, the
  world sent and drawn; no errors, no panel loop. Plain copy: probe passes; the smoke / title QA now finds
  our words in the feature pack's own run (no rerun); they stop at the same copy-specific checks.

**Replacing dr_rare_unlocks.dll, step by step (owner's request, 2026-12-07).** The DLL is the feature
pack's (DRTC-UVULA) closed code: what is ported here is reimplemented from its observed behaviour, and
credited to the feature pack. Replacing it does not remove the rest of the feature pack (the exe's
`.drmod` section, 341 KB of code added to the stock exe, and its .df scripts): that is a later decision.
Census (a throwaway Frida trace at process start, bench copy, the stock-runtime DLL c16e9b..., 1.4 MB;
r5 installs use overlay/r5-bridge.dll, 270 KB, the same six exports):
- Loaded by `.drmod` (GetProcAddress("dr_rare_init") at .drmod+0x50c41), called once at startup.
- dr_rare_init defines 25 script words: dr-rare-apply-perk / apply-trait / import-event / capture /
  test-cosmetics / refresh-native, dr-title-test-cursor / cars, dr-recruit-count / name / desc / rare? /
  queued / set / clear / starting!-native, dr-clear-rare-rewards-native, dr-hold-mission-time-native,
  dr-grid-begin / entry / loot / open-native, dr-mouse-test / arm-test / persist-test (the -native ones
  are put into `defer`red words with `' x to y`). It fills three function pointers in `.drmod`'s table
  (0xab04dc, 0xab04ec, 0xab0b80) and clears a flag at 0xa60080. It patches none of the game's own code.
- Its exports dr_party_rare_count / rare / collect / appearance / restore_rare: our JS is the only
  caller (rare-library.js, qa-title.js, native.js).
- Imports show the rest: its save file (dr-rare-unlocks.v1.data, copy / move / delete), an ini
  (Get/WritePrivateProfile), hotkeys (GetAsyncKeyState), a native window and COM (to identify), loading
  dr_online.dll when the file exists (GetFileAttributesA + LoadLibraryExA), DRTC_RARE_QA_FILE, its log.
Plan (one step each, bench-checked; the real DLL keeps running until the last step, and each group is
first redefined in JS after dr_rare_init and compared with the DLL's answers):
- 40: the five dr_party_* exports and the collection they read (the save file's format).
- 41: the recruit words, dr-clear-rare-rewards, dr-rare-refresh.
- 42: dr-rare-apply-perk / trait, import-event, capture.
- 43: dr-hold-mission-time, the dr-grid-* words, what the three `.drmod` slots and the flag are.
- 44: the test words (title / cosmetics / mouse), the QA file runner, the log.
- 45: the hotkeys, the ini settings, the window / COM part.
- 46: no DLL: answer `.drmod`'s LoadLibrary / GetProcAddress("dr_rare_init") with JS (Start Game.ps1
  makes the JS early enough), then drop dr_rare_unlocks.dll and r5-bridge.dll from installs.
- 40 (done): `frida/src/modules/rare-collection.js` answers the five exports from its own copy of the
  collection; rare-library.js, characters.js (appearance, restore), party-words.js and qa-title.js call it,
  not the DLL. From the disassembly (stock-runtime build): the file is a 16-byte header ("DRCR", version 1,
  count <= 400, FNV-1a of the entries), then 0x560-byte entries (the 0x2e0-byte character, the name, the
  perk / trait or "<name> Training" / "<name> Nature", the event word's script path, e.g.
  `events{ ' ev }`), nothing after; <file>.bak when the file is bad; written through .tmp, the old one
  copied to .bak. Appearance: part ids 0x4000 + i name entry i (its own part; the last entry whose special
  fits that slot gives the special). Collected only when the rare-rewards feature is on
  (`mods/features/rare-rewards.df`; the DLL reads it once at startup, the JS reads `dr-feature-rare-rewards`
  once). While the DLL is there it still runs: collect is passed on to it (its own words read its own
  table, and it writes the file), and every answer is compared with its (A/B, mismatches logged as
  errors). Not yet here: the event words of the entries read from the file (the DLL's
  dr-rare-import-event fills them at startup; restore takes those from the DLL until step 42), and the
  perk / trait catalog the DLL's apply words use (42). Test switch DRTC_TEST_RARE_COLLECT=n (bench
  profiles): n made-up rares collected twice each, then appearance and restore on 300 generated
  characters. `node tests/rare-collection.test.js`: 48 checks. Scratch copy of GameCache with a one-line
  rare-rewards.df: 6 collected, the file byte-identical to the DLL's, read back on the next start; A/B
  385 + 421 checks, 0 mismatches. Bench (Gadget, rare rewards off there): join, the run, the world sent
  (61-128 KB/s) and drawn; A/B 0 mismatches, no errors. (A first bench said "Steam is not initialized" in
  both copies, the step-39 code too: the Steam client wasn't running; the fake Steam forwards Init to it.)
- 41 (done): `frida/src/modules/recruit.js` defines drt-recruit-count / name / desc / rare? / queued / set /
  clear / starting!, drt-clear-rare-rewards, drt-rare-refresh and puts them into the deferred words in
  place of the DLL's -native ones (`' drt-x to x`, again after each VM boot). The perk / trait lists are
  the exe's (dr_rare_init's argument, .drmod 0xab0ba0: 0x138-byte records, at most 0x200; 32 + 33 base,
  a rare's perk / trait added after them). While the DLL is there each word also calls the DLL's function
  (found through its -native word), compares, then leaves our answer; rare-derived records still get
  added by the DLL (refresh, collect), without it by `Recruit.register` (the port of its per-entry
  add). A rare's description is rebuilt from its collection entry (`recruit-text.js`: the DLL's stat,
  flag, ability and event texts, DRTC-UVULA's, credited there; a 0x960 buffer, a new line after the
  third stat). The next-recruit queue, dr-next-recruit.v1.data: "DRCN", 1, 2, FNV-1a, then the perk and
  trait names (0x28 each, written like snprintf: name + NUL, the rest left), via .tmp, no .bak; loaded
  only with rare-recruitment on and only base names. dr-clear-rare-rewards: the collection emptied
  (`RareCollection.clearAll`), a queued rare perk / trait dropped. Test switch DRTC_TEST_RECRUIT=1 (every
  word on every perk / trait, set / clear / starting! on the queue) or 2 (also clear-rare-rewards).
  `node tests/recruit.test.js`: 20 checks. Scratch copy with rare-rewards and rare-recruitment on and 6
  rares: A/B 296 checks, 0 mismatches, the same after a restart (queue reloaded), 299 / 0 with
  clear-rare-rewards. Bench: join, the run, the world sent (32-35 KB/s) and drawn, no errors. Not tested:
  the words with no DLL at all (that needs step 46's loader).
- 42 (done): `frida/src/modules/rare-words.js`: dr-rare-apply-perk / apply-trait, dr-rare-import-event,
  dr-rare-capture. These are plain words (not deferred): after each DLL boot their entries' function pointers
  are pointed at JS callbacks (the DLL's own kept for the A/B). Apply (what the feature pack's records +0x134
  run): the entry whose perk (trait) name is the character's (+0x44 / +0x6c, strcmp) gives a trait
  +0x1c9..0x1ce; a perk +0x1cf..0x1f7, flags +0x1f8..0x207 OR-ed (+0x1fc also | 0x80000000), +0xd0..0xd3,
  +0x27c..0x287, +0x2a8..0x2db, health byte +0x1d5 into +0x140; then the entry's event word into +0x2dc
  if it has one (`RC.applyIndex / applyRare`). Import: ( xt i -- ) into the collection's side table; the DLL's
  boot runs "<path> <i> dr-rare-import-event" for each entry with a path, redone here after it (so the
  entries read from the file now get their event words from JS; restore no longer falls back on the DLL's).
  Capture: the character from 0x490b00 is collected only if kind 2 and alive (as is: not set to 1, unlike
  dr_party_collect), else as collect. A/B: the apply words also run the DLL's function on a copy, handed
  over by 0x490b00 replaced with a small CModule (replaceFast, once: the game's own unless a character is
  being handed over; Interceptor.replace from inside the frame hook didn't take effect in time); import
  reads its arguments in place (the xt through 0x424c90, as popPointer does) and lets the DLL pop them;
  capture passes the character on to the DLL's word, then the tables and the file are compared. Test switch
  DRTC_TEST_RARE_WORDS=1 (both apply words for every rare and one matching none) or 2 (also 5 captures:
  living alive 1 / 2 with the game's event words, not a recruit, dead, a repeat). `node
  tests/rare-collection.test.js`: 58 checks. Scratch copy: 21 / 60 checks (capture: 2 collected), 0
  mismatches; after a restart 3 event words imported, 29 checks, 0 mismatches. Bench: join, the world sent
  (48-54 KB/s) and drawn, the words rewired after the host's VM reboot, no errors.
- 43 (done): `frida/src/modules/cheat-words.js`: dr-hold-mission-time, dr-grid-begin / entry / loot / open
  (cheats.df's: the mission-time freeze and the "CHOOSE YOUR RIDE" picker), wired like step 41 (`drt-x`
  into the deferred words). Hold ( flag -- ): non-zero while not held keeps the time (0x9e20fc) and zeroes a
  second global; non-zero while held puts the time back; 0 lets go. Grid: title 0x50, at most 0x400 entries
  of 0x184 bytes (name 0x60, hover text 0x100, +0x160 id, +0x164 sprite, +0x168 gold?, +0x16c six loot
  sprites); begin also resets the selection (-1s); open sets a flag and hands the game's 0x48ae20 the DLL's
  grid screen (+0x13a70). Both states are also read by other DLL code (the grid screen and input, ~+0x13a70-
  +0x153b3; the held time by the per-frame handler and other dispatch handlers), so the DLL's word still
  runs after ours on the same arguments (it is still the one that shows the grid and keeps the time held),
  and its state, found through its words' memory operands, is compared. Test switch DRTC_TEST_CHEAT_WORDS=1.
  `node tests/cheat-words.test.js`: 14 checks. Scratch copy: 1029 entries (cut to 1024), 2025 loot, long
  texts, a hold sequence on a changing time: 10236 checks, 0 mismatches. Bench: no errors.
  **What the census's "three slots and the flag" are** (dumped at dr_rare_init's return; the struct .drmod
  passes: {7, perks, &perk count, traits, &trait count, 0xab0ad0 the original functions, 0xab04a0 the
  dispatch table, 0xab0b80 a slot, 0xab0b90 (1.0f, ...), 0xa60080 the feature flags, 0xab0a80}): the
  feature flags (0x3ff before; the DLL writes bit i when `mods/features/<feature i>.df` exists, e.g. 0x12)
  choose, for each of the 40 dispatch slots (each an exe patch -> a .drmod stub at 0xab0540 + 0x20 i ->
  jmp [0xab04a0 + 4 i]), the DLL's handler (its table at +0x4bf70, the feature mask at +0x4c010) or the
  original. With no feature files only slots 15 and 19 (always) and 0xab0b80 are the DLL's: what the census
  saw. The map (stock-runtime build):
  - rare-rewards: 0 (also cheats), 1-12, 21, 24, 25 (~4 KB together); main-menu: 13, 14 (also
    vehicle-seats), 35, 36; cheats: 0, 20; vehicle-seats: 14, 22, 23, 31-33 (~2.4 KB); mouse-bindings: 16-18,
    26-30, 34, 37 (mouse.js's since step 34); map-builder: 38, 39.
  - 15 (always, +0x91b0): wraps an imported function the exe calls through [0xa42720] (the event poll),
    running the DLL's input filter (+0x15090) on what it returns; a used event is cleared.
  - 19 (always, +0x9940, ~25 KB): the per-frame handler (0x404010).
  - 0xab0b80 (+0x118f0, ~950 instructions): called by `.drmod`'s own code (5 sites) with (object, mode).
  So most of the DLL is these handlers, not its words: steps 44-45 as planned, then (owner to confirm)
  the handlers one feature at a time (rare-rewards, cheats with the grid screen, vehicle-seats,
  main-menu, map-builder; 15, 19 and 0xab0b80 alongside whichever they serve), before step 46 (no DLL).
- 44 (done): `frida/src/modules/qa-words.js`. The DLL's test words that only set what its own per-frame code
  then acts on (the feature pack's own QA flows; our Online Mod/tests/*.df use our qa-title.js words, not
  these): dr-title-test-cursor (a flag), dr-title-test-cars (-- 120), dr-mouse-arm-test (binds actions 5 / 6
  to 0x105 / 0x200 through the game's 0x430b60, saves with 0x474f20; -- 1), and with DRTC_RARE_QA_FILE
  dr-qa-title-extra / arm-gameplay / arm-vehicle (vehicle-seats) / arm-cosmetics / display ( n -- ) /
  default-preferences / map-builder (map-builder) / mouse-aim ( n -- ) (mouse) (a flag, a value, the time).
  These are taken over where the DLL defines them: dr_rare_init's calls to the game's define (0x4242a0) are
  watched while it runs and get our function (theirs kept): the QA file runs inside dr_rare_init, before
  any later wiring could. Ours keeps the values; the DLL's function runs after it and its stores (found from
  its own mov instructions) are compared (times within 2 s). The QA file runner: first boot only, "rb", at
  most 0x4e1f bytes, up to a NUL, evaluated whole; ours prepares the same text and it is compared with what
  dr_rare_init evaluates (its evaluate calls watched too); `runQaFile` is for step 46. The log
  (dr-rare-unlocks.log): fopen "a" + "%s\n" in text mode, so CRLF lines: RareCollection.appendLog wrote
  LF (only used without the DLL): it now writes them as the DLL does ('ab', CRLF); `readyLine` is the
  startup line for step 46. Left to the DLL (they test its own handlers; they go with those):
  dr-mouse-test, dr-mouse-persist-test, dr-rare-test-cosmetics. Test switch DRTC_TEST_QA_WORDS=1 (with
  DRTC_RARE_QA_FILE for the QA words). `node tests/qa-words.test.js`: 11 checks. Scratch copy (with
  vehicle-seats / map-builder / mouse-bindings feature files added for the run, then removed): all 8 QA words
  and the QA file, then the 3 others twice and a log line read back: 26 checks, 0 mismatches. Bench: no
  errors.
- 45 (investigated; nothing to port on its own): the hotkeys, the ini and the window / COM part are not
  separate code: each is inside a feature's handlers. Found from the DLL's `call [IAT]` sites (owners by the
  nearest known function) and the strings near them; a runtime trace of those APIs on the title screen saw
  no calls (they run only on those features' screens):
  - Hotkeys: GetAsyncKeyState only in slot 14's handler (+0x8e60, main-menu / vehicle-seats): the four arrow
    keys (VK 0x25-0x28), only while the game's window is in front (GetForegroundWindow +
    GetWindowThreadProcessId).
  - Ini: the main-menu feature's text size: `%APPDATA%\.madgarden\DR2C\menu-ui.ini`, [Display] TextPercent =
    70 + 10 i (the older TextSize 0-4 read as 80 + 10 n, else 90; loaded by +0x18f90); one write is the
    slider's, the other four writes and the read are its Options self-test ("Slider step or persistence
    failed"). Our text-size.js is the same preference in `online-ui.ini`: with the main-menu feature on there
    are two text sizes (decided at the main-menu port: one, see below).
  - Window / COM: the map-builder feature's Map / Tileset Builder: a child window hosting WebView2
    (CreateCoreWebView2EnvironmentWithOptions, SDL_GetWindowWMInfo for the parent, CoInitializeEx,
    virtual hosts editor. / art. / rooms.mapbuilder.test, DRTC_MAP_BUILDER_QA), ~+0x17c00-+0x18900.
  - VirtualProtect / VirtualQuery: the MinGW runtime's pseudo-relocator at load, not a feature.
  So the rest of the DLL is its handlers; the order (owner confirmed 2026-12-07): main-menu next
  (slots 13, 14, 35, 36, the arrow keys, the text size), then rare-rewards, cheats (with the grid screen),
  vehicle-seats, map-builder (WebView2), with 15, 19 and 0xab0b80 alongside whichever they serve; then 46.
- 45, main-menu (done): `frida/src/modules/main-menu.js`, the main-menu feature's four dispatch handlers in JS
  (plain JS, not a CModule: slot 36 is every text span, as text-size.js's span wrapper already is; JS
  doubles are the DLL's SSE arithmetic exactly). On the alternate title menu (screens 0x4d145c / 0x4d147c):
  - 13 (0x4321b0, a player's pointer at x, y): over no button (0x431460) that player's hovered button
    (0x79da80 + 0x38 i, +0x34) is cleared instead.
  - 14 (0x431b60, a player's cursor step; also vehicle-seats): W A S D / arrows held (GetAsyncKeyState,
    only with the game's window in front) mark keyboard use; a pointer move or mouse button clears it. A
    select (last argument set) on a real, shown button: with the keyboard in use, as before; with the mouse
    only player 1, only on the button under the pointer, the cursor placed on it (its centre; its size
    +0x28 / +0x2c over the unit, put back after). Player 1's step is held on two seat screens while the
    DLL's vehicle-seats state (+0x14bf60, +0x14bf74) is set (read from the DLL until that feature is ported).
  - 35 (0x41bc00, the button list's draw): the button under the pointer, the time, and a mark for 36 (the
    exe's cell 0xab0a80, dr_rare_init's struct +0x28, holds the button being drawn).
  - 36 (0x403630, Draw.Span) inside a button: drawn at the menu text size ((70 + 10 level) %; not with flag
    bit 30), kept inside the button (cut at the last whole
    character; centred text that is too wide is drawn from the left), and the hovered button's label
    scrolls when too wide: ".." at the cut ends, still for 450 ms, 36 units a second, 600 ms at the end
    (fmod of the time since that label was first seen), one scrolling label a frame.
  They replace the DLL's in the dispatch table after each dr_rare_init, when the feature is on and the
  DLL's slots are the known ones. One text size (owner's choice): the DLL's own copy (+0x18f90 from its
  per-frame handler, slot 19: menu-ui.ini, its Options slider +0x1a3d0, the button gaps and display-mode
  captions: what text-size.js does with online-ui.ini) is replaced with nothing; slot 36 uses
  text-size.js's level and scales only draws text-size.js isn't already scaling (before, a label in the
  list got both scales and Options had two sliders); text-size.js takes a menu-ui.ini setting when
  online-ui.ini has none, and saves to online-ui.ini. Left to the DLL: its QA flows that test these
  (+0x1ad50, +0x1ae80, +0x1ccb0, inside slot 19; the Options one now fails, as its slider is gone: QA
  runs only). Scratch (main-menu.df, menu-ui.ini at 120 %, no online-ui.ini): one slider, 120 %. A/B (DRTC_TEST_MAIN_MENU=1 / 2): the DLL's handlers stay; at each of their calls this
  code runs on a shadow of what it writes (its calls of the originals recorded, the DLL's seen through
  the originals' trampolines), compared after, then the DLL's state carried on as ours; =2 also drives
  the title (SDL motion events onto each button, a long one-word label, the Down arrow held through
  GetAsyncKeyState / GetWindowThreadProcessId answers, player 1's selection set): scratch copy with
  main-menu.df: 1037580 checks, 0 mismatches, every path but three (a seat screen, no room at all,
  another player's mouse select: in the unit test). =3: driven, with ours in the slots (screenshots: the
  label scrolls while hovered, cut otherwise). `node tests/main-menu.test.js`: 50 checks (with the ini
  rules, text-size.js's textLevel). Bench (its
  copies turn main-menu on): ours in the slots in both, no errors.
- 45, rare-rewards part 1 (done): `frida/src/modules/rare-rewards.js`. A character may wear a collected rare's
  parts: an appearance field (+0xbe, +0xc6, +0xc8, +0xca, +0xc4, +0xc0, +0xc2) holding 0x4000 + i names
  collection entry i; the DLL wraps the game's functions that read them. Ported (each slot: the game function):
  - 5 (0x42b170, eax = a character's index; the character maker's preview): the rare ids zeroed for the
    original, put back after (those still collected).
  - 6 (0x4609e0, a, char, c; draws a character): the 0x44 bytes from +0x94 saved; the rare head entries
    remembered for 24 (+0xc0's if its second look may be a first head part, +0xc2's if a second: the DLL's
    table +0x4c1b0, a byte per special for small / large bodies, bit 0 any body part = rare-collection.js's
    fits); the ids resolved as dr_party_appearance (mode 0) keeping +0xd0 / +0xd6; the original; all put back.
  - 7 (0x45b580, a, char), 12 (0x45cff0, char, b, c, d): resolved (mode 1) around the original.
  - 8 (0x429a30, char, x): resolved (mode 1); with a special (+0xd4) the sprite ((x | 0x7fffffe) + 7 special)
    * 32 + the body's table (0x86c96c, or 0x86ca3c + 32 [0x86c8b0] for a large body), else the original.
  - 24 (its original is a bare ret; called while 6's original draws: a, b, out +0x10 / +0x14 / +0x18): for
    the character 6 remembered, the head entries' sprites; in the DLL's cosmetics QA (its +0x14fc64) two
    different entries set its +0x152cd4 (written into the DLL while it is there: its per-frame code reads it).
  - 25 (0x42be70, the "Custom Character" screen's function): every collected rare's perk and trait into the
    lists (recruit.js's register, the DLL's +0x2960), then the original with its arguments untouched (a
    thunk: call, then jmp through the original; 5's is push eax / call too).
  Slot masks (+0x4c010) and feature names (+0x4c3cc) read from the DLL file: bit 1 rare-rewards for 1-12, 21,
  24, 25; slot 0 is rare-rewards (the collect, rare-collection.js's) and cheats (bit 2: the one-use next
  survivor guarantee, "dr-next-recruit-apply"), so it goes with cheats; 4 (a picker: fills the DLL's grid list
  +0x491e8, opens its screen +0x13a70) goes with the grid screen (cheats). Left for part 2: 1-3 (the
  appearance arrows: rare ids in the cycle), 9-11 (the rare perk / trait markers), 21.
  One hook after dr_rare_init (`frida/src/rare-init.js`; main-menu.js uses it too): a listener attached there
  after qa-words.js's never had its onLeave called (that onLeave detaches listeners).
  A/B (DRTC_TEST_RARE_REWARDS=1 / 2): at each DLL handler, ours on a byte overlay; at the original's
  trampoline what the original sees (the character's 0x44 bytes, 6's remembered entries, 25's lists) and
  what is left after are compared, the DLL's state carried on. =2 also puts collected rares' parts on the
  party and the characters the slots saw, and clicks through the character maker with SDL pointer events
  (Random, an arrow, the HEAD / BODY tab, PERK and a perk; calls made from the JS would pass Interceptor's
  hooks by). Scratch copy (6 rares, `cyoa{ do-char-maker }`): 69070 checks, 0 mismatches; 5, 6 (all four
  head cases), 7, 12, 24, 25 ran; 8 didn't (nothing on these screens calls 0x429a30: in the unit test).
  =3 live: the maker's preview wears the rares' parts, no errors. `node tests/rare-rewards.test.js`: 377
  checks (the part table against the DLL's bytes). Bench (rare-rewards off there; main-menu through the
  shared hook): join, the run, the guest draws the host's world, no errors in either copy. (The bench needs
  the Steam client running: the fake Steam forwards SteamAPI_Init to the real DLL.)
- 45, rare-rewards part 2 (done): the rest of the feature's slots in `rare-rewards.js`:
  - 1, 2, 3 (0x42b6a0 / 0x42b720 / 0x42b7b0, b, event: the maker's appearance arrows right / left, and the
    label, which goes left when clicked left of its centre): on a click the field (b +0xe8, a character's
    part) steps through its b +0xfc plain values, then each collected rare offering that part kind (the DLL's
    +0x18a20, field to kind by its +0x5b6f0), wrapping (a rare not offered there counts as 0); then the
    generic button handler (0x47acf0, 3) and b +0xf8 (field, b +4). Event 0 on a rare id: the generic
    handler only. Anything else: the original.
  - 9 (0x489120, an entry of the perk / trait list; b +4 modulo the list), 10 / 11 (0x42b9e0 / 0x42b910: the
    maker's PERK / TRAIT, the current character's +0x44 / +0x6c by name): the original, then on its draw (6)
    a rare's record (+0x12c) gets a gold frame (0x447e10, the button's size over the unit [0x4d14ac] less 1;
    the draw state put back); the DLL's cosmetics QA bits (+0x14fc78: 1 / 2 the buttons, 4 << kind the list).
  - 21 (0x4341a0, a record's description +0x28): a rare's description (recruit.js's rareDesc, the DLL's
    +0x12f80) instead of its own; no record: an empty text.
  A/B (=2) as part 1, also comparing the game calls the DLL makes (the button handler, the callbacks, the
  frame's draw calls, filtered by return address) and the field as the DLL's step left it (before the
  game's callback, which runs on its side only). The drive now also writes a rare's perk / trait name into
  the maker's character, clicks PERK, pages the list (0x488f20, its +4 = 1) to a rare's entry and opens its
  description. Scratch copy: 406268 checks, 0 mismatches; 1-3 (from a rare, to a rare), 9 (and its frame),
  10, 11, 21 (a rare) ran. One run showed one slot 1 field mismatch that didn't come back in four; the DLL's
  +0x18a20 called beside ours for every rare and kind: the same; the check now logs the details if it does.
  =3 live: the gold frames on TRAIT and on the rare perks in the list, the rare part's label gold, the
  rare's description. `node tests/rare-rewards.test.js`: 428 checks (the arrows' edges, the frame's sizes,
  21's cases). Bench: join, the run, the guest draws the host's world, no errors. Left: 0 and 4 (cheats).
- 45, cheats part 1 (done): `frida/src/modules/cheats.js`, the cheats feature's slots 0 and 20:
  - 0 (0x4492f0, i, b: a character joins the party, the scripts' `.recruit`; its prologue moved to the
    trampoline 0xab0540): the character (0x428ae0 (i)) looked at before; the original; the rare collect on
    it (rare-collection.js's capture, which also hands it to the DLL's +0x1420 and compares: so a rare
    recruited in play now reaches the JS collection too; before, only the DLL's slot 0 collected it); then,
    with cheats on, no starting party being made, a character that wasn't there before (+0xf 2, +0x14),
    alive, +0x96 0: the queued next-survivor perk / trait found by name in the lists and written to +0x44 /
    +0x6c where its record has an apply word (+0x134); when one was: the queue cleared (the DLL's copy too)
    and saved (recruit.js's saveQueue(own)), "<i> #c <1|2|3> dr-next-recruit-apply" evaluated, the log line
    "Applied and cleared the one-use next survivor guarantee". In when rare-rewards or cheats is on (slot
    0's mask is both).
  - 20 (0x4488a0, the mission's time step): held (cheat-words.js's dr-hold-mission-time) the time put back;
    with a snapshot, 0x9d62c8 (4 bytes) and 0x9d62d0 (6 doubles) put back instead of the original; else the
    original and (held) the snapshot taken. The DLL's per-frame handler and QA flows read the hold state
    (+0xe91a4-+0xe91e3): ours writes its snapshot there too.
  recruit.js's dr-recruit-starting! counter misses the calls the scripts make right after a VM boot (the
  start of a run, before recruit.js has put its words in: the DLL's had 2, recruit.js's 0); while the DLL
  is there slot 0 takes the DLL's. For 46 (no DLL) recruit.js's words have to go in before the scripts run.
  A/B (DRTC_TEST_CHEATS=1 / 2) without Interceptor (calls made from inside a hook's callback pass its hooks
  by, and the test's evaluations run in the frame hook's): ours in the dispatch slot calls the DLL's handler,
  ours in the originals table the original; ours runs after on what it would have seen (the character
  before, the names after the original, the queue, the hold state), its writes and evaluation compared. The
  DLL's evaluate is watched with Interceptor, the drive (=2 / 3) run from a test-only thunk in slot 19 (the
  game's own call) so that hook fires. Scratch copy (cheats.df added there): a perk, a trait, both, a rare's,
  none queued, survivors recruited: 0 mismatches; applied 1, 2, 3 and not-a-new-recruit ran. Bench with the
  host's A/B (`two_copies.ps1 -Features cheats`, new: mods/features/<name>.df written after the prepare
  step, which removes it on the next run) and the mission time held / let go twice: 89108 checks, 0
  mismatches; 20's run, snapshot and held paths. =3 live: the guarantees applied, the queue file written,
  the log lines. `node tests/cheats.test.js`: 34 checks. Bench: no errors. Left: 4 and the grid screen (part
  2).
- 45, cheats part 2a (done): `frida/src/modules/grid-screen.js`, the DLL's picker-grid screen (cheats.df's
  dr-grid-* words; the DLL's +0x13a70 builder, +0x13f20 BACK, +0x13f70 cells, +0x14650 scrollbar, +0x14920
  hover panel, the grid part of slot 15's event filter +0x15090 (wheel 2 rows, Page Down / Up 12, Escape),
  the per-frame entry under the pointer (its per-frame handler, +0xa555)). Its state: entries +0xe91e8 (not
  +0x491e8), the rest +0x14a1e8 - +0x14a2dc. Live: our own copy of that state, our handlers, slot 15
  wrapped (whatever was there first, then ours), the pointer found in tick; cheat-words.js's dr-grid-open
  opens ours (the DLL's word not run); the DLL's slot 4 still opens its own screen (part 2b). cheat-words.js:
  the title as snprintf leaves it (the bytes after its NUL kept: an A/B difference only).
  A/B (DRTC_TEST_GRID=1): Interceptor on the DLL's handlers (the game calls them from its own loop) and on
  the game functions they call (filtered by return address); ours runs at their leave on what they saw (the
  state, the scene, the pointer, the widget: closing the screen reuses it), its calls and writes compared.
  The drive (=1 / 2): on the title, ten grids of 0 - 400 entries opened by the words; SDL motion, wheel, key
  and button events: hover, scroll, page keys, the scrollbar, a pick / Escape / BACK. Scratch copy:
  1287510 checks, 0 mismatches; every path ran (the entry under the pointer is checked only when the pointer
  hasn't just moved and the screen wasn't just built: the DLL found it earlier in the frame). =2 live: the
  same rounds, no errors; screenshot: the cells, gold frames, the thumb, the hover panel's lines and loot.
  `node tests/grid-screen.test.js`: 76 checks. Bench (`-Features cheats`): the screen in JS on both copies,
  the run, the guest draws the host's world, no errors. Left: slot 4 (part 2b: the maker's picker label, opening
  the grid with the parts on offer; kind >= 0's paths in the cells: the green current value, the part set,
  the maker refreshed, fitted / scaled names).
- 45, cheats part 2b-1 (done): slot 4 (0x42bbf0, the character maker's picker label; the DLL's +0x7d60) in
  `frida/src/modules/rare-rewards.js` (the rare-rewards feature's switch: its jump table +0x4b018 by the
  field b +0x110): event 2 answers 1; event 7 draws the value's name (the DLL's +0x18b00; its tables
  generated into `frida/src/modules/picker-names.js`: plain names by body and kind, "NO ..." for 0, a rare's
  "<OWNER>'S <look>" upper-cased), a rare gold-tinted, the main-menu feature's fitted text or scaled to 1.8 x
  the label, the cosmetics QA bit; event 3 opens the grid (grid-screen.js's while it runs live, else the
  DLL's) on the kind's title with the arrow's plain values and each collected rare offering the kind, each
  with its sprite cell (the PICK table) and the face-sharing hover text (the DLL's +0x12af0). The names
  overflowing the cells is the DLL's own look (its screenshots). grid-screen.js: its drive leaves the
  picker's grids alone, the hover check waits after any pointer move, A/B measures a name's width at the
  DLL's call and keeps the character as the preview saw it. A/B (DRTC_TEST_RARE_REWARDS=2 with
  DRTC_TEST_GRID=1; the drive clicks the picker labels and picks a cell): rare-rewards 824641 checks,
  grid-screen 576285, 0 mismatches; kinds 0-6 opened, the cell's part set and scaled names ran.
  `node tests/rare-rewards.test.js`: 485 checks. Not yet (part 2b-2): a click on the label doesn't come
  through slot 4: the DLL's slot 15 filter routes it (+0x160a0 press / release, +0x17000 long press;
  state +0x14be88 - +0x14bea0; fastcall ecx = the event, edx = GetTickCount) to its own +0x7d60, so live
  the DLL's grid still opens. Found for it: a left press on a valid picker label (screens 0x4d1280 /
  0x4d1270, [0xa11644] = 0) is remembered (widget, screen, widget generation [0x6ca2e8], time) and the
  original gets event 1; the release on the same one: >= 350 ms the original's event 2 (HAIR's keeps the
  HAT), else +0x7d60(w, 3); a move off it, another screen or generation, or window events 7 / 11 / 13 forget
  it. The filter's [+0x14a738] hook before it is dr_online_key (ours answers 0). The DLL's own QA flow
  (+0x1b47c - +0x1b65a) feeds made-up events into +0x160a0 too. Plan: replace +0x160a0 (Interceptor.replace,
  fastcall) with ours keeping its state where the DLL keeps it; A/B with long presses and moves in the drive.
- 2026-12-08 (owner): ports of the features that need a mods/features/<name>.df (vehicle-seats, map-builder,
  mouse-bindings' rest, 2b-2) are on hold; next is what the DLL does with no feature files, for step 46.
- 46, investigated (no feature files; a scratch copy with its .df files moved away, title then a run
  started): Stalker on the DLL only (other modules excluded) over slot 15 (+0x91b0), slot 19 (+0x9940) and
  +0x118f0 (0xab0b80's) saw 56 blocks of the DLL run. (Stalker froze the game a few seconds into the run
  each time; the block list was complete by then: no new blocks after the run's first frames.)
  - 15: the original poll, then the filter, where with no features nothing applies: QA modes off
    (+0x14a744, +0x14a74c), the grid not shown, [+0x14a738] = dr_online_key (ours answers 0), no feature
    bits (2, 8, 0x20). With no DLL: the original poll alone.
  - 19: idle QA watchdogs (map-builder test +0x1504a4, gameplay QA +0x152b40, vehicle QA +0x152b98, title
    extra +0x152bb4, picker press +0x14be88, cosmetics +0x14fc64, mouse aim +0x152cd8, preferences
    +0x152cfc / +0x152d04), dr_online_tick through [+0x1504a0] (ours does nothing), the feature-gated parts
    skipped (flags & 8 / 4 / 0x20, main-menu's text size +0x18f90, +0xe903c = the mouse feature's options
    file loaded), then the original (originals +0x4c, 0x404010). One part is always on: on screen 0x4d14ec
    with scene 0x4b4420 / 0x4b4530 / 0x4b4640 (the run's menu: Vehicle / Status / Equip), when no widget
    has the DLL's handler +0x1a3a0 yet, it adds a button beside the widget [0x86c824] (the top right one,
    0x47b820): 0x41cb70(0, 0, 0, "", +0x1a3a0), the old one moved left and the new one right by 0.51 of the
    width, widths 0.7 (+0x4b084 0.51f, +0x4b088 0.7f; 0x41ca70 width, 0x41caf0 height), +0xfc = [0x86c884]
    (its icon: the wrench). Its handler: event 3 = the generic button (0x47acf0, 3) and a flag (+0x1504b4);
    others 0x47c050. Next frame with the flag: on 0x4b4420 0x478490(0x4d1374) + 0x474780(0x4d14bc), else
    0x4749f0, 0x478490(0x4d1400) + 0x474780(0x4d14bc) (to be confirmed: the Options screen, coming back to
    where it was). So with no DLL that wrench button goes unless JS adds it.
  - 0xab0b80 (+0x118f0): never called. Its five call sites in `.drmod` (modes 0-4 on 0xab0c80) are all in
    code that first tests [0xa60080] & 1 (the main-menu feature: its title scene), so it is main-menu's.
  - Owner (2026-12-08): the wrench button is skipped for now too.
  - Tried with no DLL (the scratch copy's dr_rare_unlocks.dll renamed, no feature files; the title, then
    `start-the-actual-game-here`): `.drmod` skips it (GetProcAddress fails, [0xab0c00] stays 0), the game
    boots, the run starts and its menu is drawn (no wrench), no errors. The scripts declare every word the
    DLL sets (`defer` in base.df and mods/cheats.df, defaults noop / drop / dr-no-rare-reset /
    dr-no-*-picker), so with no DLL those defaults run. Nothing in JS fires: the modules wait for the DLL
    (afterRareInit, or a `*-native` marker word it defines), so the log lacks the recruit / rare / cheat / QA
    "in JS" lines. Used with no feature file: dr-recruit-starting! (game-start / game-load),
    dr-clear-rare-rewards (ztown-npc), dr-rare-refresh (perkdef); the rest only from feature files.
    That copy still had three feature files (cheats, rare-recruitment, rare-rewards): with no DLL their
    switches stay 1 and `.drmod`'s flags stay 0x3ff (main-menu's title scene came up; rare-collection.js
    read 6 rares, rightly for rare-rewards on).
  - Done (`frida/src/modules/no-dll.js`): when the install has no dr_rare_unlocks.dll, native.js's boot
    hook (right after the game's boot function, where `.drmod` calls dr_rare_init) runs it each VM boot:
    every dr-feature-* switch back to 0 and the flags at 0xa60080 to 0 (the features' handlers need the
    DLL: their files are left off, logged once), the marker dr-rare-refresh-native defined, then at once
    rare-collection.js / recruit.js / rare-words.js / cheat-words.js wired (their no-DLL branches),
    qa-words.js's withoutDll (the 3 words, the QA-file ones with DRTC_RARE_QA_FILE, the QA file on the
    first boot), and the "Collection ready" log line. With the DLL it does nothing.
    Scratch copy, A/B with no feature files, title then a run: the logs give the same counts (0 rares, 32
    perks, 33 traits, 5 of 5 cheat words, 3 QA words) and the screens match, but for the wrench button.
    With feature files and no DLL: the stock title, features off, no errors.
  - The stock exe (no .drmod, e.g. DeathRoadToCanada_frida): no-dll.js does nothing (0xa60080 isn't
    mapped there; first try wrote it and faulted).
  - Can `.drmod` go too? (2026-12-08, stock prog.exe vs the pack's, section by section): only .text
    differs, 364 runs (1293 bytes): 42 jumps into the dispatch stubs, 32 jumps / calls into `.drmod`'s own
    code (0xa618b0..0xa62430 and 0xab0a40..0xab3560, e.g. 0x4901a6 -> 0xab0c60 the dr_rare_init call),
    256 instructions repointed from the game's arrays to bigger ones in `.drmod` (0x962844.. ->
    0xa61474.., 0x871540 -> 0xa62470, 0x876340 -> 0xa89470, ...), 34 constants (`cmp x, 4` -> 8 and 3 -> 7, likely
    the party limit, record sizes 0x4e08 -> 0x27008, 0x9c10 -> 0x4e010, 0x140 -> 0x280). `.drmod` is 0x53572
    bytes but only 7652 non-zero: initial data at 0xa61000..0xa62fff, code at 0xab0000..0xab3572; the
    rest is the zeroed bigger arrays. So it is the feature pack's exe side (likely the bigger party), not just the DLL's
    loader: removing it means JS doing the same to the stock exe at spawn (reserve 0xa60000, write the
    364 patches, the 32 hooked pieces of code and the initial data).
- 47, part 1 (owner, 2026-12-08: the JS patches the stock exe at spawn): `frida/src/drmod.js`, run by
  index.js before the host installs anything. With DRTC_TEST_DRMOD_FROM=<a copy of the pack's exe> and no
  `.drmod` mapped, it reads that exe, takes its section and the .text runs that differ from the running
  exe (refused if the sizes differ, `.drmod` isn't at 0xa60000 or more than 4096 bytes differ), puts the
  section at 0xa60000 and writes the runs. 0xa60000 is taken in the stock exe's process: Windows puts the
  main thread's stack (2 MB reserve, the exe's SizeOfStackReserve) right after the image, which ends there
  (the pack's longer image pushes it on). The stack grows down from 0xc60000, so its lowest 0x54000 bytes
  are committed for `.drmod` and the thread's stack floor (32-bit TEB +0xe0c, DeallocationStack, found by
  its value) raised to 0xab4000: a stack 1.7 MB deep overflows as usual instead of running into it.
  `node tests/drmod.test.js`: 14 checks. Scratch copy (the pack's scripts, DLL, three feature files),
  title then a run: the stock exe + this and the pack's exe give the same log lines and screens (the
  rare-rewards / cheats slots in JS, Mod tab, wrench); stock exe + this + no DLL: as the pack's exe with
  no DLL. (One no-DLL run stood at Multiplayer Settings at 42 s; the rerun didn't: likely the desk's
  mouse over the window.) Next: the bytes from JS instead of the pack's exe (the dispatch stubs, the 32
  hooked pieces, the initial data, the bigger arrays anywhere), piece by piece, compared with these.

**2026-12-04: Frida host, step 1 (`frida/`, see frida/README.md).** JavaScript now drives dr_online.dll
instead of the feature pack's closed bridge: new exports `drt_claim_host/start/tick/key/stop/status`;
after `drt_claim_host` the old `dr_online_*` (still looked up by the bridge) do nothing. Not a protocol
change. How the bridge calls us (found with Frida on a running drtc-game.exe):
- drtc-game.exe = stock prog.exe layout (same sections and addresses) + 374 small in-place patches
  (5-10 byte jumps) + a `.drmod` section (VA 0xa60000, 0x53572 bytes). Jumps go through a pointer table
  at 0xab04a0.. into dr_rare_unlocks.dll; e.g. 0x404010 -> jmp [0xab04ec] -> dr_rare_unlocks+0x9940.
- per frame: the main loop calls 0x404010 at 0x404f89 (after bumping 0x530320/0x530360); the bridge's
  handler calls dr_online_tick from there (dr_rare_unlocks+0xa370).
- start: after the bridge's "Collection ready" log, only if DRTC_ONLINE_FINGERPRINT is set:
  `dr_online_start(<exe folder>, %APPDATA%\.madgarden\DR2C, 1)`; stop is registered with atexit.
- key: the bridge's event handler passes the SDL_Event to dr_online_key; nonzero = consumed. JS does
  the same by replacing SDL2!SDL_PollEvent.
Tested in a test copy: core started from JS on the first frame, "Steam ready", update check ran.
**Step 2 the same day: the update check is JS** (frida/src/modules/update.js; C++ seam: update::js_owned,
drt_update_claim/state, drt_on_bind/set_status/log/config_dir). Tested in DeathRoadToCanada_frida (a stock
copy with the mod installed): found v1.3.4, title shows the version and NEW UPDATE. Lesson: a
NativeCallback C++ keeps must stay referenced from JS, or the GC frees it and the game crashes at the next
call (first try crashed at start: drt_on_bind's callback). VM API used from JS: 0x4242a0 define word,
0x48fb60 evaluate, 0x4252c0 find, 0x424b80 push string (VM 0xa3fb20).
**Step 3: the bench runs under Frida** (`tests/two_copies.ps1 -Frida <repo>\frida`, Windows PowerShell
only). Bench folder on the owner's PC: <bench> (ModdedGame = clean stock copy). Fake
Steam now builds with Zig (tests/fake_steam/build.sh; llvm-mingw no longer needed); lld writes .def
forwarders as "_steam_api_real.X" (game exits 0xC0000135), fix_forwarders.py rewrites them. Tested: two
copies under Frida, lobby + invite + join, a started run with the guest drawing the host's world, no crash.
**Step 4: friend codes are JS** (frida/src/modules/invite-code.js; C++ seam: invite_code::js_owned,
drt_invite_claim / drt_invite_join / drt_lobby; test switch DRTC_TEST_CLIPBOARD=<file>). Bench under
Frida: join with a code works, a wrong code is refused, overlay / copy / refresh answer. Bug found on the
way: Frida's readCString(n) reads n bytes past the NUL (the secret read back as "Y892RN" + garbage, so
nobody was admitted).
**Step 5: ready up is JS** (frida/src/modules/ready-up.js; C++ seam: ready::js_owned, drt_ready_claim,
drt_seats, drt_send_host / drt_broadcast (type and size checked), drt_start_selected_run). Matches
ready_up.h on a 28-step scenario; bench under Frida: both READY UP, countdown on both screens, the host
starts after 5 s.
**Step 6: the vote art draws from JS** (frida/src/modules/vote-art.js; C++ seam: paint::js_owned,
dice::js_owned, drt_vote_art_claim, drt_draw_squares). Bit-identical to vote_paint.h / vote_dice.h on
128,330 squares (Math.fround at every float step). The dev runner now uses Frida's V8 runtime: QuickJS
drew the d20 blessing at 11-34 FPS, V8 at 59-60; a production Gadget needs "runtime": "v8".
**Step 7a: the vote's host decisions are JS** (frida/src/modules/vote-flow.js; C++ seam:
eventvote::js_owned, drt_vote_claim, drt_vote_host (pointers to ballot / pending_choice / sequence /
resolving), drt_living_seats, drt_dice_start / drt_dice_rolling, drt_vote_marks_landing,
drt_vote_resolve). Same answers as vote.h on 20,000 ballots + 5,000 roll-offs; bench: tied event votes
rolled off by JS and applied, the run goes on (3/4; the 4th looped on the hint page because the guest's
test vote for "Read another Hint" beat the host's autoplay, a race between test switches).
**Step 7b: the rest of the vote flow is JS** (open_host, the guest's receiving / display / picks, marks;
C++ seam: drt_vote_claim_more, drt_vote_guest, drt_vote_members / settings / clear_prompt /
load_paint / modal / settings_page, drt_local_slot). Packets and guest answers identical to the C++
pieces extracted from vote_game.h (400 events, 300 damaged sequences). DRTC_TEST_GUEST_VOTE now picks
HIT THE ROAD on the opening hint page (the owner's rule: the first choice is the left one).
**Step 7c: the lobby rules are JS** (frida/src/modules/lobby-rules.js; C++ seam: drt_rules_claim,
drt_peer_ready / drt_peer_rules / drt_send_peer / drt_close_peer, drt_vote_local_menu). Same answers as
the extracted C++ on 6,000 cases; bench: the host's Host choice / 20 s reaches the guest's settings page and
the run follows it. DRTC_TEST_GUEST_VOTE no longer votes in Host mode (it got the guest dropped).
**Step 8: the title layout is JS** (frida/src/modules/title-layout.js; C++ seam: title_layout() calls
js_title_layout, drt_title_claim / drt_title_refs / drt_title_layout_native / drt_ready_label /
drt_update_available / drt_seat_id / drt_kick). DRT_CHECK_TITLE=1 compares native and JS layouts every
frame: identical apart from NEW UPDATE's clock-dependent pulse. DRTC_TEST_KICK=ms tests KICK (works).
host.js: a module's tick failing now disables only that module (a test bug had turned online off).
**Step 9: the run's UI is JS** (frida/src/modules/run-ui.js; C++ seam: js_run in run_ui.h, drt_run_claim /
drt_run_state / drt_vote_showing / drt_leave / drt_mission_* / drt_reset_run_navigation /
drt_vote_close_host / drt_restart_run / drt_dismiss_local_panel). Bench: 3 restart cycles in 150 s.
**Bug fixed (C++): RESTART RUN stopped at the game's New Game screen** (restart_start_at was never set, so
"cyoa{ start-the-actual-game-here }" 0.8 s later never ran; seen on the C++ path too). Set in party_frame
right after enter_run_native.
**Step 10a: the mission panel's rules are JS** (frida/src/modules/mission-panel.js; C++ seam: js in
mission::panel (receive / command / page_layout), drt_panel, drt_panel_sample / advance / guest_out /
project, drt_field_npc, drt_crew_body, drt_car_menu_pick, drt_in_mission, drt_peer_has_view /
mission_epoch / clear_input). Same answers as the extracted C++ on 60,000 cases; bench: a guest's gear swap
request is granted by the host's JS ("swapped"). DRTC_TEST_PANEL=ms (guest) tests it.
**Step 10b: the whole mission panel is JS** (frida/src/modules/mission-panel-rest.js; C++: every panel
function forwards to js.* when set, drt_panel_claim_more (16 callbacks), drt_panel_more, drt_apply_crew_look,
drt_publish_crew, drt_wrap_host_layouts, drt_follow_seat, drt_player_name, drt_peer_connected, and
drt_panel_sample_native / drt_panel_project_native for DRT_CHECK_PANEL=1, which compares native and JS
sample (host) and projection (guest) in the game: identical).
**Seen, not fixed (also on the C++ path):** pressing RESTART RUN also runs the invite screen's COPY and
REFRESH FRIEND CODE (ops 71 and 72) once each, so codes handed out before a restart stop working.
**Step 11: all the UI is JS** (frida/src/modules/vote-ui.js, text-size.js; C++: vote_tick / vote_reset /
clear_prompt / close_host forward to JS (drt_vote_claim_ui), text_size load / options / menu_button_gaps
forward (drt_text_claim; menu_button_gaps_native kept), drt_dice_state / dice_draw / vote_particles /
paint_tag / draw_sprite / dialogue_seat / text_level / text_options_native / menu_gaps_native /
menu_slider_native). DRT_CHECK_MENU=1: gaps and the Options slider identical to native. Bench: locks,
marks, dice, restart, kick. src/online/lobby_ui.h holds a non-UTF-8 byte (0x92 in a comment): edit it
byte-preserving (latin-1), not as UTF-8.
Left native: the core (networking, mission sync, world mirror, the syncs, progression, title checks...).
**Step 12: sound and light syncs are JS** (frida/src/modules/sync.js; C++: sound:: / light:: tick, receive,
reset forward to js (drt_sync_claim), drt_sync gives the counters and light::received / have; apply and
tile stay native). Bench: sounds 639 sent / 1,281 received / 639 played; guest view lit. DRT_PROFILE=1
(host.js) logs the online work per frame: 0.15-0.9 ms average in a location.
**Seen, not new (C++ path too):** a guest whose survivor dies while the host lives first sees the road /
title screen with SPECTATING over it (PAUSE ROAD, ROAD ROSTER), not the host's world.
**Step 13: characters and the cosmetics catalog are JS** (frida/src/modules/characters.js, from
party_game.h engine_valid / describe / apply_character, content.h, party.h; C++: js_character forward,
drt_character_claim, drt_characters gives rare_events / weapon_limit / game_mode / resolve_appearance /
restore_rare). The catalog loads in the module's constructor: the core checks characters during its
self-test at bind, before begin(). apply keeps C++'s order (rare event / restore_rare natively first, then
the fields). Parity vs the extracted C++: 12,000 describe / apply cases, 0 differ. Bench: catalog loaded on
both copies, lobby portraits, run started with 2/2 in the car, 0.24-0.73 ms a frame average.
**Step 14: the lobby's script words answer from JS** (frida/src/modules/party-words.js, from party_game.h
party_number / party_label; C++: both split into party_number_native / party_label_native, the words still
pop and push and make labels plain; drt_party_claim, drt_party_number_native / label_native, drt_persona,
drt_party gives the seats, selected / draft seat, mode_start_at, progress_baseline, self_id). JS answers the
seat questions, lobby flags, game modes (list, names, pick, op 56 start menu), cloud setting, guest rules,
guest leave, the invite-screen guard, award counters; everything else calls the native word. Parity:
27,576 cases (seat rules, mode names) vs extracted C++, 0 differ. DRT_CHECK_PARTY=<frames>
asks JS and native the same 356 side-effect-free questions: 0 differ in the lobby, after ready-up and on
the start screens (both copies). Bench: mode pick in a lobby ("Ready up to start"), solo pick + op 56 open
the game's New Game screen.
**Step 15: the picker and the run's setup are JS** (frida/src/modules/picker.js, from party_game.h roll,
select_character, freeze_party, prepare / restore_run_setup, has_run_draft, starting_slot,
create_starting_character and ops 2-4, 8, 9, 12-14, 21, 26, 27; C++: those functions forward to js_pick
(drt_pick_claim), drt_pick gives run_setup with field offsets, edit_pending / edit_source; helpers
drt_push_roster, drt_joinable, drt_mission_character, drt_may_copy_pick, *_native for the check).
DRT_CHECK_PARTY also compares has_run_draft / starting_slot with the native copies: 0 differ. Bench: host
rolls ALFREDO, guest's pick (BERNARDA) goes to the host and back in the roster, a bot (ELIANNA) in seat 3,
the run starts 3/3 in the car; 0.27-1.1 ms a frame. Still native in party_game.h: the rare library
(ops 5/6, rare_library.h), Steam friends and invites (16, 17, 24, pump_invite), REMOVE BOT / toggle_bot,
the cards' drawing and party_frame.
**Step 16: the title's lobby frame, the cards and bots are JS** (frida/src/modules/lobby-frame.js, from
party_game.h card / draw_head / toggle_bot / party_frame and op 57; C++: card, toggle_bot, party_frame
forward to js_frame (drt_frame_claim; the buttons keep the native card pointer, so the layout finds them),
drt_frame gives picker_pending, restart_* , left_title, the portrait check flags; drt_qa_town_check,
drt_title_check, drt_title_layout, drt_lobby_tag stay native calls; the labels' native refresh split out
as drt_title_labels_native for the check). Labels: 20,000 cases vs extracted C++, 0 differ; in the game
DRT_CHECK_PARTY compares the JS labels with the native refresh: 43 checks, 0 differ. Bench: portraits
drawn, bots added by card click and removed by REMOVE BOT, guest pick, run 3/3; with
DRTC_TEST_KILL_GUEST / KILL_HOST / RESTART three full restart cycles in 150 s (end of run back at the
title, "Restarting the run." 1.5 s later, a new run), no failures.
Left native in party_game.h: the rare library ops (5/6), Steam friends / invites (16, 17, 24,
pump_invite / register_invites), the QA words.
**Step 17: progression.h is JS** (frida/src/modules/progression.js; C++: preview_busy / clear_preview /
preview_join / preview_tick / preview_matches / finish_join / publish_shop / progression_tick /
shared_progress / progress_action / warning_label forward to js_progress (drt_progress_claim); helpers
drt_progress (mission character / epoch / active, VersionText, pack fingerprint), drt_start_join (the
Steam JoinLobby + pending_call part), drt_show_invite_status, drt_receive_rare). party-words.js sends ops
>= 35 and label 6 straight to it. Shop codec: 40,000 cases vs extracted C++, 0 differ. Bench: host raises
perk-healthcare to 5 before its lobby; the guest "Checking lobby upgrades", gets the warning, dr-consent,
"Upgrades: merging the host's higher levels (0:1->5)" (new log line), joins. In a run the host reads the
29 counters twice a second; a kill delta and an achievement (op 42) reached the guest (sent 2 /
received 2). Not on the bench: the rare reward when a survivor leaves with a rare (extract_survivor,
op 39), run end ops 47-50 (same code shape; ReturnLobby was tested through run-ui in step 9).
**Step 18: QA tests under Frida; title_check.h stays native.** Launch Online.ps1 -SmokeTest/-TitleTest
-Frida <dir> (runner pid file; launcher stops game and runner). Bug found: JS started the core on the
first frame, after the bridge's QA script ran ("dr-qa-seats not found"); host.js now starts it in the
bridge's dr_online_start call (Interceptor.attach; first frame only as fallback). On the installed _frida
copy native and Frida stop at the same feature-pack checks (Vehicle capacities / rare portrait, 0 rares);
without the vehicle and rare lines both pass to "Eight aboard bus" (picker, custom save/load, awards, stack
balance, four starting survivors). title_check.h is only reachable inside that title test, which can't
pass here: left native. To install a new DLL in the _frida copy: put it in Online Mod\overlay, update
overlay-manifest.json's hash, run Setup Online.ps1 (detach, verify, reinstall); a DLL copied straight in
fails the receipt check ("Installed game content changed").
**Step 19: crew_game.h is JS** (frida/src/modules/crew.js: read_crew / publish_crew / receive_crew;
crew_body stays native. C++: forwards to mission::js_crew (drt_crew_claim); drt_crew gives next_crew,
road_names_dirty and CrewEntry's size / offsets (204 bytes; look 13, stats 161, weapons 174, stacks 180,
carried 186); drt_peer_last_crew, drt_read_crew_native (for the check), drt_pet_valid). Guest check vs
extracted receive_crew: 30,000 entries, 0 differ. DRT_CHECK_CREW=<frames> (host) compares each slot's JS
and native read: 16 checks, 0 differ (3 filled slots in a run). Bench: 12 slots sent, 12 received; the
panel test (DRTC_TEST_PANEL) swaps with the host as before. New switch DRT_NATIVE_MODULES=<names> (host.js)
leaves modules out (not even made) so the core keeps its native code: A/B for leaf modules; the panel
test passes both ways.
**Step 20: rare_library.h is JS** (frida/src/modules/rare-library.js: may_copy_pick, library_size,
library_character, and party_game.h receive_rare; the online-rares-v1.dat file read / written in JS under
the same named mutex, temp file + MoveFileEx). C++: forwards to js_rare (drt_rare_claim); the native ones
stay as *_native (drt_library_size_native, drt_library_character_native, drt_may_copy_pick_native) for
DRT_CHECK_RARE=<frames>. PartyWords answers library ops 5 / 6 and label 3 itself. Parity vs
rare_library.h compiled as is: 4,000 generated files + collections, 49,833 answers, 0 differ. Bench:
DRTC_TEST_RARE_SAVE=<n> (TEST ONLY) saves test rares through JS (a duplicate not added: 2 entries, 422
bytes); the native reader takes JS's file (library 2, 0 differ); picking library entry 1 into seat 0
works (may copy: true both ways); ~1 ms a frame online work.
**Step 21: the host's mission send is JS** (frida/src/modules/mission-send.js; mission_game.h collect /
publish / end_view and the Appearance / Resident looks; the rest of mission_game.h stays native: entering /
leaving, the guest's receive / input / car menu, the hooks, drawing). C++: mission_tick calls js_send.send
after its 100 ms check (drt_mission_send_claim); publish's frame / tile building split out as frame_native
(publish uses it, unchanged behaviour); collect(false) skips the Resident sends; exports drt_mission (state
+ wire sizes), drt_mission_peer (has_view, mission_epoch), drt_mission_collect_native,
drt_mission_frame_native. JS reads the thing pool in one read and each tile row in one read: 0x47d730 is
arithmetic (room record 0x86dbc0 + room*0x34: tiles +4, width +8, height +0xc; tile 0x110 bytes), no
native call per tile. Node: 26 wire offsets + 200,000 coordinates vs C++, 0 differ. Bench (a location,
autoplay): DRT_CHECK_MISSION=180 compares actors + each seat's frame and 63 rows with native: every check
0 differ (41-45 actors, 4 views, 3,148 tile layers); 63 rows on the keyframe then only changes; the
guest draws the location and its own car menu from them. ~0.7 ms a send (10 a second); online work
~0.9 ms a frame (with the check) vs ~0.65 with DRT_NATIVE_MODULES=MissionSend.
**Step 22: mission_receive and seat_tick are JS** (frida/src/modules/mission-receive.js). The host takes a
guest's MissionInput (checked, then a switch / weapon step / kept input), sends LivingSeats when they
change, reads the roster and sends it between locations; the guest takes LivingSeats, Resident,
Appearance, CrewEntry, MissionEnd and the frame / tile rows / actors. The replica (mission_wire.h Receiver)
stays native, as do its checks: JS calls drt_replica(op, body) / drt_replica_header. Panel packets go to
drt_panel_receive. New exports: drt_mission_receive_claim, drt_mission_more, drt_replica*,
drt_refresh_road_roster, drt_mission_cycle_survivor / _weapon, drt_alive_on_team, drt_mission_read_team /
_assign_living, drt_panel_state, drt_input_features, drt_peer_set_input, drt_peer_last_living,
drt_valid_input, drt_receive_crew. Node: 300,000 inputs (26,522 valid) vs valid_input, read / written
back, 11 type ids: 0 differ. Bench (location, guest walking and swinging, DRTC_TEST_KILL_GUEST=25000): the
guest took 63 rows + frames + actors + looks + NPC looks + the end, 0 refused; the host applied the
guest's inputs; after the kill LivingSeats went out and the guest watched the host's survivor, then the
leave vote; host online work 0.3-0.5 ms a frame.
**Step 23: mission_tick is JS** (frida/src/modules/mission-tick.js): the weapon wheel / mouse buttons, the
host entering (new epoch, reconcile_team) and leaving a location (each guest's view ended, the panel reset),
the panel / world mirror calls, the vehicle log, the test switches (KILL_GUEST / KILL_HOST / SAY /
CAR_PICK / GUEST_WALK / GUEST_MELEE), the 100 ms send; the guest's state switch, controls every 16 ms and
its own car menu (written into the native car_menu the drawing reads; labels are JS strings kept alive).
C++: mission_tick forwards (drt_mission_tick_claim); the send split out as mission_send_native (drt_mission_send:
JS's or native); exports drt_mouse(op), drt_mission_control, drt_cycle_weapon_actor, drt_panel_op(op),
drt_world_host, drt_world_guest_things, drt_reconcile_team, drt_pointer_angle, drt_replica_hero,
drt_mission_end_view, drt_mission_tick_state (car_menu layout, mission_car, follow_skips, guest_state).
Fixed on the way: a guest's packets go through sendHost (drt_send_peer is the host's only: the first run
left the lobby on the first input). Node: 512 car menus + 200,000 floats (car speed check, stick) vs C++,
0 differ. Bench: the guest's car menu picked GET OUT ("P2 car menu: car-get-out", "P2 left the vehicle"),
the guest walked and swung (~38 inputs a second applied), DRT_CHECK_MISSION 14 checks 0 differ (136
actors); with KILL_GUEST the living seats changed and the guest watched. Online work: host ~1.2 ms a frame
(with the check, 136 actors), guest ~0.55 ms.
**Step 24: world_mirror.h measured, kept native.** A Frida script attached to the host in a location
(V8) timed the mirror's work on the real tables: reading things + characters + tiles (40x20 map, ~220k
words) 0.15 ms, a word-by-word diff of them 0.64 ms (~3 ns a word), the particle ring scan 0.09 ms. The
host diffs every unit 30 times a second and a map can be 65,535 tiles (4.4M words): up to ~13 ms a send in
JS, against well under 1 ms native; a native diff per unit would be thousands of calls a send; the guest
copies whole tables on each update and moves every thing each frame. So it stays native, like the per-actor
hooks and light::apply. (Measuring script: attach, read the tables 30 times 33 ms apart, diff; not kept.)
Next: the rest of the core (order in frida/README.md).
**Step 25: production loading, no dev runner** (the owner chose it 2026-12-06). dr_online.dll loads a Frida
Gadget from its own folder at the bridge's first dr_online_start: `drt-gadget.dll` (frida-gadget-17.15.0-
windows-x86.dll renamed, not in Git) + `drt-gadget.config` (script `drt-online.js` = frida/dist/index.js,
runtime v8). Handshake: the core sets drt_gadget_pending() while LoadLibraryW runs; host.js sees it and hands
over a start callback (drt_set_js_start) instead of hooking the bridge; the core waits up to 10 s, then calls
it on the main thread. No Gadget / it fails / the script throws: the core logs why and runs natively (tested:
a throwing script -> "did not start within 10 s; native online code runs"). spawn.py sets DRT_NO_GADGET.
The exe is unchanged (no import patch: dr2c-mod-loader's patch-pc-gadget-import has loader-lock trouble).
save_dir is set before the Gadget so its line reaches online.log. Packaging: `tools/package.py <version>
--frida <gadget.dll>` adds the three files to the overlay and the manifest; Sync Online.ps1 copies them into
the game (GameCache and the in-place install, both via the -Runtime inventory). Bench: `two_copies.ps1 -Gadget
<gadget.dll>` (without it the files are removed). Tested: bench, two copies, "script ready in 62 ms", all 22
JS modules, 2,921 mission checks 0 differ; DeathRoadToCanada_frida installed with Setup Online.ps1 from the
package and launched the Steam way (prog.exe = steam entry): Gadget in 63 ms, real Steam ready. Release
size: the Gadget adds ~19.8 MB. Not yet: a real two-PC game on this build.

**2026-11-30 evening: v1.0.0 RELEASED** (github.com/SicksSens3/death-road-together/releases/tag/v1.0.0):
Online-Mod.zip, install.ps1, Install-Death-Road-Together.cmd (the one download: it fetches install.ps1 from
the newest release). Tested against real GitHub: the .cmd alone installed 1.0.0 on the owner's PC
(checksum OK, setup verified); an older copy saw v1.0.0 and showed the pulsing NEW UPDATE button.
Next releases: bump the version in `tools/package.py <version>`, `gh release create vX.Y.Z` with the same
three files (asset names without spaces). Owner's PC is on 1.0.0.
**1.1.0 released 2026-11-30** (protocol 20: guests draw the host's real world, particles, labels, clock,
faster controls; zip sha256 64d966ff...; test-installed into install_test first). Owner's PC: still 1.0.0
(NEW UPDATE will offer 1.1.0).
**1.2.0 released 2026-11-30** (protocol 21: per-player car menu, personal leaving, get in with use, guests
see the host's camera in the car, RESTART RUN, smoothing, clock; zip sha256 6b9deb06...; test-installed into
install_test first). Owner's PC: 1.0.0 (NEW UPDATE offers 1.2.0).
**1.3.0 released 2026-12-01** (protocol 22: moki's complete particle frames, version label, bots in buddy
seats, GAME MODE, ready-up starts (the host then confirms the game's own New Game / slot / START: a scripted
start, cyoa{ start-the-actual-game-here }, made the invite screen's buttons fire every half second), the bot
seat fix for guests). Not yet verified: the picked mode preselected on the setup screen, bots fighting in a
location, a guest's GET OUT from their car menu. The update check now logs why it found nothing (a release
is briefly incomplete right after publishing).

Guest view, round 2 (after 1.0.0, on main, not released yet):
- (particles / blood on guests, protocol 19, are already in 1.0.0)
- white blob = an NPC inside the car: things inside vehicles / invisible / unseen aren't streamed any more
  (players' survivors always are); NPC looks are resent every 3 s; a look not yet known isn't drawn.
- Still open on the guest's view: a lamp's light glow drawn as a solid grey circle; the EXIT sign; some
  items (a blue pickup) missing; dead zombies' poses (unconfirmed). Probes: DRTC_TEST_THINGS=1 (host: things
  near P1 with type/sprite/itemtype/action icons), DRTC_TEST_NEAR_LOG=1 (guest: streamed actors near its
  survivor), DRTC_TEST_PARTICLES=1. Locations are random per run, so a probe run may not show the case.

**2026-11-30 (afternoon), done and tested on the bench (screenshots shown to the owner):**
- Inviting: INVITE FRIENDS -> INVITE (Steam overlay; friends who join a private lobby are admitted),
  COPY FRIEND CODE / REFRESH FRIEND CODE (DRT-<lobby base36>-<secret>; the joiner's secret goes in its lobby
  member data "drt-code", the host admits matching members; the lobby becomes Invisible = joinable by ID),
  JOIN WITH FRIEND CODE (JOIN A FRIEND, multiplayer settings). src/online/invite_code.h; party actions 70-73.
- Each lobby card shows its player's vote tag; faded until READY UP (4th button in the lobby row) makes it
  solid. Everyone ready (2+): 5 s countdown on every screen, then the host's game goes on as START GAME
  (enter_run). src/online/ready_up.h, protocol 18 (ReadyUp guest->host, ReadyState host->guests).
- NEW UPDATE: its own pulsing (blue<->gold) button in the title's bottom-right corner, in no menu.
- install.ps1 / "Install Death Road Together.cmd": one-click install and update (tested: old -> new, update).
- Next: guest blood/decals (particles, notes below), item labels and the EXIT sign on the guest's view;
  then the two-PC test; then the first release (the installer needs one).

**2026-11-30: the guest draws the host's real world (protocol 20, src/online/world_mirror.h).** The host
sends its THING table (0x9632e0), characters ([0x4d1424]) and maps/tiles (0x86dbc0) as word diffs
(Type::World, reliable, 12 KB per 50 ms budget, a cursor carries on; pauses while >48 KB is queued). The
guest keeps copies, writes them into its own game when changed, and calls the game's own world draw
(0x44bc20) with the current map (0x9d6294) and camera (0xa10340/44) on its own survivor. Script handler
fields are cleared, map tileset pointers must be in the game image, unknown thing kinds dropped, invalid
looks blanked. Bench: the guest's screen matches the host's (EXIT sign, items, bodies, blood, cars,
lighting) outside and inside; ~116 KB/s. DRTC_TEST_NO_WORLD=1 goes back to the old sketch renderer.
Particles (same module, TagParticle): the host sends each new ring slot once (slot key = index + frame
made); the guest copies it into its own ring and runs the game's particle update (0x41f140) each frame.
Handlers: +0xd4 / +0xd8 only from the game's own list (every address the code stores there), +0xb4/+0xd0
must be 0. Floating text is a particle (draw 0x44a520) pointing into the text ring 0x7ccd80 (8 KB,
0x44e030), mirrored as TagText before the particles. Bench: blood bursts and hit splashes match
pixel for pixel; ~60 particles/s (2000/s in rain), none dropped. Speech text confirmed (same words, same
place). A survivor inside a vehicle: its own map byte goes stale, so the guest's camera and room come from
the vehicle (.inside_id). DRTC_TEST_SAY=text: the host's survivor says it every 4 s (tests).
Round 3 fixes: particles that die on the host die on the guest too (TagKill); one born and gone
within a send (a label redrawn every frame, like "2 / 2 INSIDE CAR") still goes but lives 3 frames
there, so copies don't pile up into a smear; each thing's current label (+0x88) is the guest's own (the
last label it got for that thing), so older labels don't kill newer ones; the screen fade counters
(0x9d629c, 0x9d62a4) go along (TagFade); a guest on the road sees the road (lobby, PAUSE ROAD, ROAD
ROSTER, LEAVE LOBBY), not the main menu or NEW UPDATE. Calling the whole mission draw (0x44c020) on the
guest is wrong: its tail draws the guest's own title buttons. Test logs: DRTC_TEST_TEXT_LOG (guest live
texts), DRTC_TEST_STRING_LOG (host: particles pointing at strings outside the text ring: none seen).
Seen once, not reproduced: a death quip on the host but not the guest.
Bandwidth: was ~125 KB/s, 85 of it tiles: a tile's +0x84..+0xb0 (12 small decaying floats, ~1e-4, an AI
scent/noise field, not drawn) changed on ~1300 tiles/s. Not sent now: 25-40 KB/s a guest (things ~17,
particles 2-12). The host logs a breakdown every 5 s ("world bytes/s", busiest thing/tile words).
The guest's clock: drawn by us like 0x44c020 does (the host's 0x9e20fc time and its two flags go with
TagFade; the clock glyphs: digits -0x6d, A 0xce, P 0xcf, L (leaf) 0xd6, space 0xc1, colon 0xcd/0xc1 by
0x7cba40&0x40; centred at width/2+8, 11; one pass then two additive glow passes at 0.9x and 1.05x).
Identical to the host's on the bench. (Calling all of 0x44c020 as the mission screen draws the guest's
cursor and a selection frame: not used.) "2 / 2 INSIDE CAR" on the guest: clean now (confirmed).
DRTC_TEST_GUEST_WALK=ms walks the guest in a square: its own camera follows it, the exit vote works.
Responsiveness: the guest's controls go every frame (was every 55 ms; the host gives MissionInput its own
allowance, 90/s, apart from the 29/s rate), the world 30 times a second (was 20). Bandwidth then: indoors
~30-45 KB/s; a rainy outdoor stop ~88 KB/s (things 36, rain particles 30, text 4). It wasn't rain: the
cost was floating text, ~210/s (labels the game makes every frame, 120/s, and other text, 90/s). A label
(update 0x446e50) now goes only when its text/colour changes or every 8 frames; one replaced by the
next the same frame needs no kill; on the guest a new label for a thing ends its old one (as the game
does). Next to cut: thing words +0x74/+0x40 (change every frame; counters?).
After 1.1.0 (main): AI navigation fields (+0x1f0..+0x1fc) not sent; the guest's own survivor is the
"followed player" (0x9e20e8[0x9e223c]) while it draws (a try for the exit hint; not yet seen on screen);
DRTC_TEST_KILL_GUEST=ms (host): the guest's survivor's health to 0: the guest then spectates the host's
world correctly (tested). Thing kinds dropped on the guest: none seen (logged if any).
Smoothing (guest): the world comes ~30 times a second, the screen draws 60. Each thing now glides from
where it was shown to the newest update's place over the time between updates (timed by TagFade, one per
send; jumps of 48+ px snap); the camera follows the glided survivor. Measured (3 copies, two walking
guests, one with DRTC_TEST_NO_SMOOTH): the shown position changes on ~196 of 301 frames vs ~104 without,
i.e. every frame the survivor actually moves (it's stuck on walls a third of the time). Costs ~1/30 s.
The followed-player change did NOT bring the red EXIT arrow (rail yard, seen again on the host only).
Guests get out of the car: the game's GET OUT / LET'S BOOGIE menu (car-logic.df car-get-out) acts on
"player" (the host's survivor) only, so the host now runs "<id> #thing .inside_id@ #thing <id> #thing .leave"
when a guest in a vehicle presses any action button (tested: "P2 got out", 1 / 2 INSIDE CAR). In a car
the guest's camera stays on its survivor's own place (as the host's does); only the room is the car's.
Left: as the car drives in, the guest shows the car on black for a moment.
Protocol 21 (main, not released): the car's mini menu (minimenu.df, car-logic.df) is everyone's: a guest
in the car navigates it (up/down) and picks (any action) with player swapped to its survivor ("player" =
the followed-player slot 0x9e20e8[0x9e223c], mission_game.h as_player); helper words dr-car-nav /
dr-car-act guard menucount/menuticks, so nothing happens before the car has stopped (no getting out
early). A guest pressing use within 40 px of the location's car gets in ("mission.vehicle@ cyoa-car" as
that guest). In the car, the guest's camera is the host's camera (0xa10340, now in TagFade, 29 bytes).
The world draw runs as the mission screen (particle layer -1 goes at the camera only then). NOT YET SEEN
in a car location on the bench (two runs were indoor); the owner tests it as the guest.
The arrival fade on the host (black) isn't the guest's: a screen transition (0xa11050/0xa11054,
drawn by 0x44c790 in the main loop), not mirrored yet.
Everyone dead: the host's game-over (0x4d13f0) has RESTART RUN above QUIT TO MAIN MENU (an action button
placed from the QUIT button's geometry: +16/+20 place, +0x20/+0x24 size). RESTART RUN: back to the lobby
(quit-to-title), 1.5 s later enter_run, 0.8 s later "cyoa{ start-the-actual-game-here }" (same save slot,
past New Game / slot). Guests' game-over panel: "Everyone is down. The host can restart the run or end it."
and LEAVE THE PARTY (op 74: only them; they no longer send the whole party back). Tested twice in a row on
the bench (DRTC_TEST_KILL_GUEST / DRTC_TEST_KILL_HOST / DRTC_TEST_RESTART): the new run starts for both and
the guest gets the new world. One dead player spectates (tested before). Bench note: two_copies copies only
the DLL; after changing overlay scripts, sync the test "Online Mod" from target/online/stage (package.py).
Car menu, per player (replaces the shared one): the host keeps the game's own menu; each guest in the car
has its own (drawn at the bottom like the game's: " ITEM "), items as car-menu-setup builds them
(LET'S BOOGIE while arriving / until the guest has been out once, START THE CAR or FLOOR IT!, HONK, GET
OUT), only while |car vel.x| <= 1 (not during the drive-in). A pick goes as MenuCommand CarMenu (target =
word: car-get-out / car-start / car-go / car-honk) and runs on the host as that guest (as_player). Leaving
is personal: tested, the host leaving left the guest in the car ("P1 left the vehicle", no P2 line). The
follower logic (0x4694a0, a follower gets in/out with its leader) is skipped for players' survivors
(follow_car_stub; it never fired for them anyway: 0 skips) so only bots follow. Tested: a guest's pick
runs ("P2 car menu: car-go"). GET OUT by a guest not seen on the bench (five runs without a car stop).
Test switches: DRTC_TEST_CAR_PICK=ms (guest picks GET OUT), host log "Pn is in / left the vehicle".
Small gaps left: the red EXIT arrow (not in 0x44bc20; not 0x475770 = UI dialogs; maybe 0x44bbe0's
struct at 0x7cc320: no, a UI control; not the layer -3 pass 0x44c790 either: a screen transition); a faint figure outside the room drawn on the host only.
Missing on the guest (the HUD layer, 0x44c020 after the world draw): the red EXIT arrow pointing the way
out, "2 / 2 INSIDE CAR", LET'S BOOGIE, the clock.
Next: the guest's HUD; drop the old tile-row stream once this has been on a real
two-PC test; cut bandwidth (send rate, skip far rooms). Bench windows now go on the secondary monitor.

**2026-11-30: the merged online version is the new main.** The old Death Road Together code (Rust proxy
SDL2.dll, lockstep, our host-authoritative rebuild, the old installer and guide) is kept privately in
github.com/SicksSens3/death-road-together-legacy (main = the old main, tag `legacy-final`; it also has the
merge-the online base branch). In this repo the merged project now sits at the root: what the notes below call
`online/src`, `online/tools`, `online/tests` is now `src`, `tools`, `tests`. Note: the root .gitignore is a
whitelist (the online base's): new files must be added to it or they are silently not committed.


## The merge with the online base (branch merge-the online base, started 2026-11-30)

The owner chose to merge, with the online base's OK: his mod is the base, our best parts go into it. His tree is
under `online/` (his LICENSE kept). Build: `online/tools/build_dll.sh` (Zig 0.14.1 in ~/tools, Steamworks
headers rlabrecque/SteamworksSDK@df2baab in ~/tools/steamworks) -> `target/online/dr_online.dll`; it runs
his protocol tests first.

**Tested on the owner's PC (2026-11-30), in test copies only (the online base_test/, fresh profiles):**
- His launcher accepts the owner's game (same prog.exe as his: sha256 aba4ff1b...; one script, UVULA.df, is
  newer in his build and doesn't block it). His DLL builds from source with our toolchain.
- His smoke test: the online parts pass (native callbacks bound, pack ID); it stops at "Vehicle capacities"
  (his vehicle-seats feature). His title test stops at a rare-portrait check (his rare feature). Not online.
- Steam's modern networking on the owner's account: authentication and relay both current (100).
- His title-screen lobby renders (LEADER 1 + BUDDY 2-4, INVITE FRIENDS, OPEN LOBBY).
- The merged package (`target/online/DR2C-Online-merged-test.zip`, version 0.4.29+drt.1) installs through
  his own launcher (manifest hash updated).

**How his works:** host-only simulation; the guest's game has no map loader/AI/RNG and draws what the host
sends for its seat (tile sprite rows around it + actor records), so rooms and cameras are per player.
ISteamNetworkingSockets (relay, authenticated) with fixed, validated records; private lobby; invites grant
access; Steam friends only. Loaded by his patched prog.exe + `r5-bridge.dll` (his feature pack's closed
runtime, copied as dr_rare_unlocks.dll), which calls dr_online_start/tick/key/stop.

**Night of 2026-11-30, summary (the owner was asleep; nothing published, the Steam install untouched):**
- Test bench: 2-4 copies on one PC as fake Steam users; autopilot plays from the title into a location.
- Guest sound and guest lighting (protocols 16-17), the UPDATE button (tested end to end against a local fake release), no
  hairline gaps in the guest's streamed tiles, the d20 tie-break.
- Test package: `target/online/Online-Mod.zip` (0.4.29+drt.1, sha256 fb85b847ae...), installs through
  his launcher. For the two-PC test both players need it (protocol 17).
- To publish (owner's call): a GitHub release on SicksSens3/death-road-together with that zip as
  `Online-Mod.zip`; later builds then reach players through UPDATE.

**Merged so far:**
1. The d20 tie-break: any tie for the most votes -> the host rolls a d20 per tied choice (ties at the top
   reroll), sends VoteRoll (protocol 15, so everyone needs the merged build), everyone sees our dice
   animation on the tied buttons (his sprite pipeline). Tests in tests/protocol_test.cpp.
   `DRTC_TEST_DICE=1` opens his EXTRA menu after 8 s and loops a fake roll-off (for screenshots).

**Test bench (2026-11-30): two to four copies on one PC.** `online/tests/fake_steam` (build.sh) makes a
test-only steam_api.dll: DRTC_FAKE_STEAM=1..4 gives each copy its own fake Steam user; lobbies in shared
memory, invites like Steam's, the modern sockets over local UDP (big buffers: Steam's reliable messages
never drop); all else forwards to the real DLL (steam_api_real.dll). `online/tests/two_copies.ps1`:
fresh profiles, `-SkipTutorial`, `-Autoplay` (the host votes for choice 1 and goes through panels by
itself), `-HostEval "ms:words|..."` (`!road`, `!close`, `!pick N` too), `-Shots` screenshots. Test-only
switches in the DLL: DRTC_TEST_HOST, DRTC_TEST_EVAL, DRTC_TEST_AUTOPLAY, DRTC_TEST_KEEP_FOCUS (a focus
loss pauses the game: side-by-side windows), DRTC_TEST_DICE.
- Results: lobby + invite + upgrade check + join; the trip starts for both; road events and votes show
  on both (the host's paint mark on the guest's screen); both enter the location (screen 0x4d1400).
- Run: `-Seconds 140 -SkipTutorial -Autoplay -HostEval "14000:0 saveslot! cyoa{ start-the-actual-game-here }"`
- Native finds: screen 0x4d14fc = pre-mission gear check (`to-pre-mission`), 0x4d1400 = mission,
  0x4d1344 = event menu, 0x4d14ec = road popups (0x87b164: 0x4b4420 pause, 0x4b4640, 0x4b4530).
- **Guest view gaps seen (his README's "effects parity"), side by side with the host:** no lighting
  (the room's night tint / light cone), no blood or decals, no item labels ("Metal Pipe"), no EXIT sign;
  thin horizontal lines between streamed tile rows; a white dot (a missing sprite?). Actors track.

**Next, in order:**
2. Guest view parity: lighting, decals, labels (the bench shows them side by side).
   - LIGHTING: WORKS (2026-11-30, src/online/light_sync.h, protocol 17 `Light`): the host sends the block
     0x9d62b0..0x9d6360 when it changes (<= 4/s); the guest copies it, puts the light centre (0xa10340/44)
     on its own survivor and lights each streamed tile and prop with the game's 0x44acb0(x, y) (light at a
     point times the draw colour) and 0x449c70 (time-of-day tint). Bench: the guest's room now has the
     host's tone and falloff. Per tile, so the gradient is blockier than the host's (per-vertex later).
     light_mode (0x9d62cc) only marks the special dark events; normal lighting runs at mode 0.
     Debug: DRTC_TEST_LIGHT_LOG=1 logs the guest's light state every 5 s.
   - Decals/blood (next): particles are a ring of 1024 at 0x6e3de0, 0xe8 bytes each (struct 6 fields:
     +0x14 pos, +0x20 vel, +0x2c accel, +0x38 angle, +0x40 scale, +0x60 draw order, +0x70 frames,
     +0x84 colour, +0xc8/+0xcc fades, +0xe4 layer; +0xd4 nonzero = in use); the next index at 0x6e3dd0
     (allocation around 0x41efc0; 0x41ed60 compares draw order). Plan like sound: the host sends each new
     particle's starting state; the guest puts it in its own ring and runs the game's particle update and
     draw inside its replica render (find those functions and the camera globals they use).
   - Lighting findings: scripts set it with light_mode! (0x9d62cc), gloom_lighting! (radius, float
     0x9d62c0), 0x9d62b0 (another float), tint_near!/tint_far! (0x499490/0x4994d0 -> 0x46fd70: stores the
     new RGB and keeps the previous one for a fade), tint_tile_near!/far!, tint_thing_near!/far!; the whole
     block is 0x9d62b0..0x9d6360 (lighting.df: dbright, scarydark, toodark...). The mission renderer reads
     it around 0x449b60-0x44a490 (per tile/thing tint by distance). Plan: the host sends the block (176
     bytes) when it changes; the guest tints each streamed tile/actor by its distance from its own
     survivor the same way (needs the exact formula from 0x449b..).
   - FIXED: hairline gaps between streamed tile rows (fractional scale: each tile now spans exactly from
     its whole-pixel edge to the next, mission_game.h render()).
   - Open: faint grey lines along some building/sidewalk tile edges on the guest only (outdoor maps).
     `DRTC_TEST_SKIP_LAYERS=<bitmask>` skips streamed tile layers on a guest (layer 4 = top overlay,
     e.g. fences); `-Env "2:NAME=value;3:..."` sets variables per copy. Locations are random per run.
   - A 4-player session (-Players 4) on one PC works: all three guests join and enter the location.
3. Two-PC test of the merged build (the owner + Ryan or the online base), both on 0.4.29+drt.1.
4. DONE (2026-11-30): the UPDATE button (src/online/update.h, "Online Mod/Update Online.ps1").
   - At start a background WinHTTP check of GitHub's latest release (SicksSens3/death-road-together):
     needs an asset named `Online-Mod.zip` with GitHub's `digest` (sha256). Newer than
     overlay-manifest.json's "version" (digit groups compared) -> UPDATE in the title's action row
     (outside a lobby). Click -> Update Online.ps1 (hidden PowerShell, leaves the game's job) + SDL_QUIT
     (at the title the game quits at once). The script waits, downloads, checks SHA-256, installs the
     mod files (keeps config/*.ini, Profile, GameCache, backups, install record), reruns Setup Online.ps1
     and starts steam://rungameid/252610. Failures: update.log + a message box.
   - Releases: `python online/tools/package.py <version>` -> target/online/Online-Mod.zip; tag e.g.
     `online-0.4.29-drt.2`. NOT PUBLISHED YET (the owner decides).
   - Tested end to end with a local fake release (DRTC_UPDATE_API=http://127.0.0.1:8765/latest.json,
     DRTC_UPDATE_NO_RESTART=1, test command `!update`): 0.4.29+drt.1 -> drt.2 installed.
   - Lesson: PowerShell started with DETACHED_PROCESS never ran; CREATE_NO_WINDOW works.
5. Guest sound: WORKS (2026-11-30, src/online/sound_sync.h, protocol 16 `Sound`). Voices: array 0x6a8180,
   0xa8 each, count at 0x4d1050; +0 generator (0 = free), +0xc start frame, +0x14 priority, +0x18 = -1
   releases; 0x4090b0(generator, priority) starts one (0x408e10 picks the slot). The host sends each new
   voice (slot, generator, bytes 0x10..0xa8, after the script set them; max 60/s) and each release/end;
   the guest starts it with 0x4090b0 (its own fresh playback state) and releases it with the host's.
   Only the 26 synth generators (0x4aa000-0x4af000, from every 0x4090b0 call site) are accepted.
   Sound counts in the guests' world budget (the ~29/s limiter for other messages disconnected them).
   Bench: host sent 1160, guest played 1159, no disconnect. Not done: volume by the guest's own distance;
   sampled sounds (generators 0x404310, 0x4047d0, 0x446150, 0x4bb300 are left out). Listen in a real test.
   Old notes: effects are synthesized "voices" (fields .voice.pitch/.duty/.vol/.flo/
   .fhi/.q/.k/.ex; struct 3 in docs/re/struct_fields.txt), built by `sfx{ <preset> ... }` in the scripts
   (presets: crunch, zombie, bite, glass, thump, ...); only music uses SDL_mixer. Plan: find the native
   that starts a voice, capture each new voice's parameters on the host, send them, start the same voice
   on the guests (muting the guest's own sim sounds). (His README: guest audio missing, a repeating ring in Zombo Town): the host sends play-sound
   records, the guest plays them and mutes its own.
6. Packaging: his GameCache copy + patched exe + closed bridge, or our SDL2.dll proxy calling his DLL on the
   stock game (no closed parts). Decide with the online base.
Our own lockstep/host-authoritative code (src/) stays as reference.

## The direction now: host-authoritative, like the online base (the owner decided 2026-11-29)

**One PC (the host) runs the real game. The guests' games become screens and controllers:**
- they show the room around their own survivor;
- they send their inputs to the host;
- they keep their own menus and settings.

This is what allows separate rooms and cameras, per-player menus, and no lockstep desyncs. Lockstep (everything below) stays in the repo as the fallback and test harness.

**Plan, in order:**
1. **Read the world on the host: DONE (2026-11-29).**
   - THINGs live at `0x9632e0 + id * 0x304` (ids 1-599; `.id` u16 @0 is nonzero when in use, `.typeid` @2 (1 = a person), `.mapid` @4 = room/map, `.pos` f32 @0x2c).
   - `dump_things = 1` logs them. In a bot run: 77 in use over maps 0-5; the two survivors (#1, #2, type 1) walked across map 0 and then entered map 5 (a building).
   - Below: the original notes for this step.
   - The native struct field table has been extracted into `docs/re/struct_fields.txt` (from the `0x490020(name, offset, type, struct)` calls). THING = struct 1: `.pos` at 0x2c, `.vel` 0x38, `.angle` 0x44, `.spriteid` 0xd8, `.roomid`, `.aim_angle` 0x164, `.hitpoints` 0x254, and so on.
   - To find next: where the THING array lives, and its count (the scripts' `things`, `things-in-xyrad`); then the camera, rooms and the map.
2. **Snapshots: first test PASSED (2026-11-29).** `mirror.rs`: the host sends every thing in use (id, map, pos, vel, angle; 31 bytes each, 40 per UDP packet) every 6 frames; the guest overwrites its own.
   - Test: two local copies, identical until frame 2400, then the guest's bots re-seed (`bot_reseed = 2400:999`). Without snapshots the guest's survivors drifted by 50-300 px. With snapshots they stayed within 1 px of the host's (44,737 updates, 0 missing).
   - Not tested yet: things created or removed on one side only (here both worlds still had the same things); the guest's own AI fighting the snapshots between updates; different maps.
   - Next: send thing creation/removal (full records for new ids; clear ids the host no longer has), then switch off the guest's own simulation of things (AI and spawning).
   - The original note for this step: **Snapshots.** Host to guest at about 10 per second (the online base's rate): the things in the guest's room (id, position, sprite, angle, animation), plus the guest survivor's state.
2b. **The whole thing table, created and removed things included: PASSED (2026-11-29).** `mirror.rs` v2:
   - the host sends all 599 slots as word changes every 2 frames, plus 20 full slots per send in rotation (everything refreshed each second, so lost packets heal); about 35 KB/s;
   - the guest keeps the host's table (the "shadow") and writes it over its own every frame, so its own AI and spawning can't drift;
   - two words are pointers into each game's own memory: `.cyoa` (0x94) and `.events` (0x98) (found by diffing two identical runs' tables). Copying them crashed the guest (the game shows a crash as "DEATH ERROR: RISKY CODE"; it's SIGSEGV). The guest keeps its own (or 0 for a thing it doesn't have);
   - test: the guest's bots re-seeded at frame 2400; table hashes matched at 60 of 60 checks over 60 s, no crash, survivors within 1 px, same picture on both screens;
   - `probe::install_crash_log()` logs any access violation (where, registers, code on the stack); run_test.ps1 now saves each copy's console to `runs/<run>.out`.
   - Still open: the game's other state (event menus, party, inventory, car, the map itself) isn't mirrored; the guest still runs its own sim for a frame between overwrites (things it spawns flash for a frame).
2c. **Guest input: WORKS (2026-11-29).** The guest sends its player's pad (`mirror_me`, default 1 = P2) every frame; the host's input stream uses it for that player instead of anything else (`mirror::input`). Test: 2,037 pads received in 34 s, the host applied the guest's sticks and buttons ~4 frames later; tables still matched at every check.
2d. **Over the session's connection, with a switch: WORKS (2026-11-29).** `mirror = on` with net (UDP or Steam): mirror packets ride the session (net.rs `MIRROR` = 3); the host announces a switch frame with its inputs (a u32 after the entries); from it lockstep stops waiting and the desync check stops, the host's table is copied, the guest's pad plays its player. Test (net = udp, two copies, switch at 2404): 39 of 39 table checks match, survivors at the same spots.
   - Problem seen: the guest's own game still opens event menus from its own sim ("EXITING ZOMBO TOWN"), and the lockstep vote then waits there. Events must come from the host only (step 5).

**The owner's flow (2026-11-29), replaces "lockstep through the menus":**
- everyone starts the game normally; the title screen has our lobby (the online base-style slots, INVITE, and the UPDATE button like the lobby window has); the title's background is interactive (clicking the logo changes car and location; random zombies get run over);
- the host hits play, or invites someone into a slot; each player picks their own character;
- menus are never synced (each player's own); only in-game event votes are shared, shown as tags (no cursors).
- So the guest must load the host's run without lockstep: send the host's starting state (seed, characters) and have the guest start the same run, then mirror. Open question: the map. Find where the level's tiles live and mirror them, or seed the guest's level generation with the host's RNG state at each new location.
2e. **The level (maps and tiles): WORKS (2026-11-29).** `level.rs`. Maps: table at 0x86dbc0 (0x34 each, 8 used; current index 0x86dba4, its address at 0x4d14b0): +0 tileset (static), +4 tiles (heap), +8 w, +0xc h, then tile size 16x16, scale, pixel size. A tile is 0x110 bytes (struct 4), (x, y) at tiles + (y*w + x)*0x110. Pick a map: 0x47d2e0(k) (returns the old index); resize the picked one: 0x47d380(w, h) (frees, allocates, clears). Two identical runs differ only in the +4 pointer (no tile had script handles).
   - The host sends headers every send and tile word changes, plus each map's tiles in full over ~2 s; the guest sizes its maps with the game's own resize and writes the host's tiles every frame. Everything together: ~104 KB/s.
   - Test: the guest's map 0 wrecked on purpose (5x5, cleared) after the switch; 2 s later it was 46x22 again; level hashes matched at every check after that (27 of 29; the two misses are before the rebuild); no crash.
   - Seen: each game shows its own menus (host in its pause screen, guest elsewhere) - good. But the guest's own sim still opens events (it sees the same triggers as the host, with the host's positions), and its picks would act locally (e.g. "go back to the title screen").
   - The owner's start flow: everyone picks or tweaks their own character, readies up; when all are ready a 5 s countdown (game font, middle of the screen) starts the run. Ready-up is the method for everything shared (event votes already are).
3. **Events: WORK (2026-11-29).** The host runs the vote with every player's pad (guests' over the network) and sends it every send ('V': cursors, locks, dice, winner, its picks) plus the open event's content ('E': title, text at 0x9614bc, choice labels at the start of each 0x70 slot at 0x962864). A guest's own event menu never gets its pads; when the host picks, the guest's menu picks the same (logged "picked choice N ... as the host did"). When the guest's game didn't open the event (e.g. the host's player triggered it), the guest draws it itself in the game's layout (title bar, text box, blue buttons in the bottom 41 px) with the spray tags on it. Tests: `vote_force_overlay = 1` (draw ours even over the game's), `dump_after = frames` (pictures after our drawing).
   - Not yet: an event the guest's game opens but the host's doesn't (it waits; logged after 10 s). Party state (food, gas, inventory, characters' stats) isn't mirrored yet: the guest's HUD shows its own.
   - The old plan for this step:  On the guest, its event menu shows but its pick never applies locally: the pick is sent to the host as a vote (vote.rs tags/d20 carry over); the host applies the winner; the guest's menu then takes the host's pick. Hooks: cyoa picked 0x962a44, confirm countdown 0x962a40, cursor 0x962a3c, count 0x96285c, title 0x961460.
4. **Guest mode.**
   - The guest's game stops simulating its world (hold its simulation step, or move its things to the snapshot) and draws the host's world around its own survivor.
   - The guest's own camera follows its survivor (`camera.pos`).
4. **Guest input.** The guest's pad goes to the host, which applies it to that guest's survivor (the fake controller there).
5. **Shared events.** The host's event menu is mirrored on the guest with voting (`vote.rs` carries over), and the menus are local.

**Reuse from lockstep:**
- the Steam lobby and the updater;
- vote visuals (spray tags, the d20, the blessing);
- localpad;
- the fake controllers;
- the input and widget-table findings (0x6ca300);
- the cyoa menu addresses.


## Owner's request (2026-11-29): the lobby inside the game
the online base puts the lobby on the game's own title screen: a row of LEADER 1 / BUDDY 2-4 boxes (name + character portrait, "?" when empty) and INVITE FRIENDS / OPEN LOBBY: OFF buttons, above the normal START GAME / CUSTOM CHARACTERS / UNLOCKS / EXTRA / EXIT menu. Copy it: draw ours on the title screen in the game's style (like the vote tags), clickable, instead of the Win32 lobby window before the game.

## First thing next session: the v0.3.5 real test (the owner + Ryan)

The menus "kinda" worked, but the games were not in sync from the start (different characters, menus, locations). The owner could walk, Ryan could melee, but **both controlled the same character**.
1. **Same character.** With the host as the keyboard player, `f.count = players - 1`, so Ryan became controller 0. The game gives controller 0 to P1 too (P1 = keyboard + first pad). Fix: keep a placeholder fake controller 0 (always neutral) and put Ryan on controller 1, so he's P2.
2. **Desync from the start.** The likely cause is the host's mouse replay on different window sizes (a fraction of the window -> a different pixel -> a different button or hover). Check both logs for the DESYNC frame. Options: replay only keys (drop the mouse), or send mouse clicks as "button i of the current menu" (widget table 0x6ca300) instead of positions.
3. **Then Buddy = Player 2 automatically** (see below).

## Where we stopped (end of 2026-11-29, v0.3.5)

- **v0.3.5: the host plays as the game's own keyboard + mouse player (P1).** Keys and the mouse (as a fraction of the window) travel through the input stream and are replayed on every copy. The key fix: every copy gets one identical "focus gained" event at the start; the game ignores keyboard input until its window has focus, and lockstep hides real focus events. Tested with bots: replayed keys move through the menus, and two copies stayed identical. Real mouse use is untested.
- **Next:** the owner's test results; then own menus part 1 (lobby characters into the CHARMAKE slots via `mod/dr_together.df`, verified to load and run; the installer must add `USES dr_together.df` to boot.df); Buddy = Player 2 automatically.

## Building now: own menus (the owner chose "1 and 2", 2026-11-29)

**1. Character setup in the lobby, per player.** Each player makes their own character (name, perk, trait, look, from their own unlocks), and the host picks the save slot and game mode. At START, the game skips its own character screen.
- **Our script.** `mod/dr_together.df` is the mod's own script. `boot.df` gets `USES dr_together.df` after `USES boot-end.df` (the installer adds it, the uninstaller removes it). Verified on a test copy: it loads, and `$swrite` writes into the save folder, which in co-op is the session folder the mod controls.
- **The game's flow.** `select-boot` -> cyoa menus -> `new-gamestart` (`saveslot!`, then `to-gamestart-setup` = the native character screen) -> `start-the-actual-game-here` (`MAIN_EVENT_NEW main-post-event`) -> `game-start-new` -> `start-game1`, which clones `CHARMAKE_LEADER` / `CHARMAKE_BUDDY` savechars (`#savechar-clone`), `.recruit`s them and applies perk and trait.
- **Plan.**
  1. The DLL writes `drt_session.df` (all characters as savechar data, plus slot and mode) into the session save folder.
  2. Our script loads it (`$load-savefile`), fills the CHARMAKE slots, sets Buddy = Player 2, and replaces `main-event-do-select` to start the run directly.
- **The savechar format** (from a real `custchars.save`): one `save-prop` line per property, `<value> <savechar#> #c .prop!`, e.g. `"Name" 2 #c .name!`, `<seed> 2 #c .seed!` (the look), `"Megabuff" 2 #c .perk!`, `"Warrior" 2 #c .trait!`, then stats (`<v> <stat> 2 #c .stat!`, `.knownstat!`, `.bonus!`), loot and weapons. The custom-character slots go through `slot>savechar#`, and savechar #1 is the one being edited. `char-gen ( chara )` rolls a full random character.
- **Simplest hook (next):**
  1. When `drt_session.df` exists, our script runs `CHARMAKE_LEADER #c char-gen` and `CHARMAKE_BUDDY #c char-gen`, then loads the session file, which overrides name/seed/perk/trait per player.
  2. The game's own character screen then already shows the players' characters, and the host just presses Start (host-only menus).
  3. Still to find: the native per-character "controlled by Player N" field (strings "Controlled by PLAYER.", "PLAYER 2 INPUT").
- **Old note:** the savechar format (`game-save-char.df` `#dumpchar`: `.name .seed .perk .trait` stats, voice, weapons, as `save-prop` lines) and how a CHARMAKE slot is filled.

**2. During the run.** Events are voted on (done). The game's own menus are the host's, with a working mouse (needs replayed input to work: see below). A per-player overlay shows your own character's stats.

## Controls in real play (2026-11-29, open)

The owner (host, P1) couldn't move, only press Enter. Ryan (P2) could move, but only after the Buddy slot was switched from AI to "Player 2" by hand.

Findings:
- **Real key messages work.** Sent to a test copy's window, they're read by `localpad` and land on fake controller 0, and Enter took the copy from the title screen into character creation (pad mode).
- **Keys injected by the mod are ignored.** With the host as the game's keyboard player (`host_keyboard = 1`), the game never reacted to the injected key events, even on the title screen, although they match the layout the game reads (type, repeat at +13, sym at +20). It's off by default; the cause is unknown.
- **The game's key map.** `0x40ba60` turns an SDL key code into the game's key number (Enter 8, Space 9, Esc 11, Backspace 12, arrows 2-5, a-z 47-72). Then `0x403c10` sends the key event to the scripts. `dump_keymap = 1` logs the whole map.
- **Likely cause:** the game's Controls options assign a device to each player ("P1 Controls" ... "P4 Controls", "PLAYER 2 INPUT" at 0x48b83a), and are probably stored in `settings_v5.data` (which the leader now shares). If P1 is set to the keyboard, P1 ignores our fake controller 0.
  - To do: find the P1-P4 device fields and, in co-op, set player k to controller k (fake pad k).
  - To do: set Buddy to "Player 2" (and so on) automatically ("Controlled by PLAYER.", CHARMAKE_BUDDY, native).
- **Possible stuck vote:** "only Enter works" also fits a vote held open. In 0.3.4 there's a hint bar and a 20 s limit. Ryan moving at the same moment suggests a desync, so check both logs.

## Tomorrow (2026-11-30)

**Test with a friend over real Steam (release v0.3.0):**
1. Both install v0.3.0 with `install.ps1`. Check that it finds the game on its own: it says "Death Road to Canada: <folder>" and "Installed.".
2. Both start the game from Steam. The lobby opens.
3. Try all three ways to join: INVITE FRIENDS > SEND INVITE, the friend's Steam list > Join Game, and COPY CODE > JOIN CODE.
4. The leader presses START. Check that both games boot into the same menu.
5. Play for 10+ minutes with real keyboards and controllers: move, fight, events, the car.
6. Afterwards, both send `death_road_together.log`. Look for `DESYNC`, long `waiting for player(s)` lines, and `audio: N underruns`.
7. Check that perks and traits unlocked by the friend can be picked by the leader.
8. **Voting.** At an event, both pick, lock with A, and check the spray tags match on both screens. Try a 1-1 tie (the d20 roll-off) and B to unlock.
9. **The game's menus are host-only.** Save slots and new game: only the leader's controls work there.

**Then build (in this order):**
1. **Fix whatever the friend test finds.**
2. **Voting: version 2 done** (spray tags, the game's colors, events only, host-only menus).
   - Open: map the game's own P1-P4 cursor bubbles. A candidate at 0x7d3d24 (stride 200) was wrong. The bubbles sometimes show at positions that differ from our votes, which could confuse players: consider hiding them during votes, or driving them.
   - The rest of the original plan: **Voting version 1** (`vote.rs`; native menu addresses are in its header). Next:
   - an underline in each player's color under their character's name on the game's character cards (the owner's mockup), which needs the native player-to-character mapping;
   - menus whose choice count doesn't match the buttons shown;
   - the 16:9 layout assumption.

   The owner's design:
   - a colored icon per player on their card;
   - the vote stamps the chosen option in that player's color;
   - ties roll a d20, using lockstep random numbers.

   First map the native cyoa menu in `prog.exe` (choices, cursor, confirm), then draw an overlay.
3. **Split up.** The game keeps one shared camera, and each copy draws its own player's view (see "Split-up findings" below).
4. **In-game co-op menus.** Move the lobby into the game, in the style of the friend's menu.
5. **Personal unlocks, part 2.** Limit perks and traits to the player who unlocked them; custom characters per player.
6. **A full game-state checksum** (today only the RNG word is compared).

## Working (tested)

- **Lockstep core.** It covers:
  - the virtual clock from the first GetTicks call;
  - audio mixed in frame time on the game loop;
  - focus events hidden from the game;
  - real controllers hidden from the game (the mod reads them itself).
- **Input stream.** Input delay, up to 4 players, and record and replay. A 10-minute two-bot soak was identical in both copies.
- **Online over UDP.** Two copies, one player each, stayed identical, also with 25% packet loss. A forced desync is caught by both copies.
- **Steam.** The lobby window (`lobby.rs`) works on a real account. The game boots from the leader's session saves through the `getenv("APPDATA")` hook.
- **Install.** `install.ps1` installs and uninstalls (tested on a scratch copy).

## Not yet tested

- **Two players over Steam.** Needs a friend on a second PC: invite, join code, start, play, check that `DESYNC` never shows in `death_road_together.log`.
- **Real keyboard and controller play.** Only tested idle, against a bot.
- **`install.ps1` auto-detect** on a real Steam install. Tested only with `-GameDir`.

## To do, in order

1. **First friend test** (see above). The release is up (v0.1.0).
2. **Personal unlocks, part 2.** Part 1 is done in `lobby.rs` (`merge_unlocks`, "DTU" messages, the leader waiting up to 5 s for them): perks and traits are combined across players.
   - Still the leader's: `cheevos.save` and `custchars.save`.
   - Wanted: perks, traits and characters stay each player's own, while gameplay and map unlocks come from the leader.
   - `cheevos.save` holds `cheevo-list` (see `deathforth/cheevos.df`); custom characters are in `game-save-char.df` (`custchars.save`).
   - Each player's personal part has to be sent to everyone and merged identically on every copy.
3. **Split up.** A camera per player (deathforth: `camera.pos`, see `car-logic.df`), so players can be in different rooms.
4. **Voting** for 2 to 4 players. Ties go to a d20 roll-off, using random numbers from the lockstep stream.
   - The owner's design: a colored icon per player on their card, and the vote stamps the chosen option in that color.
   - Needs: mapping the native cyoa menu in `prog.exe` (choices, cursor, confirm), then drawing an overlay.
5. **In-game co-op menus.** The lobby is a Win32 window for now.
6. **A full game-state checksum.** Today only the RNG word at `0x567f60` is compared, every 60 frames.

## Repo

- **Public:** https://github.com/SicksSens3/death-road-together, branch `main`.
- **Release v0.2.0 (pre-release, personal unlocks; v0.1.0 before it):** `SDL2.dll`, `install.ps1`, and a zip with `PLAYING.md`.
- **History** was rewritten to `SicksSens3 <120611523+SicksSens3@users.noreply.github.com>`. This repo's git config uses that identity. Never commit the owner's Gmail address.
- **Fake Steam two-copy test:**
  ```
  run_test.ps1 -LeaderSkipsTutorial -Ini "online = steam`nbot = 1`n..." -PerRun "fake_steam = 1`nlobby_autostart = 2 || fake_steam = 2`njoin = 4201"
  ```
- **Split-up findings:** gameplay reads `camera.pos`:
  - zombies spawn relative to it (`zombies.df` 176-192);
  - events bound players to the screen around it (`PANCREAS.df` 103-107);
  - things spawn around `camera.pos.y` (`graveyardcar.df`, `cemetery.df`).

  So the simulation needs one shared camera, and each copy draws from its own player's view (intercept the GL view transform). Where the game keeps players on one screen is still unknown.
