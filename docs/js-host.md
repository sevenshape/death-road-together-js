# Frida host (JavaScript)

The online mod is moving from "a patched exe calls our DLL" to "Frida runs our JavaScript inside the
game", one piece at a time. The repo's layout follows
[dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader): `index.js` (the entry) and `src/` at the
root, `package.json` with the npm scripts, the tools in `utils/`, and `npm run build` (frida-compile) makes
`dist/main.js`. That is Frida's package format: Frida, the dev runner and the Gadget load it, but
dr2c-mod-loader can no longer run it as a nested mod (it evaluates a mod's `index.js` as a plain script).

## Where it stands

**Now (steps 36-37): the core is JavaScript, the DLL is only Steam.** `src/native.js` (OnlineCore) is the
online core: the frame, packet routing, seats and party state, VM words, keys, the allowlist and the
catalog check. `dr_online.dll` keeps Steam init, lobbies, friends and invites, connections with the
session handshake, send / receive and cloud storage (the `drt_steam_*`, `drt_lobby_*`, `drt_peer_*`
exports; see NEXT.md). The steps below are history: `drt_start` / `drt_tick` / the `*_claim` exports they
name no longer exist.

**Step 1 (done): JavaScript drives the C++ core.** Before, the feature pack's closed bridge
(`dr_rare_unlocks.dll`) called `dr_online.dll`'s `dr_online_start/tick/key/stop`. Now `src/host.js` does:

| Job | Where in the game | What JS does |
|---|---|---|
| start | first frame | `drt_start(game folder, %APPDATA%\.madgarden\DR2C, 1)` |
| tick | `0x404010`, called once per frame by the main loop at `0x404f89` | `Interceptor.attach`, `drt_tick()` on entry |
| key | `SDL2.dll!SDL_PollEvent` | `Interceptor.replace`: each event goes to `drt_key`; an event the core takes is skipped |
| stop | `SDL2.dll!SDL_Quit` | `drt_stop()` |

`drt_claim_host()` (called first) turns the old `dr_online_*` exports into no-ops, so the bridge, which
still loads and looks them up, never ticks the core a second time. `dr_online_weapon_aim` stays with the
bridge (its mouse-aim feature asks it).

Tested 2026-12-04 in a test copy (`DeathRoadToCanada_copy`, fresh profile): the core started from JS,
Steam ready, the update check ran on later ticks. Not tested yet: a lobby between two copies (the bench).

**Step 2 (done; removed 2026-12-08 with the installer, to be redone): the update check runs in JS** (`src/modules/update.js`, from `update.h`). The C++
`update::` functions stay as the seam the title code calls (`available()`, `clicked()`, the version label);
after `drt_update_claim(click)` they answer from the state JS reports with `drt_update_state` and send
clicks to JS. JS binds `dr-update-label` / `dr-update-now` itself (the core calls `drt_on_bind` after its
own words, also after a VM reboot). The GitHub request runs in a hidden PowerShell child: a blocking HTTP
call on Frida's JS thread would hold the lock the frame hook needs and stall the game.
Tested 2026-12-04 in `DeathRoadToCanada_frida`: found v1.3.4 on GitHub, the title showed
`v1.0.0-frida2 p22` and the pulsing NEW UPDATE. Not tested: clicking it (it would install the real
release), the EXTRA menu entry.

**How a module moves to JS** (the pattern step 2 set):
1. C++: give the module a `js_owned` flag and a claim export; when owned, its tick/begin do nothing and
   its entry points (what other C++ code calls) answer from state JS reports, or call a JS callback.
2. JS: `src/modules/<name>.js`, a class with `bind()` (script words), `begin()` (after start), `tick()`;
   create it in `host.js` before `drt_start` (so the claim comes first).
3. Every `NativeCallback` that native code keeps must stay referenced from JS (a module field or
   `keepAlive` in host.js): a collected callback crashes the game when C++ calls it.
4. No blocking calls on the JS thread: use a child process or a native thread.
5. `ptr.readCString(n)` reads n bytes and does not stop at the NUL: read C strings with `readCString()`
   and cut the result (invite-code.js `cString`).
6. Check behaviour against the C++ it replaces: build the old function as a small reference program
   and compare on the same inputs (done for friend-code parsing).

**Step 3 (done): the bench runs under Frida.** `tests/two_copies.ps1 -Frida <repo>` starts every
copy through `utils/run.js` (it writes the game's pid to `profile_N\game.pid` for the bench, and its
console to `profile_N\spawn.log`) and prints each copy's `online-js.log`. Run it with Windows
PowerShell (`powershell.exe -File`), not PowerShell 7 (its `Add-Type` needs .NET Framework).
Tested 2026-12-04, two copies: lobby (host creates, guest accepts the invite and joins), then a started
run with `-Autoplay -HostEval "14000:0 saveslot! cyoa{ start-the-actual-game-here }"`: the guest draws the
host's world (same screen at t=60 s), sound arrives, the JS words are rebound after the run's VM reboot,
no crashes.

```powershell
npm run build
npm run bench -- -Root <bench> -Players 2 -Seconds 45 -SkipTutorial
```

**Step 4 (done): friend codes and the invite overlay run in JS** (`src/modules/invite-code.js`, from
`invite_code.h`): the secret (BCryptGenRandom), the code's text and parsing, the clipboard, Steam's
overlay invite, the lobby type and the "drt-code" member data. The core keeps the lobby side: joining
with a checked code (`drt_invite_join`), when to connect, and who is admitted (it asks JS `holds()`).
`drt_lobby` gives JS the lobby id, hosting / open-lobby flags and the Steam interfaces.
Test switch `DRTC_TEST_CLIPBOARD=<file>`: that file is the clipboard (the bench never touches the PC
owner's). Parsing matches the C++ on 15 cases (one difference: a lobby number past 64 bits is refused
instead of wrapped). Bench, 2026-12-04, under Frida:
- host opens a lobby and copies a code, guest joins with it: "holds the code", "Joined the party";
- a wrong code: "does not hold the code", the guest is not let in;
- INVITE (overlay), COPY and REFRESH (a new secret) all answer as before.

```powershell
$clip="<bench>\test-clipboard.txt"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\two_copies.ps1 -Root <bench> -Players 2 -Seconds 35 -SkipTutorial -NoHost -HostEval "7000:!lobby|11000:0 71 dr-party-action drop" -GuestEval "16000:0 73 dr-party-action drop" -Env "1:DRTC_TEST_CLIPBOARD=$clip;2:DRTC_TEST_CLIPBOARD=$clip" -Frida "$PWD\frida"
```

**Step 5 (done): ready up runs in JS** (`src/modules/ready-up.js`, from `ready_up.h`): who is ready, the
READY UP / READY! label, the ReadyUp / ReadyState packets (sent with `drt_send_host` / `drt_broadcast`,
which check type and size like any packet; received and validated by JS), the 5 s countdown and starting
the run (`drt_start_selected_run`), and drawing the countdown with the game's text functions. `drt_seats`
gives JS the occupied seats, its own seat and whether a run is on. The logic (`ReadyLogic`) runs a
28-step scenario to the same states as `ready_up.h` compiled with the core stubbed; the packet numbers
are checked against `protocol.h`. Bench, 2026-12-04, under Frida: host and guest READY UP, both screens
show the countdown and "EVERYONE'S READY", the host starts 5 s after the last ready.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\two_copies.ps1 -Root <bench> -Players 2 -Seconds 36 -SkipTutorial -HostEval "15000:!ready" -GuestEval "17000:!ready" -Frida "$PWD\frida" -Shots <prefix> -ShotEvery 3
```

**Step 6 (done): the vote art draws from JS** (`src/modules/vote-art.js`, from `vote_paint.h` /
`vote_dice.h`): the spray-paint tags (lobby cards and vote marks) and the d20 roll-off's dice, light beam
and shards. The roll itself (d20, when it starts and ends) stays in C++ with the vote flow. JS computes the
squares and the core draws them in one call (`drt_draw_squares`, 8 doubles a square), not one native call
per pixel; tags are cached (each stays still while it's up), the beam's geometry is kept per beam.
Shapes, colours and seeded variation are kept exactly (AGENTS.md): every float step is rounded with
`Math.fround` in the C++ order, and 204 cases (all four seats, three seeds, three sizes; dice from the
first frame to the shards, winner and losers) give the same 128,330 squares **bit for bit** as the C++
compiled with recording stubs. Bench under Frida: lobby tags as before; `DRTC_TEST_DICE=1` shows the
dice, the blessing and the shards like the C++ path.
Speed: Frida's default QuickJS ran the dice at 11-34 FPS; the dev runner now uses **V8**
(`run.js`, `DRT_FRIDA_RUNTIME` to change) and they run at 59-60. A production Gadget must be set to
V8 too (`"runtime": "v8"` in its config).

**Step 7a (done): the vote's host decisions run in JS** (`src/modules/vote-flow.js`, from `vote.h` and the
host part of `vote_game.h`): who may pick what, the result in each mode (timed, host, first), ties for the
most votes, the d20 roll-off (rolled with BCryptGenRandom, sent to everyone as VoteRoll), the guests'
VotePick checks, and applying the winner once the dice have stopped and the marks have landed. JS works
on the core's own ballot memory (`drt_vote_host`; the layout is pinned by a static_assert), so the
native menus, marks and drawing see the same ballot. The steps that touch the game's menu stay native
behind small exports (`drt_dice_start`, `drt_dice_rolling`, `drt_vote_marks_landing`,
`drt_vote_resolve`). Rules checked against vote.h compiled as is: 20,000 random ballots (every pick
attempt, the result before and after the deadline, the tie mask) and 5,000 roll-offs, 0 differences.
Bench, 2026-12-04, under Frida: a run where the host votes choice 0 (`-Autoplay`) and the guest choice 1
(`DRTC_TEST_GUEST_VOTE=1`): every event ties, JS rolls it off ("rolls 4,7, choice 1 wins"), both screens
show the same dice, the winner is applied and the run goes on into the mission (3 runs of 4; the other
one looped on the opening hint page, see below).
Bench caveat (fixed in 7b): on the opening hint page ("first choice wins") the guest's test vote for
choice 1 ("Read another Hint", after 1.5 s) could beat the host's autoplay (after 3 s), and then the game
kept showing hints. The test vote now takes the left choice there.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\two_copies.ps1 -Root <bench> -Players 2 -Seconds 70 -SkipTutorial -Autoplay -HostEval "14000:0 saveslot! cyoa{ start-the-actual-game-here }" -Env "2:DRTC_TEST_GUEST_VOTE=1" -Frida "$PWD\frida"
```

**Step 7b (done): the rest of the vote flow runs in JS** (same module): the host opens the ballot from the
game's event menu and sends the event (VoteOpen, then VoteText for every 199 bytes of text and each
choice); the guest checks and assembles them and shows the event in the game's own menu ("Vote within
15 seconds.", "SPECTATING", ...); a click in the menu becomes the host's pick or the guest's VotePick;
the marks (VoteMarks) go out from the host and are accepted on both sides; the guest takes the VoteRoll.
The state stays in the core's memory (`drt_vote_guest`: prompt, marks, body, labels, ...), so what is
still native (drawing the marks, the buttons, the sounds, the autoplay test) sees the same thing.
Checked against the C++ pieces extracted from `vote_game.h` as they are (open_host's packets,
vote_receive's guest branch): 400 events give the same packets byte for byte; 300 guest packet
sequences with damaged, missing and shuffled packets get the same answer at every step and end in the
same state. Bench: tied event votes with the guest's side in JS, rolled off and applied, the run goes on.
The guest test vote (`DRTC_TEST_GUEST_VOTE`) now always takes HIT THE ROAD (the left choice) on the
opening hint page, in JS and C++: "Read another Hint" there wins at once and kept the run from starting.
**Step 7c (done): the lobby rules run in JS** (`src/modules/lobby-rules.js`, from `vote_game.h`): the
host's vote settings (`multiplayer.ini`, MULTIPLAYER SETTINGS: party actions 28 / 29, and the 30 / 33
flags), the shared rules sampled from the host's scripts every 200 ms (vote mode and timer, the cheat
flags, the car, the season, the feature pack's settings via `dr-fs-bounds` / `dr-fs-snapshot`) and sent
to each guest that doesn't have them yet (`drt_peer_ready`, `drt_peer_rules`, `drt_send_peer`,
`drt_close_peer`), the guest checking and keeping them and refreshing the page that shows them, the
answers to the scripts (`dr-rule`, party actions 34 / 51), and the settings line. The vote (vote-flow.js)
takes its mode and timer from here. Checked against `guest_rule`, `vote_setting_text` and the LobbyRules
branch extracted from `vote_game.h` with `vote.h`'s Rules: 6,000 cases (1,028 accepted), 0 differences.
Bench under Frida: the host switches to Host choice and +5 s; `multiplayer.ini` gets Mode=1 / Seconds=20;
the guest's MULTIPLAYER SETTINGS shows "Host choice | Timer 20 seconds", "The host controls these
settings." and locked buttons; a run in that mode goes on with the host choosing.
The guest test vote no longer votes when the host chooses (JS and C++): the real menu doesn't let a guest
pick then, and the host rightly drops a guest that does ("invalid message", seen on the first try).
Still native around the vote: drawing the marks and buttons, the impact sound, locking the settings
pages' buttons (`lock_controls`), the autoplay test.

