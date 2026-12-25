using System.Runtime.InteropServices;
namespace QBank.Lecture;

internal static class Dpapi
{
    [StructLayout(LayoutKind.Sequential)] private struct Blob{public int Size;public IntPtr Data;}
    [DllImport("crypt32.dll",SetLastError=true,CharSet=CharSet.Unicode)] [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(ref Blob input,string? desc,IntPtr entropy,IntPtr reserved,IntPtr prompt,int flags,out Blob output);
    [DllImport("crypt32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(ref Blob input,IntPtr desc,IntPtr entropy,IntPtr reserved,IntPtr prompt,int flags,out Blob output);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr ptr);
    private static byte[] Run(byte[] data,bool protect)
    {
        var ptr=Marshal.AllocHGlobal(data.Length);Blob b=new(){Data=ptr,Size=data.Length};Blob o=default;
        try
        {
            Marshal.Copy(data,0,ptr,data.Length);
            bool ok=protect?CryptProtectData(ref b,null,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,1,out o):CryptUnprotectData(ref b,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,1,out o);
            if(!ok)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            byte[] bytes=new byte[o.Size];Marshal.Copy(o.Data,bytes,0,o.Size);return bytes;
        }
        finally{Marshal.FreeHGlobal(ptr);if(o.Data!=IntPtr.Zero)LocalFree(o.Data);}
    }
    public static byte[] Protect(byte[] b)=>Run(b,true);
    public static byte[] Unprotect(byte[] b)=>Run(b,false);
}
