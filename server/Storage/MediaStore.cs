namespace QBank.Server.Storage;

/// <summary>
/// 媒体文件落盘：&lt;root&gt;/&lt;id 前两位&gt;/&lt;id&gt;&lt;ext&gt;。
/// 数据库只存元数据与相对路径，二进制不进 SQLite。
/// </summary>
public sealed class MediaStore
{
    public string Root { get; }

    public MediaStore(string root)
    {
        Root = Path.GetFullPath(root);
        Directory.CreateDirectory(Root);
    }

    public string Resolve(string relativePath) => Path.Combine(Root, relativePath);

    /// <summary>删掉文件以及随之空掉的按 id 分片目录；残留不影响接口。</summary>
    public void Delete(string relativePath)
    {
        try
        {
            var full = Resolve(relativePath);
            if (File.Exists(full)) File.Delete(full);
            var dir = Path.GetDirectoryName(full);
            if (dir is not null && Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any())
            {
                Directory.Delete(dir);
            }
        }
        catch
        {
            // 元数据已删，磁盘清理失败不应让请求失败
        }
    }
}