**Step 8 (done): the title screen's layout runs in JS** (`src/modules/title-layout.js`, from
`party_game.h` title_layout / place_extra_in_menu and `lobby_ui.h`): the lobby's cards and name strips,
INVITE / OPEN LOBBY / LEAVE LOBBY / READY UP, EXTRA (in the feature pack's left column when it's intact),
GAME MODE, hiding the main menu on a guest's road, the pulsing NEW UPDATE, and the host's KICK beside a
hovered guest (a JS button; the core's `drt_kick` does the checks and the kick). The buttons' own actions
and the cards' drawing stay native (`drt_title_refs`). Every float is rounded as in C++.
New way of checking, for code that edits the game's own button table: `DRT_CHECK_TITLE=1` runs the native
layout and the JS layout from the same state every frame and compares every button (position, size,
offset, hidden / disabled, handler, action, label, tag, colours). Bench: ~2,400 frames per copy, host and
guest, plus a hovered KICK: no differences except NEW UPDATE's pulse colour on a few frames (the clock can
tick between the two layouts; that colour is left out of the check now). `DRTC_TEST_KICK=ms` (host) puts
the mouse on seat 1's name strip and presses KICK 2 s later: the guest is removed ("The host removed you
from the lobby."). A failing module's tick now stops only that module, not the whole online core.
Still native here: the Options page's text-size slider (`text_size::options`) and the text scaling
wrappers (`label` / `span` / `wrap`: they run on every text draw, so they stay native for speed).

