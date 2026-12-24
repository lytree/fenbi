using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
namespace QBank.Lecture;

public record PendingDraft(Scope Scope, int BaseRev, AnnotationDoc Payload);
public sealed class DraftStore
{
    private readonly string folder;
    public DraftStore(string root,Uri server,string account)
    {
        if(string.IsNullOrWhiteSpace(account))throw new ArgumentException("缺少稳定账号标识");
        var owner=Hex(server.GetLeftPart(UriPartial.Authority)+"\n"+account);
        folder=Path.Combine(root,owner);
    }
    private static string Hex(string value)=>Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    public string FileFor(Scope scope)=>Path.Combine(folder,Hex(JsonSerializer.Serialize(scope,Contract.Json))+".pending");
    public PendingDraft? Load(Scope scope)
    {
        var path=FileFor(scope);if(!File.Exists(path))return null;
        var p=JsonSerializer.Deserialize<PendingDraft>(Dpapi.Unprotect(File.ReadAllBytes(path)),Contract.Json)??throw new InvalidDataException("本机草稿损坏");
        if(p.Scope!=scope)throw new InvalidDataException("本机草稿作用域不符");
        return p;
    }
    public void Save(Scope scope,int rev,AnnotationDoc payload)
    {
        Directory.CreateDirectory(folder);var file=FileFor(scope);var temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            var bytes=Dpapi.Protect(JsonSerializer.SerializeToUtf8Bytes(new PendingDraft(scope,rev,payload),Contract.Json));
            using(var fs=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){fs.Write(bytes);fs.Flush(true);}
            File.Move(temp,file,true);
        }
        finally {if(File.Exists(temp))File.Delete(temp);}
    }
    public void Remove(Scope scope){var file=FileFor(scope);if(File.Exists(file))File.Delete(file);}
}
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
