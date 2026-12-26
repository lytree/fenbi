using System.Runtime.InteropServices;
using System.Runtime.CompilerServices;
namespace QBank.Lecture.Assistant;

// Raw IDispatch is used deliberately: dynamic COM RCWs require runtime code generation,
// unavailable under NativeAOT. The interface is called directly through its standard ABI.
internal unsafe sealed class Dispatch : IDisposable
{
    private nint ptr;
    private static readonly Guid IID = new("00020400-0000-0000-C000-000000000046");
    internal Dispatch(nint value) { ptr=value!=0?value:throw new InvalidOperationException("COM returned no object."); }
    [StructLayout(LayoutKind.Explicit,Size=24)]
    private struct Variant
    {
        [FieldOffset(0)] internal ushort vt;
        [FieldOffset(8)] internal int i4;
        [FieldOffset(8)] internal long i8;
        [FieldOffset(8)] internal float r4;
        [FieldOffset(8)] internal double r8;
        [FieldOffset(8)] internal short i2;
        [FieldOffset(8)] internal nint data;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Parameters { public Variant* values; public int* named; public uint count,namedCount; }
    [DllImport("ole32.dll",ExactSpelling=true)] private static extern int CLSIDFromProgID(char* progid,Guid* clsid);
    [DllImport("oleaut32.dll",ExactSpelling=true)] private static extern int GetActiveObject(Guid* clsid,nint reserved,nint* result);
    [DllImport("oleacc.dll",ExactSpelling=true)] private static extern int AccessibleObjectFromWindow(nint hwnd,uint objectId,Guid* iid,nint* result);
    [DllImport("ole32.dll",ExactSpelling=true)] private static extern int CoCreateInstance(Guid* clsid,nint outer,uint context,Guid* iid,nint* result);
    [DllImport("ole32.dll",ExactSpelling=true)] internal static extern int CoInitializeEx(nint reserved,uint mode);
    [DllImport("ole32.dll",ExactSpelling=true)] internal static extern void CoUninitialize();
    [DllImport("oleaut32.dll",ExactSpelling=true)] private static extern nint SysAllocString(char* text);
    [DllImport("oleaut32.dll",ExactSpelling=true)] private static extern int VariantClear(Variant* value);
    internal static Dispatch Create(string name)
    {
        if(name is not ("KWPP.Application" or "PowerPoint.Application"))throw new ArgumentException("Unsupported Office host.");
        Guid clsid;Guid iid=IID; nint result=0;
        fixed(char* s=name) Check(CLSIDFromProgID(s,&clsid));
        Check(CoCreateInstance(&clsid,0,5,&iid,&result));return new(result);
    }
    // Observe a running server only. Never CoCreateInstance from the resident watcher.
    internal static Dispatch Active(string name)
    {
        if(name is not ("KWPP.Application" or "PowerPoint.Application"))throw new ArgumentException("Unsupported Office host.");
        Guid clsid;Guid iid=IID;nint unknown=0,result=0;
        fixed(char* s=name)Check(CLSIDFromProgID(s,&clsid));
        Check(GetActiveObject(&clsid,0,&unknown));
        if(unknown==0)throw new InvalidOperationException("Office is not running.");
        try{var query=(delegate* unmanaged[Stdcall]<nint,Guid*,nint*,int>)(*(nint**)unknown)[0];Check(query(unknown,&iid,&result));return new(result);}
        finally{var release=(delegate* unmanaged[Stdcall]<nint,uint>)(*(nint**)unknown)[2];release(unknown);}
    }
    internal static Dispatch NativeObject(nint hwnd)
    {
        Guid iid=IID;nint result=0;Check(AccessibleObjectFromWindow(hwnd,0xfffffff0,&iid,&result));return new(result);
    }
    static void Check(int h) { if(h<0) throw new InvalidOperationException($"COM HRESULT 0x{h:X8}"); }
    internal object? Call(string name, params object[] args) => Invoke(name,3,args);
    internal void Put(string name,object value) => Invoke(name,4,[value]);
    internal Dispatch Object(string name,params object[] args) => Call(name,args) as Dispatch??throw new InvalidOperationException(name+": COM object unavailable.");
    // COM defines identity by the controlling IUnknown, not a transient IDispatch wrapper.
    internal bool SameIdentity(Dispatch other)
    {
        if(ptr==0||other.ptr==0)return false;
        Guid iid=new("00000000-0000-0000-C000-000000000046");nint a=0,b=0;
        try
        {
            var qa=(delegate* unmanaged[Stdcall]<nint,Guid*,nint*,int>)(*(nint**)ptr)[0];
            var qb=(delegate* unmanaged[Stdcall]<nint,Guid*,nint*,int>)(*(nint**)other.ptr)[0];
            Check(qa(ptr,&iid,&a));Check(qb(other.ptr,&iid,&b));return a!=0&&a==b;
        }
        finally
        {
            if(a!=0)((delegate* unmanaged[Stdcall]<nint,uint>)(*(nint**)a)[2])(a);
            if(b!=0)((delegate* unmanaged[Stdcall]<nint,uint>)(*(nint**)b)[2])(b);
        }
    }
    internal int Number(string name) => Convert.ToInt32(Call(name));
    internal string Text(string name) => Call(name) as string??"";
    private object? Invoke(string name,ushort flags,object[] args)
    {
        if(ptr==0)throw new ObjectDisposedException(nameof(Dispatch));
        var table=*(nint**)ptr;
        var ids=(delegate* unmanaged[Stdcall]<nint,Guid*,char**,uint,uint,int*,int>)table[5];
        var invoke=(delegate* unmanaged[Stdcall]<nint,int,Guid*,uint,ushort,Parameters*,Variant*,nint,nint,int>)table[6];
        Guid blank=Guid.Empty;int id=0;
        fixed(char* s=name){char* n=s;Check(ids(ptr,&blank,&n,1,0x0409,&id));}
        Variant* values=stackalloc Variant[args.Length];
        for(int i=0;i<args.Length;i++)values[i]=default;
        int propertyPut=-3; Variant result=default;
        try
        {
            for(int i=0;i<args.Length;i++)
            {
                var a=args[args.Length-1-i];
                if(a is int number){values[i].vt=3;values[i].i4=number;}
                else if(a is string text){fixed(char* s=text){values[i].vt=8;values[i].data=SysAllocString(s);}}
                else throw new ArgumentException("Unsupported COM argument");
            }
            Parameters p=new(){values=values,count=(uint)args.Length,named=flags==4?&propertyPut:null,namedCount=flags==4?1u:0u};
            var h=invoke(ptr,id,&blank,0x0409,flags,&p,&result,0,0);
            Check(h);
            if(result.vt==9&&result.data!=0){var pdisp=result.data;result=default;return new Dispatch(pdisp);}
            return result.vt switch{0 or 1=>null,2=>result.i2,3 or 22=>result.i4,19=>unchecked((uint)result.i4),20=>result.i8,21=>unchecked((ulong)result.i8),4=>result.r4,5=>result.r8,8=>Marshal.PtrToStringBSTR(result.data),11=>result.i2!=0,_=>throw new InvalidOperationException($"Unsupported COM VARIANT {result.vt} for {name}")};
        }
        finally {VariantClear(&result);for(int i=0;i<args.Length;i++)VariantClear(values+i);}
    }
    public void Dispose(){var p=ptr;ptr=0;if(p!=0){var release=(delegate* unmanaged[Stdcall]<nint,uint>)(*(nint**)p)[2];release(p);} }
}
