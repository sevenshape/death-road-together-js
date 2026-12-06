param([ValidateSet('probe','host-test','cloud-account','cloud-status','cloud-pull','cloud-push')][string]$Op='probe',[string]$Account='',[string]$Game='')
# Steam outside the game (was online-probe.exe, built from online.cpp; step 38): the launcher's Steam check
# (probe / host-test: writes reports\online-probe.json) and the Steam Cloud transfer of the online profile
# (cloud-account / cloud-status / cloud-pull / cloud-push, for Cloud Profile.ps1). Run from the game folder
# (or pass -Game): it loads that folder's steam_api.dll. The game is 32-bit, so this runs in 32-bit
# PowerShell (it starts that itself) and calls Steam from C# compiled when it runs (Add-Type): no build step.
# Exit codes as before: probe 0 passed / 3 Steam unavailable / 4 Steam up but the check failed / 2 no
# steam_api.dll; cloud 0 ok / 2 nothing stored / 10 Steam or Cloud unavailable / 11 I/O / 12 changed meanwhile.
$ErrorActionPreference='Stop'
if(-not $Game){$Game=(Get-Location).ProviderPath}
if([IntPtr]::Size -ne 4){
    $ps=Join-Path $env:SystemRoot 'SysWOW64\WindowsPowerShell\v1.0\powershell.exe'
    $pass=@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$PSCommandPath,'-Op',$Op,'-Game',$Game)
    if($Account){$pass+=@('-Account',$Account)}
    & $ps @pass
    exit $LASTEXITCODE
}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

