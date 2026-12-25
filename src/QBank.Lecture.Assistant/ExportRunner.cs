using System.Diagnostics;
using QBank.Lecture;
namespace QBank.Lecture.Assistant;
internal sealed class ExportRunner : IDisposable
{
    Process? worker;
    internal bool Running=>worker is not null;
    internal async Task<ExportResult> Run(ExportRequest request)
    {
        if(worker!=null)throw new InvalidOperationException("已有导出任务");
        string exe=Path.Combine(AppContext.BaseDirectory,"export","QBank.Lecture.Export.exe");
        if(!File.Exists(exe))throw new InvalidOperationException("未安装按需导出组件；可使用 Web 导出 PPTX");
        var config=new ProcessStartInfo(exe){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,WorkingDirectory=Path.GetDirectoryName(exe)!};
        config.ArgumentList.Add("--export-stdin-v1");
        using var p=Process.Start(config)??throw new IOException("无法启动导出进程");
        worker=p;
        try
        {
            var output=p.StandardOutput.ReadToEndAsync();var error=p.StandardError.ReadToEndAsync();
            ExportWire.WriteRequest(p.StandardInput.BaseStream,request);
            await p.WaitForExitAsync().ConfigureAwait(false);
            var content=(await output.ConfigureAwait(false)).Trim();await error.ConfigureAwait(false);
            if(content.Length>ExportWire.MaxBytes||content.Length==0)throw new IOException("导出进程没有有效响应");
            var result=ExportWire.ParseResult(content);
            if(p.ExitCode!=0&&result.Ok)throw new IOException("导出进程失败");
            return result;
        }
        finally{worker=null;}
    }
    internal void Cancel(){try{var p=worker;if(p!=null&&!p.HasExited){p.StandardInput.BaseStream.WriteByte(1);p.StandardInput.BaseStream.Flush();}}catch{}}
    public void Dispose()=>Cancel();
}