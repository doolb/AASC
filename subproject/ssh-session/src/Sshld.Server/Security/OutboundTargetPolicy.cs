using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using SshSession.Server.Config;
using SshSession.Shared.Protocol;
using SshSession.SshAdapter;

namespace SshSession.Server.Security
{
    /// <summary>
    /// 服务端目标白名单注册表与出站防 SSRF 校验器。
    /// 仅允许连接服务端预登记的 targetId，并在连接前校验端口与解析后的 IP 网段，拦截云元数据等危险地址。
    /// </summary>
    public sealed class OutboundTargetPolicy
    {
        private readonly Dictionary<string, TargetConfig> _targets;
        private readonly List<CidrRange> _blockedRanges;
        private readonly Func<string, IPAddress[]> _dnsResolver;

        public OutboundTargetPolicy(
            IEnumerable<TargetConfig> targets,
            IEnumerable<string> blockedCidrs,
            Func<string, IPAddress[]> dnsResolver)
        {
            _targets = new Dictionary<string, TargetConfig>(StringComparer.OrdinalIgnoreCase);
            _blockedRanges = new List<CidrRange>();
            _dnsResolver = dnsResolver ?? DefaultResolveHost;

            if (targets != null)
            {
                foreach (TargetConfig t in targets)
                {
                    if (t == null || string.IsNullOrWhiteSpace(t.TargetId))
                    {
                        continue;
                    }
                    _targets[t.TargetId] = t;
                }
            }

            if (blockedCidrs != null)
            {
                foreach (string cidr in blockedCidrs)
                {
                    CidrRange range;
                    if (CidrRange.TryParse(cidr, out range))
                    {
                        _blockedRanges.Add(range);
                    }
                }
            }
        }

        /// <summary>按 targetId 解析已登记且已启用的目标配置。</summary>
        public TargetConfig ResolveRegisteredTarget(string targetId)
        {
            if (string.IsNullOrWhiteSpace(targetId))
            {
                return null;
            }

            TargetConfig target;
            if (!_targets.TryGetValue(targetId, out target) || !target.Enabled)
            {
                return null;
            }
            return target;
        }

        /// <summary>获取指定主体有权限看到的脱敏目标摘要列表（不暴露凭据与私钥路径）。</summary>
        public List<Dictionary<string, object>> ListAuthorizedTargets(string principalId, AclAuthorizer acl)
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            foreach (TargetConfig t in _targets.Values)
            {
                if (!t.Enabled)
                {
                    continue;
                }

                List<string> effectiveModes = new List<string>();
                if (t.AllowedModes != null)
                {
                    for (int i = 0; i < t.AllowedModes.Count; i++)
                    {
                        string m = t.AllowedModes[i];
                        if (acl.CanAccessTarget(principalId, t.TargetId, m))
                        {
                            effectiveModes.Add(m);
                        }
                    }
                }

                if (effectiveModes.Count == 0)
                {
                    continue;
                }

                Dictionary<string, object> dto = new Dictionary<string, object>(StringComparer.Ordinal);
                dto["targetId"] = t.TargetId;
                dto["displayName"] = string.IsNullOrEmpty(t.DisplayName) ? t.TargetId : t.DisplayName;
                dto["allowedModes"] = effectiveModes.ToArray();
                list.Add(dto);
            }
            return list;
        }

