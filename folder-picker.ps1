Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$code = @'
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class FolderPicker
{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogRCW { }

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
        void GetResults(out IntPtr ppenum);
        void GetSelectedItems(out IntPtr ppsai);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem shellItem);

    private const uint FOS_PICKFOLDERS = 0x20;
    private const uint FOS_FORCEFILESYSTEM = 0x40;
    private const uint SIGDN_FILESYSPATH = 0x80058000;

    public static string SelfTest()
    {
        var dlg = (IFileOpenDialog)new FileOpenDialogRCW();
        uint opts;
        dlg.GetOptions(out opts);
        dlg.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        dlg.SetTitle("selftest");
        dlg.SetOkButtonLabel("ok");
        Guid iid = typeof(IShellItem).GUID;
        IShellItem folder;
        SHCreateItemFromParsingName(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), IntPtr.Zero, ref iid, out folder);
        if (folder != null) dlg.SetFolder(folder);
        return "SELFTEST_OK";
    }

    public static string Pick(string title, string initial, IntPtr owner)
    {
        var dlg = (IFileOpenDialog)new FileOpenDialogRCW();
        uint opts;
        dlg.GetOptions(out opts);
        dlg.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);
        dlg.SetOkButtonLabel("\u9009\u62e9\u6b64\u6587\u4ef6\u5939");

        if (!string.IsNullOrEmpty(initial) && Directory.Exists(initial))
        {
            try
            {
                Guid iid = typeof(IShellItem).GUID;
                IShellItem folder;
                SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out folder);
                if (folder != null) dlg.SetFolder(folder);
            }
            catch { }
        }

        int hr = dlg.Show(owner);
        if (hr != 0) return null;

        IShellItem result;
        dlg.GetResult(out result);
        string path;
        result.GetDisplayName(SIGDN_FILESYSPATH, out path);
        return path;
    }
}
'@

Add-Type -TypeDefinition $code -Language CSharp

if ($env:PICK_TEST -eq "1") {
    [Console]::Out.WriteLine("COMPILE_OK")
    exit 0
}

if ($env:PICK_DRYRUN -eq "1") {
    try {
        [Console]::Out.WriteLine([FolderPicker]::SelfTest())
    }
    catch {
        [Console]::Out.WriteLine("DRYRUN_ERR:" + $_.Exception.Message)
    }
    exit 0
}

$title = $env:PICK_TITLE
if (-not $title) { $title = "Select a folder" }

$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = "None"
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.StartPosition = "Manual"
$owner.Location = New-Object System.Drawing.Point(-3000, -3000)
$owner.Show()

try {
    $picked = [FolderPicker]::Pick($title, $env:PICK_INITIAL, $owner.Handle)
    if ($picked) { [Console]::Out.WriteLine("PICKED:" + $picked) }
    else { [Console]::Out.WriteLine("CANCELLED") }
}
catch {
    [Console]::Out.WriteLine("ERROR:" + $_.Exception.Message)
}
finally {
    try { $owner.Close(); $owner.Dispose() } catch { }
}
