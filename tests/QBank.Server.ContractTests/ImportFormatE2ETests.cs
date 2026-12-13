using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using QBank.Server.Endpoints.Content;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>TR-4.1/4.3：真实文件字节 → multipart → 候选组 → commit → GET 试卷。</summary>
public sealed class ImportFormatE2ETests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("DataSource=:memory:");
    private IHost _host = null!;
    private HttpClient _client = null!;
    private string _token = "";
    private int _paperSequence;

    private static readonly string[] Headers =
        ["题型", "题干", "材料", "选项A", "选项B", "答案", "解析", "分值", "得分点"];

    private static readonly string[][] Rows =
    [
        ["单选题", "格式化第一题", "共同材料", "甲", "乙", "B", "第一题解析", "5", ""],
        ["主观题", "格式化第二题", "", "", "", "参考答案要点", "第二题解析", "10", "答出关键步骤"],
    ];

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var builder = new HostBuilder().ConfigureWebHost(web =>
        {
            web.UseTestServer();
            web.ConfigureServices(services =>
            {
                services.AddDbContext<QBankDbContext>(o => o.UseSqlite(_connection));
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-import-format-media")));
                services.AddRouting();
            });
            web.Configure(app =>
            {
                app.UseMiddleware<TestExceptionMiddleware>();
                app.UseRouting();
                app.UseEndpoints(endpoints =>
                {
                    endpoints.MapEditorEndpoints();
                    endpoints.MapPaperReadEndpoints();
                    endpoints.MapRoleAliases();
                });
            });
        });
        _host = await builder.StartAsync();
        _client = _host.GetTestClient();
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.Add(new Account { Id = "a1", Identifier = "one" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组" });
        await db.SaveChangesAsync();
        _token = (await Accounts.IssueTokenAsync(db, "a1", Api.Now())).AccessToken;
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _host.StopAsync();
        _host.Dispose();
        await _connection.DisposeAsync();
    }

    public static TheoryData<string> TableFormats => new() { "csv", "tsv", "xlsx" };
    public static TheoryData<string> DocumentFormats => new() { "txt", "docx" };

    [Theory]
    [MemberData(nameof(TableFormats))]
    public async Task Table_file_round_trips_through_commit(string format)
    {
        var bytes = format switch
        {
            "csv" => DelimitedBytes(','),
            "tsv" => DelimitedBytes('\t'),
            "xlsx" => XlsxBytes(),
            _ => throw new ArgumentOutOfRangeException(nameof(format)),
        };
        var questions = await UploadAndCommit($"{format}-sample.{format}", bytes);
        AssertTwoQuestions(questions);
    }

    [Theory]
    [MemberData(nameof(DocumentFormats))]
    public async Task Document_block_file_round_trips_through_commit(string format)
    {
        var text = string.Join("\n",
            "1. 格式化第一题",
            "题型：单选题",
            "材料：共同材料",
            "A. 甲",
            "B. 乙",
            "答案：B",
            "答案解析：第一题解析",
            "分值：5",
            "",
            "2. 格式化第二题",
            "题型：主观题",
            "参考答案：参考答案要点",
            "解析：第二题解析",
            "分值：10",
            "得分点：答出关键步骤");
        var bytes = Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(text)).ToArray();
        if (format == "docx") bytes = DocxBytes(text.Split('\n'));
        var questions = await UploadAndCommit($"{format}-sample.{format}", bytes);
        AssertTwoQuestions(questions);
    }

    [Fact]
    public async Task Database_failure_after_first_insert_rolls_back_whole_batch()
    {
        var beforeQuestions = await CountAsync("questions");
        var beforePapers = await CountAsync("papers");
        var csv = DelimitedBytes(',');
        var (importId, candidates) = await Upload(csv, "rollback.csv");
        var payload = JsonSerializer.Serialize(new
        {
            target = new { paperName = $"回滚卷-{Interlocked.Increment(ref _paperSequence)}" },
            duplicateStrategy = "new",
            items = candidates,
        });
        await using (var cmd = _connection.CreateCommand())
        {
            cmd.CommandText = """
                CREATE TRIGGER fail_second_import_question BEFORE INSERT ON questions
                BEGIN SELECT RAISE(ABORT, 'forced import failure'); END;
                """;
            await cmd.ExecuteNonQueryAsync();
        }
        try
        {
            var response = await Commit(importId, payload);
            Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
            var body = await response.Content.ReadAsStringAsync();
            Assert.DoesNotContain("forced import failure", body, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("SQLite", body, StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            await using var drop = _connection.CreateCommand();
            drop.CommandText = "DROP TRIGGER fail_second_import_question";
            await drop.ExecuteNonQueryAsync();
        }
        Assert.Equal(beforeQuestions, await CountAsync("questions"));
        Assert.Equal(beforePapers, await CountAsync("papers"));
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var import = await db.Imports.SingleAsync(i => i.ImportId == importId);
        Assert.NotEqual("confirmed", import.Status);
    }

    private async Task<List<JsonElement>> UploadAndCommit(string fileName, byte[] bytes)
    {
        var (importId, candidates) = await Upload(bytes, fileName);
        var payload = JsonSerializer.Serialize(new
        {
            target = new { paperName = $"格式卷-{Interlocked.Increment(ref _paperSequence)}" },
            duplicateStrategy = "new",
            items = candidates, // 故意原样回传 GET 的候选组，验证无需调用方手工 flatten。
        });
        var response = await Commit(importId, payload);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var commit = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var paperGid = commit.RootElement.GetProperty("targetPaperGid").GetString()!;
        var get = await Send(HttpMethod.Get, $"/v1/editor/papers/{paperGid}");
        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        using var paper = JsonDocument.Parse(await get.Content.ReadAsStringAsync());
        return paper.RootElement.GetProperty("questions").EnumerateArray().Select(q => q.Clone()).ToList();
    }

    private async Task<(string ImportId, JsonElement Candidates)> Upload(byte[] bytes, string fileName)
    {
        using var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(bytes);
        file.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        form.Add(file, "file", fileName);
        var response = await Send(HttpMethod.Post, "/v1/imports", form);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var id = doc.RootElement.GetProperty("importId").GetString()!;
        var detail = await Send(HttpMethod.Get, $"/v1/imports/{id}");
        Assert.Equal(HttpStatusCode.OK, detail.StatusCode);
        var detailDoc = JsonDocument.Parse(await detail.Content.ReadAsStringAsync());
        Assert.Equal(2, detailDoc.RootElement.GetProperty("candidates")[0].GetProperty("questionCount").GetInt32());
        return (id, detailDoc.RootElement.GetProperty("candidates").Clone());
    }

    private Task<HttpResponseMessage> Commit(string importId, string payload) =>
        Send(HttpMethod.Post, $"/v1/imports/{importId}/commit",
            new StringContent(payload, Encoding.UTF8, "application/json"));

    private async Task<HttpResponseMessage> Send(HttpMethod method, string path, HttpContent? content = null)
    {
        var request = new HttpRequestMessage(method, path) { Content = content };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        return await _client.SendAsync(request);
    }

    private async Task<int> CountAsync(string table)
    {
        await using var cmd = _connection.CreateCommand();
        cmd.CommandText = $"SELECT COUNT(*) FROM {table}";
        return Convert.ToInt32(await cmd.ExecuteScalarAsync());
    }

    private static void AssertTwoQuestions(List<JsonElement> questions)
    {
        Assert.Equal(2, questions.Count);
        var first = questions[0];
        Assert.Equal("格式化第一题", first.GetProperty("stem").GetString());
        Assert.Equal("共同材料", first.GetProperty("material").GetString());
        Assert.Equal("B", first.GetProperty("answer").GetString());
        Assert.Equal("第一题解析", first.GetProperty("analysis").GetString());
        Assert.Equal(5, first.GetProperty("score").GetDouble());
        Assert.Equal(2, first.GetProperty("options").GetArrayLength());
        var second = questions[1];
        Assert.Equal("格式化第二题", second.GetProperty("stem").GetString());
        Assert.Equal("subjective", second.GetProperty("type").GetString());
        Assert.Equal("参考答案要点", second.GetProperty("answer").GetString());
        Assert.Equal("第二题解析", second.GetProperty("analysis").GetString());
        Assert.Equal(10, second.GetProperty("score").GetDouble());
        Assert.Equal("答出关键步骤", second.GetProperty("keywords").GetString());
    }

    private static byte[] DelimitedBytes(char delimiter)
    {
        var lines = new[] { Headers }.Concat(Rows).Select(row => string.Join(delimiter, row.Select(Escape)));
        return Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(string.Join("\r\n", lines))).ToArray();
        string Escape(string value) => value.Contains(delimiter) || value.Contains('"')
            ? $"\"{value.Replace("\"", "\"\"")}\"" : value;
    }

    private static byte[] XlsxBytes()
    {
        var table = new[] { Headers }.Concat(Rows).ToList();
        var ns = XNamespace.Get("http://schemas.openxmlformats.org/spreadsheetml/2006/main");
        var rows = table.Select((row, r) => new XElement(ns + "row", new XAttribute("r", r + 1),
            row.Select((value, c) =>
            {
                var reference = $"{(char)('A' + c)}{r + 1}";
                return new XElement(ns + "c", new XAttribute("r", reference),
                    new XAttribute("t", "inlineStr"), new XElement(ns + "is", new XElement(ns + "t", value)));
            })));
        var worksheet = new XDocument(new XElement(ns + "worksheet", new XElement(ns + "sheetData", rows)));
        var workbookNs = XNamespace.Get("http://schemas.openxmlformats.org/spreadsheetml/2006/main");
        var relNs = XNamespace.Get("http://schemas.openxmlformats.org/officeDocument/2006/relationships");
        var workbook = new XDocument(new XElement(workbookNs + "workbook",
            new XAttribute(XNamespace.Xmlns + "r", relNs),
            new XElement(workbookNs + "sheets", new XElement(workbookNs + "sheet",
                new XAttribute("name", "题目"), new XAttribute("sheetId", 1),
                new XAttribute(relNs + "id", "rId1")))));
        var rels = Relationships("xl/worksheets/sheet1.xml");
        var types = new XDocument(new XElement(XNamespace.Get("http://schemas.openxmlformats.org/package/2006/content-types") + "Types",
            new XElement(XNamespace.Get("http://schemas.openxmlformats.org/package/2006/content-types") + "Default",
                new XAttribute("Extension", "rels"), new XAttribute("ContentType", "application/vnd.openxmlformats-package.relationships+xml")),
            new XElement(XNamespace.Get("http://schemas.openxmlformats.org/package/2006/content-types") + "Override",
                new XAttribute("PartName", "/xl/workbook.xml"), new XAttribute("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")),
            new XElement(XNamespace.Get("http://schemas.openxmlformats.org/package/2006/content-types") + "Override",
                new XAttribute("PartName", "/xl/worksheets/sheet1.xml"), new XAttribute("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"))));
        return Zip(new Dictionary<string, XDocument>
        {
            ["[Content_Types].xml"] = types,
            ["_rels/.rels"] = RootRelationship("xl/workbook.xml"),
            ["xl/workbook.xml"] = workbook,
            ["xl/_rels/workbook.xml.rels"] = rels,
            ["xl/worksheets/sheet1.xml"] = worksheet,
        });
    }

    private static byte[] DocxBytes(IEnumerable<string> lines)
    {
        var ns = XNamespace.Get("http://schemas.openxmlformats.org/wordprocessingml/2006/main");
        var body = new XElement(ns + "body", lines.Select(line => new XElement(ns + "p",
            new XElement(ns + "r", new XElement(ns + "t", line)))));
        body.Add(new XElement(ns + "sectPr"));
        var document = new XDocument(new XElement(ns + "document", body));
        var typesNs = XNamespace.Get("http://schemas.openxmlformats.org/package/2006/content-types");
        var types = new XDocument(new XElement(typesNs + "Types",
            new XElement(typesNs + "Default", new XAttribute("Extension", "rels"),
                new XAttribute("ContentType", "application/vnd.openxmlformats-package.relationships+xml")),
            new XElement(typesNs + "Override", new XAttribute("PartName", "/word/document.xml"),
                new XAttribute("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"))));
        return Zip(new Dictionary<string, XDocument>
        {
            ["[Content_Types].xml"] = types,
            ["_rels/.rels"] = RootRelationship("word/document.xml"),
            ["word/document.xml"] = document,
        });
    }

    private static XDocument Relationships(string target)
    {
        var ns = XNamespace.Get("http://schemas.openxmlformats.org/package/2006/relationships");
        return new XDocument(new XElement(ns + "Relationships", new XElement(ns + "Relationship",
            new XAttribute("Id", "rId1"),
            new XAttribute("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"),
            new XAttribute("Target", target))));
    }

    private static XDocument RootRelationship(string target)
    {
        var ns = XNamespace.Get("http://schemas.openxmlformats.org/package/2006/relationships");
        return new XDocument(new XElement(ns + "Relationships", new XElement(ns + "Relationship",
            new XAttribute("Id", "rId1"),
            new XAttribute("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"),
            new XAttribute("Target", target))));
    }

    private static byte[] Zip(IReadOnlyDictionary<string, XDocument> entries)
    {
        using var memory = new MemoryStream();
        using (var zip = new ZipArchive(memory, ZipArchiveMode.Create, true))
        {
            foreach (var (name, document) in entries)
            {
                var entry = zip.CreateEntry(name, CompressionLevel.Fastest);
                using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
                document.Save(writer);
            }
        }
        return memory.ToArray();
    }

    private sealed class TestExceptionMiddleware(RequestDelegate next)
    {
        public async Task InvokeAsync(HttpContext context)
        {
            try
            {
                await next(context);
            }
            catch (Exception ex)
            {
                if (context.Request.Path == "/v1/imports"
                    && context.Request.Method == HttpMethods.Post)
                    throw new InvalidOperationException($"TEST UPLOAD FAILURE: {ex.Message}", ex);
                // 提交故障注入只返回通用错误，供不泄露内部信息断言使用。
                if (context.Response.HasStarted) throw;
                context.Response.Clear();
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                context.Response.ContentType = "application/json; charset=utf-8";
                await context.Response.WriteAsync("""{"error":{"code":"INTERNAL","message":"服务器内部错误"}}""");
            }
        }
    }
}
