using System.Security.Cryptography;
using System.Text;
using Mono.Cecil;

try
{
if (args.Length != 2) throw new ArgumentException("用法：MetadataNormalize <输入 EXE> <独立输出 EXE>");
var input = Path.GetFullPath(args[0]); var output = Path.GetFullPath(args[1]);
if (string.Equals(input, output, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("输出不能覆盖输入");
if (File.Exists(output)) throw new IOException("输出已存在，请使用新的路径");
var map = output + ".names.tsv";
if (File.Exists(map)) throw new IOException("名称映射已存在，请使用新的路径");
var expected = "8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51";
using (var original = File.OpenRead(input))
{
    var hash = Convert.ToHexString(SHA256.HashData(original)).ToLowerInvariant();
    if (hash != expected) throw new InvalidDataException("输入哈希与已检查的 Streamer 1.34.19.0 不一致");
}

var resolver = new DefaultAssemblyResolver();
resolver.AddSearchDirectory(Path.GetDirectoryName(input)!);
var references = Environment.GetEnvironmentVariable("VD_NET471_REFERENCES") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages", "microsoft.netframework.referenceassemblies.net471", "1.0.3", "build", ".NETFramework", "v4.7.1");
if (!Directory.Exists(references)) throw new DirectoryNotFoundException("找不到 .NET Framework 4.7.1 引用程序集：" + references);
resolver.AddSearchDirectory(references);
using var assembly = AssemblyDefinition.ReadAssembly(input, new ReaderParameters { AssemblyResolver = resolver, InMemory = true });
var module = assembly.MainModule;
var changes = new List<string>();

// 混淆使用了 C# 不允许的字符；统一替换名称以便反编译，不能保证运行行为等价。
string Normalize(string name, string kind)
{
    if (string.IsNullOrEmpty(name)) return name;
    var namespaceName = kind.Contains("namespace", StringComparison.Ordinal);
    var generated = name.StartsWith("<", StringComparison.Ordinal) || name is ".ctor" or ".cctor";
    bool Legal(char c) => char.IsLetterOrDigit(c) || c == '_' || namespaceName && c == '.' || kind.Contains("type", StringComparison.Ordinal) && c == '`';
    if (!name.Any(char.IsControl) && (generated || name.All(Legal))) return name;
    var result = new StringBuilder("Obf_");
    foreach (var c in name) result.Append(Legal(c) && !char.IsControl(c) ? c.ToString() : $"_U{(int)c:X4}_");
    var renamed = result.ToString();
    changes.Add($"{kind}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(name))}\t{renamed}");
    return renamed;
}
void RenameGeneric(IEnumerable<GenericParameter> parameters)
{
    foreach (var p in parameters) p.Name = Normalize(p.Name, "generic");
}
void RenameType(TypeDefinition type)
{
    type.Namespace = Normalize(type.Namespace, "namespace"); type.Name = Normalize(type.Name, "type"); RenameGeneric(type.GenericParameters);
    foreach (var field in type.Fields) field.Name = Normalize(field.Name, "field");
    foreach (var property in type.Properties) property.Name = Normalize(property.Name, "property");
    foreach (var evt in type.Events) evt.Name = Normalize(evt.Name, "event");
    foreach (var method in type.Methods)
    {
        method.Name = Normalize(method.Name, "method"); RenameGeneric(method.GenericParameters);
        foreach (var parameter in method.Parameters) parameter.Name = Normalize(parameter.Name, "parameter");
    }
    foreach (var nested in type.NestedTypes) RenameType(nested);
}

// 同一模块内的 TypeRef/MemberRef 也要使用同一规则，避免定义与引用名称不一致。
bool IsLocal(TypeReference type)
{
    while (type is TypeSpecification spec) type = spec.ElementType;
    while (type.DeclaringType != null) type = type.DeclaringType;
    return type.Scope is ModuleDefinition || type.Scope is AssemblyNameReference reference && reference.Name == assembly.Name.Name;
}
foreach (var member in module.GetMemberReferences())
    if (IsLocal(member.DeclaringType)) member.Name = Normalize(member.Name, "memberref");
foreach (var type in module.GetTypeReferences())
    if (IsLocal(type)) { type.Namespace = Normalize(type.Namespace, "typeref-namespace"); type.Name = Normalize(type.Name, "typeref"); }
foreach (var type in module.Types) RenameType(type);

Directory.CreateDirectory(Path.GetDirectoryName(output)!);
var temporary = output + ".tmp";
var createdTemporary = false;
try
{
    using (var destination = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { createdTemporary = true; assembly.Write(destination); }
    File.Move(temporary, output, false);
}
catch { if (createdTemporary && File.Exists(temporary)) File.Delete(temporary); throw; }
using (var mapFile = new FileStream(map, FileMode.CreateNew, FileAccess.Write, FileShare.None))
using (var mapWriter = new StreamWriter(mapFile, Encoding.UTF8)) foreach (var change in changes.Distinct()) mapWriter.WriteLine(change);
Console.WriteLine($"输入版本：{assembly.Name.Version}；规范化记录：{changes.Count}；输出：{output}");
Console.WriteLine("说明：此副本仅供反编译和构建实验，名称变化可能影响反射或运行行为。");
return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("规范化失败：" + ex.Message);
    return 1;
}
