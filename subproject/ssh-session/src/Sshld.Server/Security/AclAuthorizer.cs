using System;
using System.Collections.Generic;
using SshSession.Server.Config;
using SshSession.Shared.Security;

namespace SshSession.Server.Security
{
    /// <summary>
    /// 控制端主体鉴权与基于 targetId / 能力 / 命令的 ACL 授权器。
    /// </summary>
    public sealed class AclAuthorizer
    {
        private readonly Dictionary<string, PrincipalConfig> _byClientId;
        private readonly Dictionary<string, PrincipalConfig> _byPrincipalId;

        public AclAuthorizer(IEnumerable<PrincipalConfig> principals)
        {
            _byClientId = new Dictionary<string, PrincipalConfig>(StringComparer.Ordinal);
            _byPrincipalId = new Dictionary<string, PrincipalConfig>(StringComparer.Ordinal);

            if (principals == null)
            {
                return;
            }

            foreach (PrincipalConfig p in principals)
            {
                if (p == null || string.IsNullOrWhiteSpace(p.ClientId))
                {
                    continue;
                }
                string pid = string.IsNullOrWhiteSpace(p.PrincipalId) ? p.ClientId : p.PrincipalId;
                p.PrincipalId = pid;
                _byClientId[p.ClientId] = p;
                _byPrincipalId[pid] = p;
            }
        }

        /// <summary>校验控制端 clientId 与令牌摘要（使用常量时间比对）。</summary>
        public PrincipalConfig Authenticate(string clientId, string presentedToken)
        {
            if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrEmpty(presentedToken))
            {
                return null;
            }

            PrincipalConfig principal;
            if (!_byClientId.TryGetValue(clientId, out principal))
            {
                return null;
            }

            if (string.IsNullOrWhiteSpace(principal.TokenSha256Hex))
            {
                return null;
            }

            string presentedHash = CryptoHelper.ComputeSha256Hex(presentedToken);
            string expectedHash = CryptoHelper.NormalizeHexFingerprint(principal.TokenSha256Hex);

            if (!CryptoHelper.FixedTimeEquals(presentedHash, expectedHash))
            {
                return null;
            }

            return principal;
        }

        /// <summary>检查主体是否被授权以指定模式访问 targetId。</summary>
        public bool CanAccessTarget(string principalId, string targetId, string mode)
        {
            PrincipalConfig principal;
            if (string.IsNullOrWhiteSpace(principalId) ||
                string.IsNullOrWhiteSpace(targetId) ||
                !_byPrincipalId.TryGetValue(principalId, out principal))
            {
                return false;
            }

            bool targetAllowed = ContainsIgnoreCaseOrWildcard(principal.AllowedTargets, targetId);
            if (!targetAllowed)
            {
                return false;
            }

            if (string.IsNullOrEmpty(mode))
            {
                return true;
            }

            return ContainsExact(principal.AllowedCapabilities, mode);
        }

        /// <summary>检查主体是否被允许执行指定结构化程序。</summary>
        public bool CanExecuteProgram(string principalId, string targetId, string program)
        {
            if (!CanAccessTarget(principalId, targetId, "exec"))
            {
                return false;
            }

            PrincipalConfig principal = _byPrincipalId[principalId];
            if (principal.AllowedPrograms == null || principal.AllowedPrograms.Count == 0)
            {
                return true;
            }

            return ContainsExact(principal.AllowedPrograms, program);
        }

        /// <summary>获取主体允许的能力列表副本。</summary>
        public string[] GetAllowedCapabilities(string principalId)
        {
            PrincipalConfig principal;
            if (string.IsNullOrWhiteSpace(principalId) || !_byPrincipalId.TryGetValue(principalId, out principal))
            {
                return new string[0];
            }

            return principal.AllowedCapabilities != null ? principal.AllowedCapabilities.ToArray() : new string[0];
        }

        private static bool ContainsIgnoreCaseOrWildcard(List<string> list, string value)
        {
            if (list == null)
            {
                return false;
            }
            for (int i = 0; i < list.Count; i++)
            {
                if (string.Equals(list[i], "*", StringComparison.Ordinal) ||
                    string.Equals(list[i], value, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        private static bool ContainsExact(List<string> list, string value)
        {
            if (list == null)
            {
                return false;
            }
            for (int i = 0; i < list.Count; i++)
            {
                if (string.Equals(list[i], value, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }
    }
}
