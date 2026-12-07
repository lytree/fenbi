using System.Diagnostics;
using System.Text;

namespace QBank.Rendering;

public sealed record ProcessRunResult(int ExitCode, string StandardOutput, string StandardError);

public interface IRendererProcess
{
    Task<ProcessRunResult> RunAsync(string executable, IReadOnlyList<string> arguments,
        string workingDirectory, IReadOnlyDictionary<string, string>? environment,
        int timeoutSeconds, CancellationToken cancellationToken);
}

public sealed class RendererProcess : IRendererProcess
{
    public async Task<ProcessRunResult> RunAsync(string executable, IReadOnlyList<string> arguments,
        string workingDirectory, IReadOnlyDictionary<string, string>? environment,
        int timeoutSeconds, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(executable) || !File.Exists(executable))
            throw new RenderingUnavailableException("渲染器未安装");
        Directory.CreateDirectory(workingDirectory);
        var start = new ProcessStartInfo
        {
            FileName = executable,
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        start.EnvironmentVariables["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1";
        if (environment is not null)
            foreach (var (key, value) in environment) start.EnvironmentVariables[key] = value;

        using var process = new Process { StartInfo = start };
        if (!process.Start()) throw new RenderingUnavailableException("渲染器启动失败");
        process.StandardInput.Close();
        var outputTask = ReadLimitedAsync(process.StandardOutput, 64_000);
        var errorTask = ReadLimitedAsync(process.StandardError, 64_000);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(timeoutSeconds, 1, 600)));
        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            TryKill(process);
            await process.WaitForExitAsync(CancellationToken.None);
            throw new TimeoutException("渲染超时");
        }
        catch (OperationCanceledException)
        {
            TryKill(process);
            throw;
        }
        var output = await outputTask;
        var error = await errorTask;
        return new ProcessRunResult(process.ExitCode, output, error);
    }

    private static async Task<string> ReadLimitedAsync(StreamReader reader, int maxChars)
    {
        var buffer = new char[4096];
        var builder = new StringBuilder();
        while (true)
        {
            var count = await reader.ReadAsync(buffer);
            if (count == 0) break;
            if (builder.Length < maxChars)
                builder.Append(buffer, 0, Math.Min(count, maxChars - builder.Length));
        }
        return builder.ToString();
    }

    private static void TryKill(Process process)
    {
        try { process.Kill(entireProcessTree: true); } catch { /* 进程可能已经退出 */ }
    }
}
