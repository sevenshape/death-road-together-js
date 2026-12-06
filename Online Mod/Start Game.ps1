param([Parameter(Mandatory)][string]$Exe,[string]$Dll='',[ValidateSet('normal','minimized','hidden')][string]$Show='normal',[int]$WaitMs=15000)
# Starts the game with the JS host already in it (step 39): the game's process is created suspended, loads
# <game>\dr_online.dll (the Frida Gadget, which runs drt-online.js) from a thread of ours, and is resumed only
# once the script says it's ready (it sets the event Local\drt-js-ready-<pid>) or after -WaitMs. So the JS is
# there before the game's first instruction and before the feature pack's code loads anything; the feature
# pack's own LoadLibrary of dr_online.dll later just gets the module already loaded. No -Dll, or no such
# file: the game starts plainly. Prints the game's process id (last line; "note: ..." lines before it). The game is 32-bit, so this runs in 32-bit
# PowerShell (it starts that itself): LoadLibraryW is at the same address in both. The game inherits this
# process's environment.
$ErrorActionPreference='Stop'
if([IntPtr]::Size -ne 4){
    $ps=Join-Path $env:SystemRoot 'SysWOW64\WindowsPowerShell\v1.0\powershell.exe'
    $pass=@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$PSCommandPath,'-Exe',$Exe,'-Show',$Show,'-WaitMs',$WaitMs)
    if($Dll){$pass+=@('-Dll',$Dll)} # (an empty argument breaks -File's parameter passing)
    & $ps @pass
    exit $LASTEXITCODE
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DrtStartGame {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO { public int cb; public string reserved, desktop, title; public int x, y, w, h, xChars, yChars, fill, flags;
        public short show, reserved2; public IntPtr reserved3, stdIn, stdOut, stdErr; }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr process, thread; public int pid, tid; }
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr VirtualAllocEx(IntPtr p, IntPtr at, int size, int type, int protect);
    [DllImport("kernel32", SetLastError = true)] static extern bool WriteProcessMemory(IntPtr p, IntPtr at, byte[] data, int size, out int written);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateRemoteThread(IntPtr p, IntPtr sa, int stack, IntPtr start, IntPtr arg, int flags, out int tid);
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
    [DllImport("kernel32", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateEventW(IntPtr sa, bool manual, bool initial, string name);
    [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr h, int ms);
    [DllImport("kernel32")] static extern int WaitForMultipleObjects(int n, IntPtr[] h, bool all, int ms);
    [DllImport("kernel32")] static extern bool GetExitCodeThread(IntPtr h, out int code);
    [DllImport("kernel32")] static extern int ResumeThread(IntPtr h);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);

    // returns the game's process id; notes go to `note`
    public static int Start(string exe, string dir, string dll, short show, int waitMs, StringBuilder note) {
        var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(si); si.flags = 1; si.show = show; // STARTF_USESHOWWINDOW
        PROCESS_INFORMATION pi;
        bool inject = !string.IsNullOrEmpty(dll) && System.IO.File.Exists(dll);
        if (!CreateProcessW(exe, new StringBuilder("\"" + exe + "\""), IntPtr.Zero, IntPtr.Zero, false, inject ? 4 : 0, IntPtr.Zero, dir, ref si, out pi))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "starting " + exe);
        try {
            if (!inject) return pi.pid;
            IntPtr ready = CreateEventW(IntPtr.Zero, true, false, "Local\\drt-js-ready-" + pi.pid);
            try {
                byte[] path = Encoding.Unicode.GetBytes(dll + "\0");
                IntPtr at = VirtualAllocEx(pi.process, IntPtr.Zero, path.Length, 0x3000, 4); // MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE
                int written, tid;
                IntPtr load = GetProcAddress(GetModuleHandleW("kernel32.dll"), "LoadLibraryW");
                IntPtr thread = IntPtr.Zero;
                if (at != IntPtr.Zero && WriteProcessMemory(pi.process, at, path, path.Length, out written))
                    thread = CreateRemoteThread(pi.process, IntPtr.Zero, 0, load, at, 0, out tid);
                if (thread == IntPtr.Zero) { note.Append("could not load the JS host into the game (error " + Marshal.GetLastWin32Error() + "); it starts without it"); return pi.pid; }
                int module = 0;
                // the loading thread first initializes the process (the game's own DLLs), then loads the Gadget
                if (WaitForSingleObject(thread, waitMs) != 0) note.Append("the JS host is still loading; ");
                else if (GetExitCodeThread(thread, out module) && module == 0) note.Append("the JS host did not load; ");
                CloseHandle(thread);
                if (module != 0 && ready != IntPtr.Zero && WaitForMultipleObjects(2, new[] { ready, pi.process }, false, waitMs) != 0)
                    note.Append("the JS host did not say it was ready in " + waitMs + " ms; ");
            } finally { if (ready != IntPtr.Zero) CloseHandle(ready); }
            return pi.pid;
        } finally {
            ResumeThread(pi.thread);
            CloseHandle(pi.thread); CloseHandle(pi.process);
        }
    }
}
'@
$exePath=[IO.Path]::GetFullPath($Exe)
$dllPath=if($Dll){[IO.Path]::GetFullPath($Dll)}else{''}
$note=[Text.StringBuilder]::new()
$shows=@{normal=1;minimized=7;hidden=0} # SW_SHOWNORMAL, SW_SHOWMINNOACTIVE, SW_HIDE
$id=[DrtStartGame]::Start($exePath,[IO.Path]::GetDirectoryName($exePath),$dllPath,[int16]$shows[$Show],$WaitMs,$note)
if($note.Length){"note: $note"} # (stdout: Windows PowerShell can turn a native command's stderr into an error)
$id
