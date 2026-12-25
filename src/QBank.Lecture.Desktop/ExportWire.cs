using System.Text.Json;
using System.Text.Json.Serialization;
namespace QBank.Lecture;

public sealed record ExportRequest(string Origin,string AccountId,string Identifier,string AccessToken,long ExpiresAt,string PaperGid,string QuestionGid,bool Answers,bool Steps,string Host,string Output,bool Overwrite);
public sealed record ExportResult(bool Ok,int Pages,string Message);
[JsonSerializable(typeof(ExportRequest))]
[JsonSerializable(typeof(ExportResult))]
internal partial class ExportJson : JsonSerializerContext { }

internal static class ExportWire
{
    internal const int MaxBytes=64*1024;
    internal static void WriteRequest(Stream stream,ExportRequest value)
    {
        var bytes=JsonSerializer.SerializeToUtf8Bytes(value,ExportJson.Default.ExportRequest);
        if(bytes.Length>MaxBytes)throw new InvalidDataException("导出请求过大");
        using var writer=new BinaryWriter(stream,System.Text.Encoding.UTF8,true);
        writer.Write(bytes.Length);writer.Write(bytes);writer.Flush();
    }
    internal static ExportRequest ReadRequest(Stream stream)
    {
        using var reader=new BinaryReader(stream,System.Text.Encoding.UTF8,true);
        int count=reader.ReadInt32();
        if(count is <2 or >MaxBytes)throw new InvalidDataException("无效导出请求");
        var bytes=reader.ReadBytes(count);
        if(bytes.Length!=count)throw new EndOfStreamException();
        return JsonSerializer.Deserialize(bytes,ExportJson.Default.ExportRequest)??throw new InvalidDataException("无效导出请求");
    }
    internal static string Result(ExportResult value)=>JsonSerializer.Serialize(value,ExportJson.Default.ExportResult);
    internal static ExportResult ParseResult(string line)=>JsonSerializer.Deserialize(line,ExportJson.Default.ExportResult)??throw new InvalidDataException("导出进程响应为空");
}