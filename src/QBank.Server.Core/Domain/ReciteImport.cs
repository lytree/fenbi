using System.Text.Json.Nodes;

namespace QBank.Server.Domain;

public sealed class ReciteImport
{
    public record Workspace(string Id, string Kind, string Name, string Intro);
    public record Folder(string Id, string WorkspaceId, string? ParentId, string Name);
    public record Tag(string Id, string WorkspaceId, string Name, string Kind);
    public record Item(string Id, string WorkspaceId, string FolderId, string Title, JsonObject Body,
        string[] Tags, string Source);
    public record Link(string FirstId, string SecondId);

    public List<Workspace> Workspaces { get; } = [];
    public List<Folder> Folders { get; } = [];
    public List<Tag> Tags { get; } = [];
    public List<Item> Items { get; } = [];
    public List<Link> Links { get; } = [];
    private readonly Dictionary<string, string> ids = new();

    private string Id(params string[] path)
    {
        var key = System.Text.Json.JsonSerializer.Serialize(path);
        if (!ids.TryGetValue(key, out var id)) ids[key] = id = Guid.NewGuid().ToString("N");
        return id;
    }

    private string Space(string kind, string name, string intro = "")
    {
        var id = Id("space", kind, name);
        if (!Workspaces.Any(w => w.Id == id)) Workspaces.Add(new(id, kind, name, intro));
        return id;
    }

    private string Directory(string space, string name, string? parent = null, string? key = null)
    {
        var id = Id("folder", space, parent ?? "", key ?? name);
        if (!Folders.Any(f => f.Id == id))
            Folders.Add(new(id, space, parent, name.Length == 0 ? "未分类" : name));
        return id;
    }

    private string Label(string space, string name, string kind = "", string? key = null)
    {
        var id = Id("tag", space, key ?? name);
        if (!Tags.Any(t => t.Id == id)) Tags.Add(new(id, space, name, kind));
        return id;
    }

    private static string Text(JsonObject row, string key, string fallback = "") =>
        row[key]?.ToString() is { Length: > 0 } s ? s : fallback;

    private static string Key(JsonObject row) => Text(row, "id") is { Length: > 0 } id
        ? id : throw new InvalidDataException("旧条目缺少 ID");

    private static IEnumerable<JsonObject> Rows(JsonObject row, string field) =>
        (row[field] as JsonArray ?? throw new InvalidDataException($"缺少数组 {field}"))
        .Select(n => n as JsonObject ?? throw new InvalidDataException($"无效的 {field} 条目"));

    private string Add(string space, string folder, string title, JsonObject body, string source,
        params string[] tags)
    {
        var id = Guid.NewGuid().ToString("N");
        Items.Add(new(id, space, folder, title, body, tags.Distinct().ToArray(), source));
        return id;
    }

    public static ReciteImport ConvertDocuments(IReadOnlyDictionary<string, JsonObject> docs)
    {
        var result = new ReciteImport();
        result.Words(docs["words"]);
        result.Cards(docs["common"]);
        result.Outline(docs["library"]);
        result.Maps(docs["mindmap"]);
        if (result.Items.Select(i => i.Source).Distinct().Count() != result.Items.Count)
            throw new InvalidDataException("背诵来源 ID 重复，停止迁移");
        return result;
    }