**Step 9 (done): the shared run's UI runs in JS** (`src/modules/run-ui.js`, from `run_ui.h`): the road
between stops (the host's driving / paused state sent as RoadPause when it changes; Space / Esc / PAUSE
ROAD pause or drive on, a guest asks the host), the Activity packets on a guest (run started, victory,
defeat, back to the lobby, removed), ReturnLobby from a guest, the run's end (victory / defeat everywhere;
RESTART RUN above QUIT TO MAIN MENU on the host's game-over; `DRTC_TEST_RESTART=1` presses it), and the
SETTINGS / MULTIPLAYER tabs and the CONTROLS heading. It works on the core's run state (`drt_run_state`).
Still native: the spectator HUD (it hooks the screens' draw functions) and the text size.
The host's road state matches `host_road_state` (extracted from `run_ui.h`) on 20,000 generated states.
Bench under Frida: road states reach the guest as they change; with `DRTC_TEST_KILL_GUEST` /
`DRTC_TEST_KILL_HOST` / `DRTC_TEST_RESTART`, three full cycles in 150 s (start, tied vote, location,
everyone down, game-over on both, RESTART RUN, a new run); the tabs show on MULTIPLAYER SETTINGS.
Not exercised on the bench: a guest asking to pause the road (the road is only up for about a second at
a time with autoplay).
**Existing bug fixed on the way (C++, both paths):** RESTART RUN went back to the lobby and opened the
game's start screen but never went past it: `restart_start_at` (the step that starts the new run 0.8 s
later, as NEXT.md describes) was never set. The C++ path got stuck the same way on the bench before the
fix; now it's set when the start screen opens.

