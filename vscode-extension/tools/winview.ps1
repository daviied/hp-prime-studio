# winview.ps1 - stream the HP Prime Virtual Calculator window and pass input to it.
#
# Talks JSON lines. stdout:
#   {"t":"frame","w":W,"h":H,"png":"<base64>"}  when the window content changes
#   {"t":"state","running":false}                when there is no emulator window
# stdin:
#   {"t":"mouse","a":"down|up|move","x":X,"y":Y}  client coordinates
#   {"t":"key","a":"down|up","vk":VK}
#   {"t":"char","c":CODE}                         a typed character, e.g. (
#   {"t":"pause"} / {"t":"resume"} / {"t":"refresh"}
#
# Input is posted as window messages, so it works while the desktop is
# locked or the window is behind others; nothing moves the real mouse.
param([string]$ProcessName = 'HPPrime', [int]$IntervalMs = 80)
$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;

public static class WinView {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint flags);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

    const uint PW_CLIENTONLY = 1, PW_RENDERFULLCONTENT = 2;
    const uint WM_MOUSEMOVE = 0x200, WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202;
    const uint WM_KEYDOWN = 0x100, WM_KEYUP = 0x101, WM_CHAR = 0x102;
    const int MK_LBUTTON = 1;

    static readonly object Gate = new object();
    static IntPtr hwnd = IntPtr.Zero;
    static string procName;
    static bool paused, buttonDown, forceFrame;
    static byte[] lastHash;
    static bool lastRunning = true;

    static IntPtr FindWindow() {
        if (hwnd != IntPtr.Zero && IsWindow(hwnd)) return hwnd;
        hwnd = IntPtr.Zero;
        foreach (var p in Process.GetProcessesByName(procName)) {
            if (p.MainWindowHandle != IntPtr.Zero) { hwnd = p.MainWindowHandle; break; }
        }
        return hwnd;
    }

    static void Emit(string json) {
        lock (Gate) { Console.Out.Write(json + "\n"); Console.Out.Flush(); }
    }

    // One capture; emits a frame if the picture changed.
    static void Tick() {
        IntPtr h = FindWindow();
        if (h == IntPtr.Zero) {
            if (lastRunning) { Emit("{\"t\":\"state\",\"running\":false}"); lastRunning = false; lastHash = null; }
            return;
        }
        lastRunning = true;
        if (IsIconic(h)) ShowWindow(h, 4);   // SW_SHOWNOACTIVATE: a minimized window has nothing to capture
        RECT r; GetClientRect(h, out r);
        int w = r.R - r.L, hgt = r.B - r.T;
        if (w <= 0 || hgt <= 0) return;
        using (var bmp = new Bitmap(w, hgt, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(bmp)) {
                IntPtr dc = g.GetHdc();
                try { PrintWindow(h, dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT); } finally { g.ReleaseHdc(dc); }
            }
            var data = bmp.LockBits(new Rectangle(0, 0, w, hgt), ImageLockMode.ReadOnly, bmp.PixelFormat);
            byte[] raw = new byte[data.Stride * hgt];
            Marshal.Copy(data.Scan0, raw, 0, raw.Length);
            bmp.UnlockBits(data);
            byte[] hash;
            using (var md5 = MD5.Create()) hash = md5.ComputeHash(raw);
            bool same = lastHash != null && Convert.ToBase64String(hash) == Convert.ToBase64String(lastHash);
            if (same && !forceFrame) return;
            forceFrame = false;
            lastHash = hash;
            using (var ms = new MemoryStream()) {
                bmp.Save(ms, ImageFormat.Png);
                Emit("{\"t\":\"frame\",\"w\":" + w + ",\"h\":" + hgt + ",\"png\":\"" + Convert.ToBase64String(ms.ToArray()) + "\"}");
            }
        }
    }

    // Post a mouse message to the child window under the point (Qt may use
    // native child windows, e.g. for the LCD).
    static void Mouse(string a, int x, int y) {
        IntPtr h = FindWindow();
        if (h == IntPtr.Zero) return;
        var pt = new POINT { X = x, Y = y };
        IntPtr target = ChildWindowFromPointEx(h, pt, 0);
        if (target == IntPtr.Zero) target = h;
        if (target != h) { ClientToScreen(h, ref pt); ScreenToClient(target, ref pt); }
        IntPtr lp = (IntPtr)((pt.Y << 16) | (pt.X & 0xFFFF));
        if (a == "down") { buttonDown = true; PostMessage(target, WM_LBUTTONDOWN, (IntPtr)MK_LBUTTON, lp); }
        else if (a == "up") { buttonDown = false; PostMessage(target, WM_LBUTTONUP, IntPtr.Zero, lp); }
        else PostMessage(target, WM_MOUSEMOVE, (IntPtr)(buttonDown ? MK_LBUTTON : 0), lp);
    }

    static void Key(string a, int vk) {
        IntPtr h = FindWindow();
        if (h == IntPtr.Zero) return;
        uint scan = MapVirtualKey((uint)vk, 0);
        bool ext = vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 || vk == 0x2D || vk == 0x2E || vk == 0x24 || vk == 0x23 || vk == 0x21 || vk == 0x22;
        long lp = 1 | (scan << 16) | (ext ? (1L << 24) : 0);
        if (a == "up") lp |= (1L << 30) | (1L << 31);
        PostMessage(h, a == "up" ? WM_KEYUP : WM_KEYDOWN, (IntPtr)vk, (IntPtr)lp);
    }

    static void Char(int c) {
        IntPtr h = FindWindow();
        if (h != IntPtr.Zero && c > 0) PostMessage(h, WM_CHAR, (IntPtr)c, (IntPtr)1);
    }

    static int Num(string json, string key) {
        int i = json.IndexOf("\"" + key + "\":");
        if (i < 0) return 0;
        i += key.Length + 3;
        int j = i;
        while (j < json.Length && (char.IsDigit(json[j]) || json[j] == '-')) j++;
        int v; int.TryParse(json.Substring(i, j - i), out v);
        return v;
    }

    static string Str(string json, string key) {
        int i = json.IndexOf("\"" + key + "\":\"");
        if (i < 0) return "";
        i += key.Length + 4;
        int j = json.IndexOf('"', i);
        return j < 0 ? "" : json.Substring(i, j - i);
    }

    static void ReadInput() {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
            try {
                string t = Str(line, "t");
                if (t == "mouse") Mouse(Str(line, "a"), Num(line, "x"), Num(line, "y"));
                else if (t == "key") Key(Str(line, "a"), Num(line, "vk"));
                else if (t == "char") Char(Num(line, "c"));
                else if (t == "pause") paused = true;
                else if (t == "resume") { paused = false; forceFrame = true; }
                else if (t == "refresh") { forceFrame = true; lastRunning = true; }
            } catch (Exception) { }
        }
        Environment.Exit(0);   // VS Code closed the pipe
    }

    public static void Run(string name, int intervalMs) {
        procName = name;
        // Per-monitor aware, so sizes and click positions are real pixels
        // (the emulator is per-monitor aware too).
        try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch (Exception) { }
        var reader = new Thread(ReadInput) { IsBackground = true };
        reader.Start();
        while (true) {
            if (!paused) { try { Tick(); } catch (Exception) { hwnd = IntPtr.Zero; } }
            Thread.Sleep(intervalMs);
        }
    }
}
'@

[WinView]::Run($ProcessName, $IntervalMs)