    private void Words(JsonObject doc)
    {
        var space = Space("words", "词条词库");
        foreach (var word in Rows(doc, "words").Where(w => w["deletedAt"] is null))
        {
            var category = Text(word, "category");
            var folder = Directory(space, category switch
            {
                "idiom" => "成语", "word" => "实词", "other" => "其他", _ => category
            });
            var tag = Text(word, "tag");
            Add(space, folder, Text(word, "text"), word.DeepClone().AsObject(), "words/" + Key(word),
                tag.Split(['·', ';', '；'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Select(name => Label(space, name)).ToArray());
        }
    }

    private void Cards(JsonObject doc)
    {
        var space = Space("cards", Text(doc, "title", "常识背诵"), Text(doc, "intro"));
        var categories = new Dictionary<string, string>();
        foreach (var cat in Rows(doc, "categories"))
        {
            var group = Text(cat, "group");
            categories.Add(Key(cat), Directory(space, Text(cat, "name"),
                group.Length == 0 ? null : Directory(space, group), "category/" + Key(cat)));
        }
        foreach (var card in Rows(doc, "cards"))
        {
            var folder = categories.GetValueOrDefault(Text(card, "cat")) ?? Directory(space, "");
            Add(space, folder, Text(card, "title", Text(card, "text")), card.DeepClone().AsObject(),
                "common/" + Key(card));
        }
    }

    private void Outline(JsonObject doc)
    {
        var space = Space("outline", Text(doc, "title", "政治理论"), Text(doc, "intro"));
        var tags = new Dictionary<string, string>();
        var topics = new Dictionary<string, string>();
        foreach (var tag in Rows(doc, "tags"))
        {
            var key = Key(tag);
            var name = Text(tag, "name");
            tags.Add(key, Label(space, name, Text(tag, "kind"), key));
            if (Text(tag, "kind") == "topic") topics.Add(key, Directory(space, name, key: key));
        }
        foreach (var item in Rows(doc, "items"))
        {
            var keys = item["tags"]?.AsArray().Select(n => n!.ToString()).ToArray() ?? [];
            var folder = keys.Select(k => topics.GetValueOrDefault(k)).FirstOrDefault(f => f != null)
                ?? Directory(space, "");
            Add(space, folder, Text(item, "text"), item.DeepClone().AsObject(), "library/" + Key(item),
                keys.Select(k => tags[k]).ToArray());
        }
    }

    private void Maps(JsonObject doc)
    {
        foreach (var section in Rows(doc, "sections"))
        {
            var name = Text(section, "collection", Text(doc, "title", "思维导图"));
            var kind = Text(section, "mode") switch
            {
                "list" => "outline", "cards" => "qa", "graph" or "" => "map",
                _ => throw new InvalidDataException("未知的导图分组模式")
            };
            var space = Space(kind, name, Text(doc, "intro"));
            string Group(string owner) => Directory(owner, Text(section, "name"), key: "section/" + Key(section));
            var folder = Group(space);
            foreach (var topic in Rows(section, "topics"))
            {
                var source = System.Text.Json.JsonSerializer.Serialize(new[] { "mindmap", Key(section), Key(topic) });
                var title = Text(topic, "name");
                var body = topic.DeepClone().AsObject();
                body.Remove("pairs");
                body.Remove("questions");
                if (kind == "qa")
                {
                    body["prompt"] = title;
                    body["answer"] = string.Join("\n", Flatten(body["nodes"]?.AsArray()));
                }
                var main = Add(space, folder, title, body, source);
                void Attach(string type, string label, JsonObject content, string suffix)
                {
                    var owner = Space(type, name + " · " + label);
                    var other = Add(owner, Group(owner), Text(content, "prompt", title), content, source + suffix);
                    Links.Add(new(main, other));
                }
                if (topic["pairs"]?.AsArray() is { Count: > 0 } pairs)
                    Attach("pairs", "配对", new JsonObject { ["pairs"] = pairs.DeepClone() }, "/pairs");
                if (topic["questions"] != null)
                {
                    var index = 0;
                    foreach (var q in Rows(topic, "questions"))
                        Attach("qa", "问答", q.DeepClone().AsObject(), "/question/" + index++);
                }
            }
        }
    }

    private static IEnumerable<string> Flatten(JsonArray? nodes)
    {
        if (nodes == null) yield break;
        foreach (var node in nodes)
        {
            yield return node!["text"]!.ToString();
            foreach (var child in Flatten(node["children"]?.AsArray())) yield return child;
        }
    }
}