**Step 10a (done): the mission panel's rules run in JS** (`src/modules/mission-panel.js`, from
`mission_panel.h`): MenuCommand from a guest (checked, then its car menu pick, opening / closing its
panel, or a gear swap), the host's gear swap decision (both in the panel, same room, within 32 px, same
inventory revision, existing slots, nothing locked; then the game's own swap and the answer: swapped /
too far / changed / locked), MenuState on a guest (checked field by field, kept, the guest's panel closed
when it's no longer in it), sending commands, and the crew pages. It works on the core's panel state
(`drt_panel`: view, inventories, crew, epoch...; MenuState 208 / MenuCommand 13 bytes, pinned).
`page_layout`, `valid_menu_command` and the MenuState checks extracted from the C++: 60,000 cases, 0
differences. Bench: `DRTC_TEST_PANEL=4000` (guest) opens the panel 4 s into a location and asks to swap
gear slot 0 with the host: "swapped", the inventory revision goes 1 -> 3 on the guest.
Bench note: the fake Steam still needs the real Steam client running ("Steam is not initialized" otherwise).
**Step 10b (done): the rest of the mission panel runs in JS** (`src/modules/mission-panel-rest.js`):
sampling the panel state from the game and sending it to guests (100 ms apart), the guest's projection of
the host's roster into its own game and putting its records back, opening / closing (Esc, the game's focus
and pop-ups), CREW n/m >, FOLLOWS Pn, the gear swap buttons, freezing the world while everyone is in the
panel, and the host's tab builders scoped to the crew page (JS callbacks in the game's tab table). The
game's hooks stay native functions that forward to JS until step 36; `drt_panel_claim_more` takes the 15
callbacks. Before step 31 deleted the native copies, `DRT_CHECK_PANEL=1` compared them in the game: the
host's sample (~2,400 per run) and a guest's projection, identical. Regression: everyone-down / RESTART RUN cycles with
the panel test in each new location.
Bug caught by Node before the game: `Object.assign` runs getters while copying them; methods with getters
are added with `Object.defineProperties(..., Object.getOwnPropertyDescriptors(...))`.

