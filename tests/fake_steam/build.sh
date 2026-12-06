#!/bin/sh
# TEST ONLY: builds the fake steam_api.dll (two to four game copies on one PC as different fake Steam
# users) into target/fake_steam, with Zig 0.14.1 and the Steamworks SDK headers (the only C++ left: the
# mod itself is JS since step 38; ZIG, STEAMWORKS, ZIG_CACHE as below). REAL_STEAM_API: the game's real steam_api.dll (its exports are
# forwarded). Then run tests/two_copies.ps1.
set -e
cd "$(dirname "$0")"
Z=${ZIG:-$HOME/tools/zig-x86_64-windows-0.14.1/zig.exe}
H=${STEAMWORKS:-$HOME/tools/steamworks/SteamworksSDK-df2baabf574a738ef1ea90a7e89339107fc0a279/public/steam}
C=${ZIG_CACHE:-$HOME/tools}
export ZIG_GLOBAL_CACHE_DIR=$C/zigcache ZIG_LOCAL_CACHE_DIR=$C/zigcache-l
O=../../target/fake_steam; mkdir -p $O
PY=python; command -v $PY >/dev/null 2>&1 || PY="py -I"
$PY gen_stubs.py "$H"
$PY gen_def.py "${REAL_STEAM_API:-$HOME/Desktop/projects/online_test/ModdedGame/steam_api.dll}"
# the invite callback uses the 32-bit MSVC object ABI (like src/online/invite_callback.cpp)
$Z -cc1 -triple i686-pc-windows-msvc -emit-obj -x c++ -std=c++17 -O2 -fno-rtti fake_invite.cpp -o $O/fake_invite.obj
$Z c++ -target x86-windows-gnu -O2 -std=c++17 -shared -I"$H" -I. fake_steam.cpp $O/fake_invite.obj steam_api.def -lws2_32 -o $O/steam_api.dll
$PY fix_forwarders.py $O/steam_api.dll   # (lld writes "_steam_api_real.X")
echo built $O/steam_api.dll
