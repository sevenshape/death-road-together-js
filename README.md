# Death Road Together

*A DRtC Online mod.* Online co-op for **Death Road to Canada**, for up to four players over Steam.

> **You need your own copy of Death Road to Canada.** Death Road Together is a mod, not the game. It doesn't include or download the game. Every player needs the game, bought on Steam (app 252610).

The host runs the game; everyone else sees their own view of the same run, with their own camera and controls, so you can split up and explore different rooms.

## Install (one click)

1. **Close the game.**
2. **Download [`Install-Death-Road-Together.cmd`](https://github.com/SicksSens3/death-road-together/releases/latest/download/Install-Death-Road-Together.cmd)** and **double-click it**.
   (Windows may warn you the first time: click *More info* → *Run anyway*.)
3. It finds Death Road to Canada through Steam, downloads the newest Death Road Together, checks it, and installs it.
4. **Press Play** on Death Road to Canada in Steam.

![The installer](docs/images/installer.png)

Everyone in a lobby needs the same version. If you had the old Death Road Together installed, the installer removes it for you.

<details>
<summary>Install by hand instead</summary>

Download `Online-Mod.zip` from the release, put its `Online Mod` folder into the game's folder (Steam: right-click the game → *Manage* → *Browse local files*), next to `prog.exe`, and run `Online Mod\Setup Online.cmd`.
</details>

## Updating

You don't need to download anything again. When a new version is out:

a pulsing **NEW UPDATE** button shows in the bottom-right corner of the title screen. Click it: the game
closes, installs the update and starts again by itself. Running the installer again also updates.

![The NEW UPDATE button](docs/images/new-update.png)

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

## Removing it

Run `Online Mod\Remove Online.cmd` in the game's folder, or use Steam's *Verify integrity of game files*.

## For developers

The layout follows [dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader): `index.js` is the entry,
`package.json` holds the npm scripts, `utils/` the tools, and `dist/` what the build makes.

- `index.js` and `src/`: the mod itself, in JavaScript (Frida): Steam (`steam.js`), the wire format
  (`protocol.js`), the online core (`native.js`), the lobby, the guest's view, votes, sound, lighting,
  updates (`src/modules/`).
  In the game it runs inside the Frida Gadget, shipped as `dr_online.dll` (the name the feature pack's
  bridge loads); see `docs/js-host.md`. No DLL of our own is built.
- `Online Mod/`: the in-game installer, launcher and game scripts (`Steam Probe.ps1`: the launcher's Steam
  check and the Steam Cloud transfer). `install.ps1`: the one-click installer.
- `tests/`: unit and protocol tests (`npm test`), and a bench that runs 2-4 copies on one PC as different
  fake Steam users (`tests/fake_steam`, `tests/two_copies.ps1`, `npm run bench -- <options>`).
- `utils/`: `spawn.py` (the dev runner, `npm run dev -- <game exe>`), `pack.py` (`npm run build:package --
  <version> --gadget <dll>` makes `Online-Mod.zip`), `test.js` (`npm test`).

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

The code is under the [PolyForm Noncommercial License 1.0.0](LICENSE). Its artwork, audio and other non-code material are all rights reserved. The game and its files belong to their owners.