**Step 11 (done): the vote's remaining UI and the text size run in JS.**
`src/modules/vote-ui.js` (from `vote_game.h`): vote_tick (it now drives vote-flow.js and lobby-rules.js in
the C++ order), the choice buttons (clicks only for voters; drawing the marks flying in and landing as
tags, and the dice), decorating the choices (greyed for a spectator), locking the settings pages' buttons,
the impact sound, clear_prompt / close_host / vote_reset. `src/modules/text-size.js` (from `lobby_ui.h`
text_size and `menu_layout.h`): the preference (`online-ui.ini`), the Options page's UI TEXT SIZE slider
(placement and events), and the per-frame button gaps (with the display mode captions).
Checked with `DRT_CHECK_MENU=1` (native and JS from the same buttons): gaps ~1,800 frames per copy, the
Options layout 600 frames, 0 differences. Bench: the guest's MULTIPLAYER SETTINGS locked as before; tied
votes with both marks and the dice (winner glowing, loser shattered) on both screens; wipe / restart
cycles; KICK (the guest's vote reset). `DRTC_TEST_OPTIONS=ms` opens the Options page (test).
Not exercised on the bench: dragging the text-size slider, hearing the impact sound (the bench has no
audio), a mark caught mid-flight in a screenshot.
Still native on purpose: the text scaling wrappers (`label` / `span` / `wrap`, every text draw; they read the
level JS sets) and the spectator HUD hook (it belongs with the mission sync).

**What remains native** (the core; steps 26-34 moved the rest, see NEXT.md): Steam networking and the session (`online.cpp`), the core's frame, packet routing and state, the world mirror (`world_mirror.h`) and the guest's drawing in `mission_game.h` (step 35), Steam friends and invites in `party_game.h`, `cloud_storage.h`. The QA title test, the particle probes and the mouse aiming (`mouse.js`, a CModule) are JS now.
(Steps 12-17 moved the sound / light syncs, `progression.h` and the rest of `party_game.h`.) They run every frame on large memory or talk to Steam, so each needs measuring first.

**Step 12 (done): the sound and light syncs run in JS** (`src/modules/sync.js`, from `sound_sync.h` and
`light_sync.h`): the host's new and ended voices each tick (one read of the voice table, at most 60 starts
a second), a guest starting and releasing them with the game's own function (known generators only); the
host's lighting block when it changes (at most 4 a second), a guest checking every value and keeping it.
`light::apply` / `light::tile` stay native: they run once per tile while the guest draws; they read what JS
keeps (`drt_sync`). The lighting check matches light_sync.h's (extracted) on 20,000 blocks (3,304 accepted).
Bench: host sent 639 sounds, the guest received 1,281 messages (starts and stops) and played 639 (the same
2:1 as the C++ path's 806 / 1,612 / 806); the guest's view is lit around its survivor.
`particle_sync.h` is not ported: it only runs with `DRTC_TEST_NO_WORLD` (the old sketch renderer); the
world mirror sends particles now.
**Frame cost** (`DRT_PROFILE=1`, the core's tick plus every JS module, per frame, logged every 10 s):
0.15-0.9 ms on average in a location, up to 9.6 ms in the first seconds and 1-7 ms after; a frame at 60 FPS
is 16.7 ms. This is the baseline for the next pieces.

**Step 13 (done): characters and the cosmetics catalog run in JS** (`src/modules/characters.js`, from
`party_game.h`'s `engine_valid` / `describe` / `apply_character`, `content.h` and `party.h`'s checks): a
character read from the game's memory, checked against the catalog (`online-content.dat`, loaded when the
module is made, since the core checks characters in its self-test while binding), and written back. The
rare-event part of applying (`restore_rare`, `resolve_appearance`) stays native and runs first, as in C++.
Parity with the extracted C++: 12,000 describe / apply cases, 0 differ. Bench under Frida: catalog loaded
on both copies, lobby portraits drawn, a run started with both survivors in the car; 0.24-0.73 ms a frame
on average.

**Step 14 (done): the lobby's script words answer from JS** (`src/modules/party-words.js`, from
`party_game.h`'s `party_number` / `party_label`, the `dr-party-action` / `dr-party-label` words behind
party.df's buttons and labels). The core still pops and pushes the VM's values and makes a label's text
plain; JS answers the seat questions (our seat, who may edit which seat, bots), the lobby flags, the game
modes (count, names, pick, the game's own start menu), the cloud setting, the guest's copy of the host's
rules, a guest leaving, the invite screen's guard outside the title and the run's award counters.
Everything else then called the native word until it moved; since step 32 only the Steam ops do
(`drt_party_steam_number` / `drt_party_steam_label`: the friends page, inviting, joining a friend, the
invite screen's overlay and friend code). Parity with the extracted C++: 27,576 cases (seat rules, mode names), 0 differ. In the game,
`DRT_CHECK_PARTY=<frames>` asks both sides the same 356 questions without side effects: 0 differ on both
copies in the lobby, after ready-up and on the start screens. Bench: a host picks a mode in the lobby
("Ready up to start"), solo a pick queues the start and op 56 opens the New Game screen.

**Step 15 (done): the character picker and the run's setup run in JS** (`src/modules/picker.js`, from
`party_game.h`): a random character, a pick (a guest's goes to the host, the host's and a solo player's
set the seat), checking every pick again before a run, the setup tabs' two reserved draft slots (filled
with the lobby's characters while the setup is open, the old drafts put back after), the run's starting
survivors, and the picker's script ops (random, clear, from a custom slot, edit, keep the edit, save to the
custom characters, the run's start). The core forwards these functions to JS once claimed, so every
caller runs the one copy; the state stays in the core. `DRT_CHECK_PARTY` also compares `has_run_draft` /
`starting_slot` with the native copies (0 differ). Bench under Frida: the host rolls a character, the
guest's pick reaches the host and comes back in the roster, a bot takes seat 3, and the run starts with
3/3 in the car; 0.27-1.1 ms a frame on average.

**Step 16 (done): the title's lobby frame, the cards and bots run in JS** (`src/modules/lobby-frame.js`,
from `party_game.h`'s `card` / `draw_head` / `toggle_bot` / `party_frame`): a card draws its character's
head (on a borrowed roster entry, put back after) and opens the picker or adds / takes away a bot when
clicked; each frame at the title: a seat's edit in the game's editor, a picked mode's start, RESTART
RUN's two steps, the end of a run, the picker's opening, the cards' labels (every 100 ms) and the invite /
lobby buttons' texts. The buttons keep pointing at the native `card`, which forwards here, so the title
layout still finds them. `title_check.h`, the QA town check and the vote tag on a card stay native calls.
Labels match the C++ formatting on 20,000 cases; in the game `DRT_CHECK_PARTY` compares them with the
native refresh (43 checks, 0 differ). Bench: portraits drawn, bots added and removed, a guest's pick, a run
started 3/3; with `DRTC_TEST_KILL_GUEST` / `DRTC_TEST_KILL_HOST` / `DRTC_TEST_RESTART`, three full restart
cycles in 150 s (the run's end back at the title, the restart, a new run).

**Step 17 (done): unlocks and shared progress run in JS** (`src/modules/progression.js`, from
`progression.h`): the host publishes its shop levels in the lobby data; a guest about to join checks the
host's version, mod pack and levels first, warns when they differ (the player may accept, accept and stop
warning, or cancel) and merges the higher levels after joining; in a shared run the host reads the game's
counters every 0.5 s and sends what grew, plus the run's achievements and best endless score, which a
guest adds to its own; the run-end ops and the rare reward when a survivor leaves with a rare. The core
forwards every entry point (`drt_progress_claim`); starting the Steam join itself stays a native call.
Shop codec: 40,000 cases against the extracted C++, 0 differ. Bench under Frida: the warning shows when
the host has a higher upgrade, the guest accepts and the level is merged (1 -> 5); a kill and an
achievement in a run reach the guest. Not on the bench: the rare reward and the run-end ops 47-50.

**Step 18 (done): the developer's QA tests run under Frida; `title_check.h` stays native.**
`Launch Online.ps1 -SmokeTest|-TitleTest -Frida <repo>` now starts the test under the dev runner (the
runner writes the game's process id; the launcher stops both). Found on the way: the JS host started the
core on the first frame, later than the bridge did (right after its rare collection is ready), so a QA
script run at that point didn't find the core's words (`dr-qa-seats` not found). The host now attaches to
the bridge's `dr_online_start` call (still a no-op after the claim) and starts the core there; the first
frame starts it only when the bridge never calls. Results on the installed `_frida` copy, native and under
Frida alike: the smoke test stops at "Vehicle capacities" and the title test at "did not seed the rare
portrait", both the feature pack's own features (0 rare characters in this collection; known, NEXT.md).
With the vehicle-seat and rare-collection lines left out (temporarily, file restored), both paths pass the
same checks up to the next vehicle-seat check ("Eight aboard bus"): the picker ops, saving and loading a
custom character, guest awards, the screens' and commands' stack balance, four starting survivors with
their lobby roles. `title_check.h` runs only inside that title test, which can't get past its first check
here, so porting it would be code nothing can run; it stays native until the test can pass.

**Step 19 (done): the road crew roster runs in JS** (`src/modules/crew.js`, from `crew_game.h`): the host
reads each of the 8 road slots (look, owner, health, stats, carried items, gear) and sends a slot to a
guest when it changed (at most every 100 ms); a guest checks each slot before keeping it. `crew_body` stays
a native call. The guest's check matches `receive_crew` (extracted) on 30,000 entries; in the game
`DRT_CHECK_CREW=<frames>` compares the host's JS and native reads of every slot (16 checks, 0 differ).
Bench: slots reach the guest, the mission panel test swaps gear with the host as before.
`DRT_NATIVE_MODULES=<names>` (comma-separated) leaves JS modules out entirely, so the core runs its native
code for them: an A/B switch for modules no other module uses (Crew, Sync, Update, ...).

**Step 20 (done): the rare library runs in JS** (`src/modules/rare-library.js`, from `rare_library.h`):
which rares a player may pick (the feature pack's collection, plus for installs without it the rares met
online, kept in `online-rares-v1.dat`), whether a seat's pick may be copied, and a rare earned in a co-op
run (into the collection, else into the file: same format, same mutex as the native code, so the two read
each other's file). Matches `rare_library.h` (compiled as is) on 4,000 generated files: 49,833 answers,
0 differ; in the game `DRT_CHECK_RARE=<frames>` compares the library and every seat with the native code.
`DRTC_TEST_RARE_SAVE=<n>` (test only) saves test rares at start, for the bench.

**Step 21 (done): the host's mission send runs in JS** (`src/modules/mission-send.js`, from
`mission_game.h`): every 100 ms in a location the host collects what a guest draws (survivors, zombies,
props) from the game's thing pool, sends a survivor's look when it changed, and gives each guest the tile
window around its survivor (only the rows that changed) and the actors. The pool and each tile row are
read in one piece (the tile lookup is plain arithmetic, so no native call per tile). `DRT_CHECK_MISSION=<frames>`
compares the actors and every seat's frame with the native code: 0 differ on the bench; about 0.7 ms a
send. The rest of `mission_game.h` (entering and leaving, the guest's side, the hooks, drawing) is native.

**Step 22 (done): the mission's packets run in JS** (`src/modules/mission-receive.js`, from
`mission_game.h` mission_receive / seat_tick): the host checks a guest's controls and keeps them (or
switches that guest's survivor, or its weapon), and tells guests which seats still have a living survivor;
a guest keeps the looks, roster slots and the end of a location, and passes the frames on to the replica
(still native: it is drawn every frame). Bench: a location with the guest walking, swinging and then
dying: everything arrives, nothing refused, the guest watches the host after its death.

**Step 23 (done): the mission's per-frame work runs in JS** (`src/modules/mission-tick.js`, from
`mission_game.h` mission_tick): the host entering and leaving a location, the 100 ms send, the vehicle log
and the test switches; a guest's controls to the host every 16 ms and its own car menu. What it drives stays
native: the panel, the world mirror, the replica, the mouse feature, the hooks and the drawing. Bench: the
guest got out of the car from its own menu, walked and fought, and watched after dying; the frames matched
the native code throughout.

**Step 24: the world mirror stays native** (`world_mirror.h`). Measured in a location: in JS, reading the
host's tables takes 0.15 ms and diffing them ~3 ns a word; the host diffs everything 30 times a second and a
map can be 4.4 million words, so JS would cost up to ~13 ms a send (native: well under 1 ms). Like the
per-actor hooks, it is the kind of hot loop that is better left native.

**Step 25 (done): production loading, no dev runner.** `dr_online.dll` loads a Frida Gadget
(`drt-gadget.dll`, with `drt-gadget.config` naming `drt-online.js` and V8) from its own folder at the
bridge's first `dr_online_start`. While it loads, `drt_gadget_pending()` is true: `host.js` then gives the
core a start callback (`drt_set_js_start`) instead of hooking the bridge, and the core calls it on the main
thread (it waits up to 10 s). No Gadget, a load failure or a script that throws: `online.log` says why and the
native code runs. The exe is untouched. (Superseded in step 38: the Gadget itself is `dr_online.dll`; see "Build and run".)
Bench and installed copy: the script is ready in ~60 ms, every module runs, Steam comes up.

**Next steps (this repo):** everything but Steam networking moves to JS and the C++ copies are deleted,
steps 26-37 in `NEXT.md` (step 24's "stays native" is reopened as step 35). Then Steam networking, on request.
The `DRT_CHECK_*` switches above that compared JS with a native copy (TITLE, PARTY, RARE, PANEL, CREW, MISSION) went with
those copies (steps 31-33); their recorded results stand.

What can't simply move: the feature pack (patched exe, `.drmod` code, closed `dr_rare_unlocks.dll`,
its `.df` scripts) is another project's work that `party.df` and `script-edits.json` build on
(`dr-panel`, `dr-map-event`, the vehicle seats). Running on a plain `prog.exe` means replacing what we
use of it, a separate decision.

## Build and run

Needs Node and frida-tools (`npm install` installs it with pipx: frida-compile builds, the `frida` Python
package runs).

```powershell
npm install
npm run build        # index.js + src/ -> dist/main.js (frida-compile)
npm test             # every tests/*.test.js
npm run dev          # build, then online play (utils/run.js): this repo's Online Mod into the game folder
                     # (found in Steam, or -- -t <folder>), GameCache made there (Online Mod/prepare.js), its
                     # prog.exe started under Frida (-- --prepare-only: not started; -- --vanilla: from the
                     # original game's files; -- --inject-only -t <prog.exe>: only the JS host injected)
```

`Online Mod\GameCache\prog.exe` then starts online on its own too (a double click: no Node); run `npm run dev` again
after a build to update it. There is no launcher (the PowerShell one went 2026-12-11). How `GameCache\prog.exe` gets the mod on its own:

- its `SDL2.dll` (in Git with `SDL2_mixer.dll` 2.8.2 and `SDL2.config`, in `Online Mod/overlay`) is [frida-gadget-sdl](https://github.com/sevenshape/frida-gadget-sdl)'s: the Frida Gadget with SDL2 in
  it, so the game loads it by itself; `SDL2.config` makes it run `main.js` (= `dist/main.js`) with V8;
- `src/standalone.js` (first thing in `index.js`) sets what the launcher set: the saves in `Online Mod\Profile`, the
  fingerprint from GameCache's `online-cache-receipt.json`, the config folder, Steam's app id. If that fails, a
  message says why and the game doesn't start;
- the Gadget runs the script on its own thread and Windows can't make it wait, so `prepare.js` (`gate()`) puts a wait
  at `prog.exe`'s entry point (spare bytes at the end of `.drmod`): until the script is in, at most 20-30 s, then the
  process ends. Without it the game could read `%APPDATA%` first and use the player's real saves. A missing or
  broken `main.js` / `SDL2.config` therefore means: the game closes by itself after about half a minute.

Gone with the launcher: the Steam Cloud transfer of the online saves, its Steam check (`-Probe`, `-HostTest`), its
smoke / title tests (the scripts are still in `Online Mod/tests`: set `DRTC_RARE_QA_FILE`), and the check of every
GameCache file at each start (`prepare.js` checks them when it runs).

GameCache never has the feature pack's `dr_rare_unlocks.dll` (since 2026-12-09; no switch brings it back):
the stock runtime recipe (`overlay/stock-runtime.json`) no longer makes it, the old `r5-bridge.dll` is gone
from the overlay, and a main mod install's own copy is left out. `no-dll.js` does its part, the feature
pack's features are off and the run's menu has no wrench button. The alternate title menu stays: `no-dll.js`
writes the flags the DLL writes with no feature files (0x40000001) and `main-menu.js` puts its four handlers
in `.drmod`'s dispatch table itself.

Logs: `online-js.log` next to `online.log` (`Online Mod\Profile\.madgarden\DR2C`), and `npm run dev`'s console.

A package:

```powershell
npm run build
npm run build:package -- <version>
```

No DLL of ours is built (step 38). The overlay has the Gadget as `SDL2.dll`, `SDL2.config` and `main.js`. On the player's
PC `node prepare.js` in Online Mod makes GameCache (it needs Node; no installer yet), then `GameCache\prog.exe` is the
game. Bench: `tests/two_copies.ps1` (the default mode; `-Frida <repo>` uses the dev runner).

## UTF-8 text

`src/modules/unicode-text.js` draws text with multi-byte UTF-8 characters (Chinese, Japanese, Cyrillic,
accented Latin: the Basic Multilingual Plane; emoji and other 4-byte characters as `?`), ported from
[dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader) at e476cad (its Windows path). The font is
`Online Mod/overlay/unicode-font.png` (Fusion Pixel Font by TakWolf, SIL OFL 1.1:
`unicode-font.LICENSE.txt`), loaded into atlas 15 after the game's first atlas upload. In C (a CModule):
the string drawing, `text_w`, the scaled string width and `wrap_text_ex` count a character by its advance
(5 below U+1100 and for halfwidth katakana, else 8); strings without multi-byte characters go to the game's
functions unchanged. A byte count that ends inside a character draws up to it, and `main-menu.js` measures
a button label by characters, so labels are cut and scroll between characters. Off:
`DRT_NATIVE_MODULES=UnicodeText`; without the font the game draws as before.
Steam names reach the lobby cards (`lobby-frame.js`) and the script's string slots (`vm.js`) as UTF-8, cut
at a character boundary, with control and private-use characters (the game's colour codes) as `?`.
Test switch `DRTC_TEST_PERSONAS="<name>=<shown>,..."` (percent-encoded, e.g. `Tester%202=%E7%8E%A9%E5%AE%B6`):
those Steam names are shown as the others (a fake Steam's names as non-ASCII ones).
Limits: the feature pack's DLL (its own slot-36 handler, used when main-menu.js isn't) still measures labels
byte by byte, so its labels are cut early (no stray bytes are drawn), and the main-menu A/B
(`DRTC_TEST_MAIN_MENU=1`/`2`) differs from it on non-ASCII labels; characters beyond U+FFFF are `?`.

## Translation (i18n)

The game in another language (Chinese for now), ported from
[dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader) at e476cad: its `build-df.js` (as
`utils/build-i18n.js`), its i18n words and its `lang.json` string hooks (as `src/modules/i18n.js`). The
Chinese is in this repo: `i18n/zh.json` (the script text) and `i18n/zh.strings.json` (the game's own strings;
`en.strings.json` is their English), from the mod loader's `assets/dr2c/i18n/zh.json` (unchanged) and
`assets/lang.json` (split by language, with MULTIPLAYER, LANGUAGE and CONTROLS added), copied 2026-12-11; by 7d, sevenshape and
PrintedAttic94. Each developer or player makes the translated scripts from them and the game's own (`--zh`,
`--strings`: another file, another folder):

```
npm run build:i18n
```

That reads `<game>\Online Mod\GameCache\deathforth` (the scripts the game runs; `-t <game>`, `--source`)
and writes `<game>\Online Mod\i18n` (`--output`): the scripts with the i18n words in, `en.json` /
`zh.json` (the text by block id; a block's id is the MD5 of its tokens, so a baseline's translation carries
over while the block is the same), `zh.strings.json` (the game's own strings) and `manifest.json` (each
script's source SHA-256). It skips boot-end, cyoa (except its `choice-card`: a card's word is named from the
English text, so saved decks keep their names), locals and base, as the mod loader does.

In the game: the settings' LANGUAGE tab (`party.df`'s `dr-language-settings`; the tabs are `run-ui.js`'s `TABS`) lists
English and each language the `i18n` folder has; a choice counts at once (`i18n.js`'s `use`: with an `i18n` folder the
translated scripts go in whatever the language) and is saved as `Language=en|zh` under
`[Display]` in `online-ui.ini` (the save folder). English is the default (`prepare.js` puts `Language=en` there when there
is none) and leaves the text as it is, and so does a game with no `i18n` folder. `npm run dev` makes the
translation again each time (`utils/run.js` `buildText`). Scripts: a script is read from `i18n\deathforth` only while its GameCache copy is the one
the manifest was made from (else English, with a warning); the words go in at each `forth_init`. The game's
own strings (buttons, the stats, the weapon info, the death screen...): the mod loader's hooks, at this exe's
addresses, each checked by its first bytes. Perks and traits keep their English names (their identity in
saves). Code that finds a button or page by its text must read it with `labelText` (`i18n.js`), English in any
language. Online, an event's text goes to the guests as UTF-8 (`vote-flow.js`, protocol 23): a guest sees the
host's language. Test switch `DRTC_TEST_LANGUAGE=zh|en` (over the setting; logs each translated string once).
This mod's own text (the title screen, the settings and lobby pages, the cheat menus, the lobby messages) comes from
`<language>.strings.json` too, by its English: add a text to both files in `i18n/`. In JS, `i18n.js`'s `label('TEXT')`
makes a button's label and `t('TEXT {0}', value)` a string (ask as it is shown, not in a constructor); `setStatus`
does it by itself. In scripts, `build-i18n.js` does the menus (`mods/*.df`, `game-select.df`): a block `zh.json` has no
translation for gets its strings (`fillMenus`), the other literals the word `i18n.text` (`wrapLiterals`).
Limits: the mod loader's own Chinese additions (`nothing`, `NONE`, `LOOT in the car`) aren't translated; some 1000
script blocks have no translation (feature-pack events and talk); no Chinese text input.

## Files

- `index.js`: entry (at the root, as in dr2c-mod-loader). `src/drmod.js`: the feature pack's `.drmod` on the stock exe, put in at process start (step 47; for now from a copy of the pack's exe, DRTC_TEST_DRMOD_FROM; tested by `tests/drmod.test.js`). `src/host.js`: the hooks above. `src/native.js`: `dr_online.dll` exports.
  `src/game.js`: fixed game addresses and the build check. `src/log.js`: logging.
- `src/vm.js`: the DeathForth VM (define a native word, evaluate text, push a string).
  `src/win32.js`: environment, child processes, files.
- `src/modules/invite-code.js`: friend codes, invite overlay. `src/modules/ready-up.js`: ready up. `src/modules/vote-art.js`: vote tags and dice. `src/modules/vote-flow.js`: the vote (host and guest). `src/modules/lobby-rules.js`: lobby rules and
  vote settings. `src/modules/title-layout.js`: the title screen's layout and KICK. `src/modules/run-ui.js`: the road
  pause, the run's end and restart, the settings tabs. `src/modules/mission-panel.js` and
  `mission-panel-rest.js`: the mission panel. `src/modules/vote-ui.js`: the vote's tick and buttons.
  `src/modules/text-size.js`: the text size. `src/modules/unicode-text.js`: UTF-8 text on screen (see below). `src/utf8.js`: UTF-8 bytes and strings (tested by `tests/utf8.test.js`). `src/modules/i18n.js`: the translation in the game; `utils/build-i18n.js`: makes it (see above; tested by `tests/i18n.test.js`). `src/modules/sync.js`: the sound and light syncs.
  `src/modules/characters.js`: characters and the cosmetics catalog. `src/modules/party-words.js`: the
  lobby's script words. `src/modules/picker.js`: the character picker and the run's setup.
  `src/modules/lobby-frame.js`: the title's lobby frame, cards and bots. `src/modules/progression.js`:
  unlocks and shared progress. `src/modules/crew.js`: the road crew roster. `src/modules/rare-library.js`: the rare library. `src/modules/rare-collection.js`: the rare collection (the feature pack's `dr_party_*` exports and its save file; tested by `tests/rare-collection.test.js`). `src/modules/recruit.js`: the recruit words (the next recruit's perk / trait, its queue file, a rare perk's description; tested by `tests/recruit.test.js`); `src/modules/recruit-text.js`: the description texts (the feature pack's). `src/modules/rare-words.js`: the apply / import-event / capture words (a rare's perk or trait on a character, its event word). `src/modules/cheat-words.js`: the cheats feature's mission-time hold and picker-grid words (tested by `tests/cheat-words.test.js`). `src/modules/qa-words.js`: the feature pack's test / QA words, its QA file runner and log lines (tested by `tests/qa-words.test.js`). `src/modules/no-dll.js`: with no dr_rare_unlocks.dll in the install, its part after each VM boot (features off, the word modules wired, the QA words; step 46). `src/modules/main-menu.js`: the main-menu feature's dispatch handlers (the alternate title menu's pointer, keyboard use and selects, and its button labels: text size, cut, scrolling; tested by `tests/main-menu.test.js`). `src/modules/rare-rewards.js`: the rare-rewards feature's dispatch handlers (a character wearing collected rares' parts, as the game's drawing, sprite and character-maker functions see it, the maker's arrows stepping through them, a rare's perk / trait in the maker's lists with its gold frame and description, the maker's picker label and the grid it opens; tested by `tests/rare-rewards.test.js`); `src/modules/picker-names.js`: the picker's name and sprite tables (the feature pack's); `src/modules/cheats.js`: the cheats feature's dispatch handlers, part 1 (a joining survivor: the rare collect and the one-use next-survivor perk / trait; the held mission time; tested by `tests/cheats.test.js`); `src/modules/grid-screen.js`: the cheats feature's picker-grid screen (its cells, scrollbar, hover panel and keys; tested by `tests/grid-screen.test.js`); `src/rare-init.js`: the one hook after `dr_rare_init` those handler modules share. `src/modules/mission-send.js`: the host's mission send. `src/modules/mission-receive.js`: the mission's packets and the seat tick. `src/modules/mission-tick.js`: the mission's per-frame work.
- `package.json`: the npm scripts (build, test, dev, bench, build:package). `utils/run.js`: dev runner (it copies `Online Mod`'s files in Git and the new ones Git doesn't ignore).
  `utils/pack.py`: the package. `utils/test.js`: runs the tests. `jsconfig.json` / `tsconfig.json`: editor
  types (`@types/frida-gum`). `cliff.toml`: git-cliff, for `CHANGELOG.md`.
- Production: `src/host.js` (answers the bridge's lookups), `utils/pack.py`,
  `Online Mod/prepare.js` (copies the host's files). `src/steam.js`: Steam (was `online.cpp`);
  `src/protocol.js`: the wire format (was `protocol.h`, tested by `tests/protocol.test.js`).