        /// <summary>
        /// 校验目标出站地址与 DNS 解析结果，阻断未授权的环回、链路本地、云元数据或私网 SSRF 访问。
        /// </summary>
        public void ValidateOutboundDestination(TargetConfig target)
        {
            if (target == null)
            {
                throw new ProtocolException(ErrorCodes.TargetNotFound, "目标不存在", false);
            }

            try
            {
                HostKeyVerifier.ValidateHostAndPort(target.Host, target.Port);
                Win32ArgvFormatter.ValidateUsername(target.Username);
            }
            catch (Exception ex)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "目标主机配置不合法: " + ex.Message, false);
            }

            IPAddress directIp;
            IPAddress[] addresses;
            if (IPAddress.TryParse(target.Host, out directIp))
            {
                addresses = new IPAddress[] { directIp };
            }
            else
            {
                try
                {
                    addresses = _dnsResolver(target.Host);
                }
                catch (Exception ex)
                {
                    throw new ProtocolException(ErrorCodes.SshError, "目标主机 DNS 解析失败", true, ex);
                }
            }

            if (addresses == null || addresses.Length == 0)
            {
                throw new ProtocolException(ErrorCodes.SshError, "目标主机未解析到任何 IP 地址", true);
            }

            for (int i = 0; i < addresses.Length; i++)
            {
                IPAddress ip = addresses[i];
                if (IPAddress.IsLoopback(ip) && !target.AllowLoopback)
                {
                    throw new ProtocolException(ErrorCodes.Forbidden, "出站策略禁止连接到环回地址", false);
                }

                if (!target.AllowPrivateNetwork && IsPrivateAddress(ip))
                {
                    throw new ProtocolException(ErrorCodes.Forbidden, "出站策略禁止连接到私网地址", false);
                }

                for (int j = 0; j < _blockedRanges.Count; j++)
                {
                    if (_blockedRanges[j].Contains(ip))
                    {
                        throw new ProtocolException(ErrorCodes.Forbidden, "目标解析地址命中禁用出站网段（防 SSRF 拦截）", false);
                    }
                }
            }
        }

        private static IPAddress[] DefaultResolveHost(string host)
        {
            return Dns.GetHostAddresses(host);
        }

        private static bool IsPrivateAddress(IPAddress ip)
        {
            byte[] bytes = ip.GetAddressBytes();
            if (ip.AddressFamily == AddressFamily.InterNetwork && bytes.Length == 4)
            {
                if (bytes[0] == 10) return true;
                if (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) return true;
                if (bytes[0] == 192 && bytes[1] == 168) return true;
                if (bytes[0] == 169 && bytes[1] == 254) return true;
            }
            else if (ip.AddressFamily == AddressFamily.InterNetworkV6 && bytes.Length == 16)
            {
                // fc00::/7 唯一本地地址, fe80::/10 链路本地地址
                if ((bytes[0] & 0xFE) == 0xFC) return true;
                if (bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80) return true;
            }
            return false;
        }

        private sealed class CidrRange
        {
            private readonly byte[] _networkBytes;
            private readonly int _prefixLength;
            private readonly AddressFamily _family;

            private CidrRange(byte[] networkBytes, int prefixLength, AddressFamily family)
            {
                _networkBytes = networkBytes;
                _prefixLength = prefixLength;
                _family = family;
            }

            public static bool TryParse(string cidr, out CidrRange range)
            {
                range = null;
                if (string.IsNullOrWhiteSpace(cidr))
                {
                    return false;
                }

                string[] parts = cidr.Trim().Split('/');
                if (parts.Length != 2)
                {
                    return false;
                }

                IPAddress addr;
                int prefix;
                if (!IPAddress.TryParse(parts[0], out addr) || !int.TryParse(parts[1], out prefix))
                {
                    return false;
                }

                byte[] bytes = addr.GetAddressBytes();
                int maxBits = bytes.Length * 8;
                if (prefix < 0 || prefix > maxBits)
                {
                    return false;
                }

                range = new CidrRange(bytes, prefix, addr.AddressFamily);
                return true;
            }

            public bool Contains(IPAddress address)
            {
                if (address == null || address.AddressFamily != _family)
                {
                    return false;
                }

                byte[] targetBytes = address.GetAddressBytes();
                if (targetBytes.Length != _networkBytes.Length)
                {
                    return false;
                }

                int fullBytes = _prefixLength / 8;
                int remBits = _prefixLength % 8;

                for (int i = 0; i < fullBytes; i++)
                {
                    if (targetBytes[i] != _networkBytes[i])
                    {
                        return false;
                    }
                }

                if (remBits > 0)
                {
                    int mask = (0xFF << (8 - remBits)) & 0xFF;
                    if ((targetBytes[fullBytes] & mask) != (_networkBytes[fullBytes] & mask))
                    {
                        return false;
                    }
                }

                return true;
            }
        }
    }
}
