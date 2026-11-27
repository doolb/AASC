using System.Net.Http.Headers;
using System.Text;
using Aasc.Streamer.Plugin.Host;

internal static class AuthenticationChecks
{
    public static void Run(string root, Action<bool, string> check)
    {
        string directory = Path.Combine(root, "authentication"); Directory.CreateDirectory(directory);
        string configPath = Path.Combine(directory, "host.json"), tokenPath = Path.Combine(directory, "admin-token.txt");
        HostConfig config = new() { Enabled = true, TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes("initial")) };
        Storage.Save(configPath, Storage.Json(config)); Storage.Save(tokenPath, Encoding.UTF8.GetBytes("initial"));
        HostAuthenticationSettings store = new(config, configPath, tokenPath);
        foreach (string value in new[] { "x", new string('z', 8192), " 用户设置的令牌 " })
        {
            var state = store.Set(value);
            string header = "AascToken " + Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
            check(config.Authenticate("Bearer " + value) && config.Authenticate(header), "用户长短及 UTF-8 令牌统一认证");
            check(!config.Authenticate("Bearer initial") && !config.Authenticate("Bearer wrong"), "修改后旧值和错误值失效");
            HostConfig reopened = Storage.Read<HostConfig>(configPath);
            check(File.ReadAllText(tokenPath) == value && reopened.Authenticate(header) && reopened.TokenRevision == state.Revision,
                "重启读取持久配置继续使用同一个用户令牌");
        }
        check(!config.Authenticate(null) && !config.Authenticate("AascToken !!!"), "缺失和非法编码不通过认证");
        string previous = File.ReadAllText(tokenPath);
        bool rejected = false; try { store.Set(""); } catch (ArgumentException) { rejected = true; }
        check(rejected && File.ReadAllText(tokenPath) == previous, "空值策略未确认前保留现有配置");
        // 第二个文件保存失败时，第一个文件也必须回滚，运行中的摘要不能提前切换。
        string invalidPath = Path.Combine(directory, "directory-config"); Directory.CreateDirectory(invalidPath);
        HostAuthenticationSettings failing = new(config, invalidPath, tokenPath);
        string oldHash = config.TokenSha256; bool failed = false;
        try { failing.Set("not-committed"); } catch (IOException) { failed = true; } catch (UnauthorizedAccessException) { failed = true; }
        check(failed && File.ReadAllText(tokenPath) == previous && config.TokenSha256 == oldHash, "设置失败恢复私有文件与认证快照");
    }
}
