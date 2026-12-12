// Windows 11 process-state object: the kernel reverses this object's freeze
// when its final handle closes, including on abrupt controller termination.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class LockedInStateChange {
    [StructLayout(LayoutKind.Sequential)]
    struct FileTime { public uint Low, High; }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out FileTime creation,
        out FileTime exit, out FileTime kernel, out FileTime user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")]
    static extern int NtCreateProcessStateChange(out IntPtr state, uint access,
        IntPtr attributes, IntPtr process, ulong reserved);
    [DllImport("ntdll.dll")]
    static extern int NtChangeProcessState(IntPtr state, IntPtr process, int operation,
        IntPtr information, UIntPtr length, ulong reserved);

    public static IntPtr Freeze(int pid, long expectedStartTicks) {
        // Query and freeze via the same retained process handle, so PID reuse
        // between snapshot and action cannot affect a different process.
        IntPtr process = OpenProcess(0x0800 | 0x0200 | 0x1000, false, pid);
        if (process == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr state = IntPtr.Zero;
        try {
            FileTime created, exited, kernel, user;
            if (!GetProcessTimes(process, out created, out exited, out kernel, out user))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            long fileTime = ((long)created.High << 32) | created.Low;
            if (DateTime.FromFileTimeUtc(fileTime).Ticks != expectedStartTicks)
                throw new InvalidOperationException("Process identity changed.");
            int status = NtCreateProcessStateChange(out state, 0x02000000,
                IntPtr.Zero, process, 0);
            if (status < 0) throw new InvalidOperationException("State object creation failed: 0x" + status.ToString("X8"));
            status = NtChangeProcessState(state, process, 0, IntPtr.Zero, UIntPtr.Zero, 0);
            if (status < 0) throw new InvalidOperationException("Process pause failed: 0x" + status.ToString("X8"));
            IntPtr retained = state;
            state = IntPtr.Zero;
            return retained;
        } finally {
            if (state != IntPtr.Zero) CloseHandle(state);
            CloseHandle(process);
        }
    }

    public static void Release(IntPtr state) {
        if (state != IntPtr.Zero && !CloseHandle(state))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