public static class DrtSteamProbe {
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryW(string path);
    [DllImport("kernel32", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32")] static extern ulong GetTickCount64();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool BoolV();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void VoidV();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr PtrV();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int IntV();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Iface4(IntPtr client, int user, int pipe, [MarshalAs(UnmanagedType.LPStr)] string version);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Iface3(IntPtr client, int pipe, [MarshalAs(UnmanagedType.LPStr)] string version);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool BoolP(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate ulong U64P(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint U32P(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool CallDone(IntPtr self, ulong call, ref byte failed);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool CallResult(IntPtr self, ulong call, byte[] data, int size, int callback, ref byte failed);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate ulong CreateLobbyF(IntPtr self, int type, int members);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void LobbyV(IntPtr self, ulong lobby);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int LobbyI(IntPtr self, ulong lobby);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool Quota(IntPtr self, out ulong total, out ulong available);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool FileB(IntPtr self, [MarshalAs(UnmanagedType.LPStr)] string name);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int FileI(IntPtr self, [MarshalAs(UnmanagedType.LPStr)] string name);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int FileRead(IntPtr self, [MarshalAs(UnmanagedType.LPStr)] string name, byte[] data, int size);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] [return: MarshalAs(UnmanagedType.I1)] delegate bool FileWrite(IntPtr self, [MarshalAs(UnmanagedType.LPStr)] string name, byte[] data, int size);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void ConnectionChanged(IntPtr ev);
    // ISteamNetworkingSockets013 / ISteamNetworkingUtils004 methods (vtable, thiscall)
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] [return: MarshalAs(UnmanagedType.I1)] delegate bool TBoolBytes(IntPtr self, byte[] data);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] delegate int TInt(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] delegate int TIntBytes(IntPtr self, byte[] data);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] delegate void TVoid(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] delegate uint TListen(IntPtr self, int port, int count, IntPtr options);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] [return: MarshalAs(UnmanagedType.I1)] delegate bool TCloseListen(IntPtr self, uint socket);
    [UnmanagedFunctionPointer(CallingConvention.ThisCall)] [return: MarshalAs(UnmanagedType.I1)] delegate bool TFloat(IntPtr self, float value);

    const int Current = 100;
    static IntPtr api, client, user, friends, matchmaking, utils, sockets, netutils, options;
    static int huser, pipe;
    static string status = "", saveDir = "";
    static ulong self, lobby, pendingCall;
    static uint listener;
    static bool available, busy, hosting;
    static int auth, relay;
    static ConnectionChanged keepCallback;

    static T F<T>(string name) where T : class {
        IntPtr at = GetProcAddress(api, name);
        if (at == IntPtr.Zero) throw new MissingMethodException("Steam API export unavailable: " + name);
        return (T)(object)Marshal.GetDelegateForFunctionPointer(at, typeof(T));
    }
    static T M<T>(IntPtr obj, int slot) where T : class {
        IntPtr vtable = Marshal.ReadIntPtr(obj);
        return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(vtable, 4 * slot), typeof(T));
    }
    static bool Individual(ulong id) {
        uint lo = (uint)id, hi = (uint)(id >> 32);
        return lo != 0 && (hi >> 24) == 1 && ((hi >> 20) & 15) == 1 && (hi & 0xfffff) == 1;
    }
    static void Log(string text) {
        if (saveDir.Length == 0) return;
        try { File.AppendAllText(Path.Combine(saveDir, "online.log"), GetTickCount64() + " " + text + "\n"); } catch (Exception) { }
    }

    // init_steam: the same checks as the game (online.cpp, steam.js)
    static bool InitSteam() {
        try {
            huser = F<IntV>("SteamAPI_GetHSteamUser")(); pipe = F<IntV>("SteamAPI_GetHSteamPipe")(); client = F<PtrV>("SteamClient")();
            if (client == IntPtr.Zero || huser == 0 || pipe == 0) { status = "Steam is not initialized. Keep Steam running and own DR2C."; return false; }
            user = F<Iface4>("SteamAPI_ISteamClient_GetISteamUser")(client, huser, pipe, "SteamUser019");
            friends = F<Iface4>("SteamAPI_ISteamClient_GetISteamFriends")(client, huser, pipe, "SteamFriends015");
            matchmaking = F<Iface4>("SteamAPI_ISteamClient_GetISteamMatchmaking")(client, huser, pipe, "SteamMatchMaking009");
            utils = F<Iface3>("SteamAPI_ISteamClient_GetISteamUtils")(client, pipe, "SteamUtils008");
            if (user == IntPtr.Zero || friends == IntPtr.Zero || matchmaking == IntPtr.Zero || utils == IntPtr.Zero ||
                !F<BoolP>("SteamAPI_ISteamUser_BLoggedOn")(user) || F<U32P>("SteamAPI_ISteamUtils_GetAppID")(utils) != 252610) {
                status = "Steam account/AppID validation failed."; return false;
            }
            self = F<U64P>("SteamAPI_ISteamUser_GetSteamID")(user);
            if (!Individual(self)) { status = "No authenticated individual Steam identity."; return false; }
            Iface4 generic = F<Iface4>("SteamAPI_ISteamClient_GetISteamGenericInterface");
            sockets = generic(client, huser, pipe, "SteamNetworkingSockets013");
            netutils = generic(client, huser, pipe, "SteamNetworkingUtils004");
            if (sockets == IntPtr.Zero || netutils == IntPtr.Zero) { status = "Modern Steam networking interface is unavailable with this Steam integration."; return false; }
            byte[] identity = new byte[136];
            if (!M<TBoolBytes>(sockets, 21)(sockets, identity) || BitConverter.ToInt32(identity, 0) != 16 || BitConverter.ToInt32(identity, 4) != 8 ||
                BitConverter.ToUInt64(identity, 8) != self) { status = "Steam networking identity mismatch."; return false; }
            M<TFloat>(netutils, 7)(netutils, 1e10f); // InitRelayNetworkAccess
            M<TInt>(sockets, 22)(sockets);           // InitAuthentication
            status = "Steam ready. Invite a friend or open the lobby.";
            return true;
        } catch (MissingMethodException e) { status = e.Message; return false; }
    }
    static void Run() {
        F<VoidV>("SteamAPI_RunCallbacks")(); M<TVoid>(sockets, 41)(sockets);
        if (pendingCall != 0) {
            byte failed = 0;
            if (F<CallDone>("SteamAPI_ISteamUtils_IsAPICallCompleted")(utils, pendingCall, ref failed)) {
                ulong call = pendingCall; pendingCall = 0; busy = false;
                byte[] r = new byte[16]; byte bad = 0;
                if (failed == 0 && F<CallResult>("SteamAPI_ISteamUtils_GetAPICallResult")(utils, call, r, 16, 513, ref bad) && bad == 0 && BitConverter.ToInt32(r, 0) == 1) {
                    lobby = BitConverter.ToUInt64(r, 8); hosting = true;
                }
            }
        }
        auth = M<TIntBytes>(sockets, 23)(sockets, new byte[260]);
        relay = M<TIntBytes>(netutils, 1)(netutils, new byte[272]);
    }
    static bool Listen() {
        if (!hosting || listener != 0) return listener != 0;
        keepCallback = delegate (IntPtr ev) { };
        options = Marshal.AllocHGlobal(32);
        Marshal.WriteInt32(options, 0, 201); Marshal.WriteInt32(options, 4, 5); Marshal.WriteIntPtr(options, 8, Marshal.GetFunctionPointerForDelegate(keepCallback));
        Marshal.WriteInt32(options, 16, 104); Marshal.WriteInt32(options, 20, 1); Marshal.WriteInt32(options, 24, 0);
        listener = M<TListen>(sockets, 2)(sockets, 17, 2, options);
        return listener != 0;
    }
    static void Leave() {
        if (listener != 0) { M<TCloseListen>(sockets, 6)(sockets, listener); listener = 0; }
        if (lobby != 0) F<LobbyV>("SteamAPI_ISteamMatchmaking_LeaveLobby")(matchmaking, lobby);
        lobby = 0; hosting = false;
    }

    static bool Fingerprint() {
        string v = Environment.GetEnvironmentVariable("DRTC_ONLINE_FINGERPRINT");
        if (v == null || v.Length != 64) return false;
        foreach (char c in v) if ("0123456789abcdef".IndexOf(c) < 0) return false;
        return true;
    }
    static string B(bool v) { return v ? "true" : "false"; }

    public static int Start(string op, string account, string game) {
        string config = Environment.GetEnvironmentVariable("DRTC_ONLINE_CONFIG");
        saveDir = Path.Combine(config != null ? config : game, "..\\reports");
        api = LoadLibraryW(Path.Combine(game, "steam_api.dll"));
        if (api == IntPtr.Zero) { Console.Error.WriteLine("Steam API DLL unavailable"); return 2; }
        IntPtr initAt = GetProcAddress(api, "SteamAPI_Init"), shutdownAt = GetProcAddress(api, "SteamAPI_Shutdown");
        bool started = initAt != IntPtr.Zero && ((BoolV)Marshal.GetDelegateForFunctionPointer(initAt, typeof(BoolV)))();
        VoidV shutdown = shutdownAt == IntPtr.Zero ? null : (VoidV)Marshal.GetDelegateForFunctionPointer(shutdownAt, typeof(VoidV));
        try {
            if (op.StartsWith("cloud-")) return started ? Cloud(op, account, config != null ? config : Path.Combine(game, "..\\config")) : 10;
            bool hostTest = op == "host-test", created = false, listening = false;
            if (started && Fingerprint()) { available = InitSteam(); Log(status); }
            else Log(started ? "Launch from the Online Mod folder to verify the installed mod pack." : "SteamAPI_Init failed in the standalone probe.");
            for (int i = 0; available && i < 1000; i++) {
                bool had = lobby != 0;
                Run();
                if (!had && lobby != 0) { created = true; listening = Listen(); }
                bool ready = auth == Current && relay == Current;
                if (hostTest && lobby == 0 && !busy && i % 25 == 0 && ready) {
                    pendingCall = F<CreateLobbyF>("SteamAPI_ISteamMatchmaking_CreateLobby")(matchmaking, 0, 4); busy = pendingCall != 0;
                }
                if (!hostTest && ready) break;
                if (hostTest && listening) break;
                Thread.Sleep(20);
            }
            int limit = lobby != 0 ? F<LobbyI>("SteamAPI_ISteamMatchmaking_GetLobbyMemberLimit")(matchmaking, lobby) : 0;
            bool passed = available && auth == Current && relay == Current && (!hostTest || (listening && lobby != 0 && limit == 4));
            try {
                Directory.CreateDirectory(saveDir);
                File.WriteAllText(Path.Combine(saveDir, "online-probe.json"),
                    "{\n \"interfaces_available\":" + B(available) + ",\n \"self_steam_id\":\"" + self + "\",\n \"auth_status\":" + auth +
                    ",\n \"relay_status\":" + relay + ",\n \"private_lobby_created\":" + B(created) + ",\n \"private_listener_created\":" + B(listening) +
                    ",\n \"lobby_id\":\"" + lobby + "\",\n \"playable_online\":false\n}\n");
            } catch (Exception) { }
            if (available) Leave();
            return passed ? 0 : (available ? 4 : 3);
        } finally { if (started && shutdown != null) shutdown(); }
    }

    // The online profile in Steam Cloud: one file, drtc_online_profile_v1.bin (Steam picks the account's space)
    static int Cloud(string op, string account, string config) {
        const string key = "drtc_online_profile_v1.bin";
        const int maxBytes = 8 * 1024 * 1024;
        if (!InitSteam()) return 10;
        if (op == "cloud-account") { Console.WriteLine(self); return 0; }
        bool status = op == "cloud-status";
        ulong wanted;
        if (!status && (!ulong.TryParse(account, out wanted) || wanted != self)) return 10;
        IntPtr store;
        try { store = F<Iface4>("SteamAPI_ISteamClient_GetISteamRemoteStorage")(client, huser, pipe, "STEAMREMOTESTORAGE_INTERFACE_VERSION014"); }
        catch (MissingMethodException) { return 10; }
        ulong total, free;
        try {
            if (store == IntPtr.Zero || !F<BoolP>("SteamAPI_ISteamRemoteStorage_IsCloudEnabledForAccount")(store) ||
                !F<BoolP>("SteamAPI_ISteamRemoteStorage_IsCloudEnabledForApp")(store) ||
                !F<Quota>("SteamAPI_ISteamRemoteStorage_GetQuota")(store, out total, out free) || total == 0) return 10;
        } catch (MissingMethodException) { return 10; }
        if (status) { Console.WriteLine("Steam Cloud enabled, quota " + total + " bytes, available " + free + " bytes"); return 0; }
        bool present = F<FileB>("SteamAPI_ISteamRemoteStorage_FileExists")(store, key);
        int len = present ? F<FileI>("SteamAPI_ISteamRemoteStorage_GetFileSize")(store, key) : 0;
        if (present && (len < 1 || len > maxBytes)) return 11;
        byte[] bytes = new byte[len];
        if (present && F<FileRead>("SteamAPI_ISteamRemoteStorage_FileRead")(store, key, bytes, len) != len) return 11;
        string folder = Path.Combine(config, "..\\cloud");
        string remote = Path.Combine(folder, "remote.bin"), local = Path.Combine(folder, "local.bin");
        try {
            if (op == "cloud-pull") {
                if (!present) return 2;
                File.WriteAllBytes(remote, bytes);
                return 0;
            }
            // cloud-push: the copy read before must still be what Steam holds, then the new one replaces it
            if (File.Exists(remote)) {
                byte[] expected = File.ReadAllBytes(remote);
                if (!present || expected.Length != len) return 12;
                for (int i = 0; i < len; i++) if (expected[i] != bytes[i]) return 12;
            } else if (present) return 12;
            if (!File.Exists(local)) return 11;
            byte[] next = File.ReadAllBytes(local);
            if (next.Length < 1 || next.Length > maxBytes || (ulong)next.Length > free + (ulong)len) return 11;
            return F<FileWrite>("SteamAPI_ISteamRemoteStorage_FileWrite")(store, key, next, next.Length) ? 0 : 11;
        } catch (IOException) { return 11; } catch (UnauthorizedAccessException) { return 11; }
    }
}
'@
exit [DrtSteamProbe]::Start($Op,$Account,$Game)
