# Death Road Together

*A DRtC Online mod.* Online co-op for **Death Road to Canada**, for up to four players over Steam.

> **You need your own copy of Death Road to Canada.** Death Road Together is a mod, not the game. It doesn't include or download the game. Every player needs the game, bought on Steam (app 252610).

The host runs the game; everyone else sees their own view of the same run, with their own camera and controls, so you can split up and explore different rooms.

## Installing

This version has no installer and no in-game updates yet: both are being redone. For now it runs from a
development setup (see *For developers*). Everyone in a lobby needs the same version.

## Playing together

**The lobby is on the title screen.** The leader presses **INVITE FRIENDS** and picks Steam friends; friends accept the Steam invite. Each player picks their own survivor in their slot. **OPEN LOBBY** lets any Steam friend join without an invite. The leader presses **START GAME**.

![The title screen lobby](docs/images/title-lobby.png)

**Inviting:** **INVITE FRIENDS** → **INVITE** opens Steam's own invite window. Or **COPY FRIEND CODE** and send the code to a friend: they copy it and choose **JOIN WITH FRIEND CODE** (in *JOIN A FRIEND*, or EXTRA's multiplayer settings). **REFRESH FRIEND CODE** makes a new code, so old ones stop working. Your card shows your spray tag, so you know your colour.

![The invite screen](docs/images/invite-screen.png)

**Your own view.** Everyone has their own camera and controls. Guests hear the host's sounds and see the host's lighting around their own survivor.

![Host and guest in the same building](docs/images/host-and-guest.png)

**Votes.** Road events are voted on. Your vote lands on your choice as a spray-paint tag in your colour (P1 gold, P2 purple, P3 cyan, P4 green), with its own random drips.

![A vote tag](docs/images/vote-tag.png)

**Ties roll a d20.** Any tie for the most votes is settled by a d20 per tied choice: the dice spin and land, the winner is blessed by a beam of light, the losers crack and shatter.

![The d20 tie-break](docs/images/d20.png)

**Names in any language.** Steam names and text in Chinese, Japanese, Cyrillic or accented Latin show on screen (from a 12 px pixel font); emoji show as `?`.

**Chinese (optional).** The game's text in Chinese, from a translation you make on your own PC (it isn't
shipped): see "Translation" in `docs/js-host.md`, then set `Language=zh` under `[Display]` in
`online-ui.ini` in the save folder. English stays the default.

## For developers

The layout follows [dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader): `index.js` is the entry,
`package.json` holds the npm scripts, `utils/` the tools, and `dist/` what the build makes.

- `index.js` and `src/`: the mod itself, in JavaScript (Frida): Steam (`steam.js`), the wire format
  (`protocol.js`), the online core (`native.js`), the lobby, the guest's view, votes, sound, lighting
  (`src/modules/`).
  In the game it runs inside the Frida Gadget, shipped as `dr_online.dll` (`Online Mod/Start Game.ps1`
  loads it); see `docs/js-host.md`. No DLL of our own is built, and the game copy has no feature pack DLL.
- `Online Mod/`: the in-game installer, launcher and game scripts (`Steam Probe.ps1`: the launcher's Steam
  check and the Steam Cloud transfer). No installer for now (being redone).
- `tests/`: unit and protocol tests (`npm test`), and a bench that runs 2-4 copies on one PC as different
  fake Steam users (`tests/fake_steam`, `tests/two_copies.ps1`, `npm run bench -- <options>`).
- `utils/`: `run.js` (the dev runner: `npm run dev` puts this repo's `Online Mod` into the game folder, found in Steam or `-- -t <folder>`, and starts it online; `-- --standalone --gadget <dll>` instead writes `Play Online (dev).cmd` into the game folder, which starts it the same way without Node), `pack.py` (`npm run build:package --
  <version> --gadget <dll>` makes `Online-Mod.zip`), `test.js` (`npm test`), `build-i18n.js` (`npm run build:i18n`: a translation, made locally).

```
npm install          # also installs frida-tools with pipx (frida-compile)
npm run build        # index.js + src/ -> dist/main.js (frida-compile)
npm test
```
- `docs/re/`: notes on the game's internals. `NEXT.md`: where work stands.

Building needs Node, Python and frida-tools, plus the 32-bit Windows Frida Gadget (`frida-gadget-<version>-windows-x86.dll`
from Frida's releases) for packaging. Only the test-only fake Steam (`tests/fake_steam`) still needs Zig
0.14.1 and the Steamworks SDK headers
([rlabrecque/SteamworksSDK@df2baab](https://github.com/rlabrecque/SteamworksSDK/tree/df2baabf574a738ef1ea90a7e89339107fc0a279/public/steam)).

![How the name was chosen](docs/how-it-got-its-name.png)

## License

The code is under the [PolyForm Noncommercial License 1.0.0](LICENSE). Its artwork, audio and other non-code material are all rights reserved. The game and its files belong to their owners. The exception is `Online Mod/overlay/unicode-font.png`: it is derived from [Fusion Pixel Font](https://github.com/TakWolf/fusion-pixel-font) by TakWolf (via [dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader)) and stays under the SIL Open Font License 1.1 (`Online Mod/overlay/unicode-font.LICENSE.txt`).
