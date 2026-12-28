using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using dnlib.DotNet;
using dnlib.DotNet.Emit;
using dnlib.DotNet.Writer;

// SmartAssembly 7.5.2.4508 IL 层可逆预处理器：
// 1. 内联还原全部 535 个 MemberRefsProxy 动态代理委托调用（1,695 个代理字段）
// 2. 精确剥离 SmartExceptionsCore 注入的崩溃上报 try/catch 包装（不触碰业务 catch）
// 3. 按继承/接口覆盖等价类执行无冲突保映射符号规范化（输出双向 symbol-map.tsv）
// 4. 可选移除未引用的代理委托类型，保持原输入 EXE 只读不变
try
{
    if (args.Length < 3)
    {
        Console.Error.WriteLine("用法: IlPreprocessor <原版EXE路径> <输出EXE路径> <符号映射TSV路径> [报告JSON路径]");
        return 2;
    }

    var inputPath = Path.GetFullPath(args[0]);
    var outputPath = Path.GetFullPath(args[1]);
    var mapPath = Path.GetFullPath(args[2]);
    var reportPath = args.Length >= 4 ? Path.GetFullPath(args[3]) : null;

    if (string.Equals(inputPath, outputPath, StringComparison.OrdinalIgnoreCase))
        throw new ArgumentException("输出路径不能覆盖原版输入 EXE");
    if (!File.Exists(inputPath))
        throw new FileNotFoundException("找不到输入 EXE", inputPath);

    var inputBytes = File.ReadAllBytes(inputPath);
    var inputSha = Convert.ToHexString(SHA256.HashData(inputBytes)).ToLowerInvariant();
    Console.WriteLine($"[IlPreprocessor] 加载输入: {inputPath} (SHA256={inputSha})");

    using var mod = ModuleDefMD.Load(inputBytes);

    static bool HasIllegalChars(string? s)
    {
        if (string.IsNullOrEmpty(s)) return false;
        foreach (var ch in s)
        {
            if (ch < 0x20 || ch >= 0x7F) return true;
        }
        return false;
    }

    // 检查是否真正调用了字符串解密器 0x020022CB / 0x020022E7
    int strDecryptInitCalls = 0;
    int strDecryptCalls = 0;
    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            if (!m.HasBody) continue;
            foreach (var ins in m.Body.Instructions)
            {
                if (ins.Operand is IMethod im && im.DeclaringType != null)
                {
                    var ns = im.DeclaringType.Namespace;
                    if (ns == "\u0089\u0002") strDecryptInitCalls++;
                    else if (ns == "\u008C" && im.DeclaringType.Name == "\u0002") strDecryptCalls++;
                }
            }
        }
    }
    Console.WriteLine($"[IlPreprocessor] 字符串解密检查: initCalls={strDecryptInitCalls}, directCalls={strDecryptCalls}");

    // =========================================================================
    // 阶段 0：折叠 SmartAssembly 常量不透明谓词（如 ldc.i4.6 + brtrue -> br，ldc.i4.0 + brtrue -> nop）
    // 消除死分支中的伪 pop 在代理内联后引起的栈下溢，同时显著净化反编译控制流
    // =========================================================================
    static bool TryGetConstInt(Instruction ins, out int val)
    {
        switch (ins.OpCode.Code)
        {
            case Code.Ldc_I4_M1: val = -1; return true;
            case Code.Ldc_I4_0: val = 0; return true;
            case Code.Ldc_I4_1: val = 1; return true;
            case Code.Ldc_I4_2: val = 2; return true;
            case Code.Ldc_I4_3: val = 3; return true;
            case Code.Ldc_I4_4: val = 4; return true;
            case Code.Ldc_I4_5: val = 5; return true;
            case Code.Ldc_I4_6: val = 6; return true;
            case Code.Ldc_I4_7: val = 7; return true;
            case Code.Ldc_I4_8: val = 8; return true;
            case Code.Ldc_I4_S: val = Convert.ToInt32(ins.Operand); return true;
            case Code.Ldc_I4: val = Convert.ToInt32(ins.Operand); return true;
            default: val = 0; return false;
        }
    }

    int opaquePredicatesFolded = 0;
    int deadInstrsCleared = 0;

    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            if (!m.HasBody) continue;
            var body = m.Body;
            var instrs = body.Instructions;
            if (instrs.Count < 2) continue;

            // 收集所有分支/异常处理器目标，避免折叠被直接跳转命中的第二条指令
            var jumpTargets = new HashSet<Instruction>();
            foreach (var ins in instrs)
            {
                if (ins.Operand is Instruction tgt) jumpTargets.Add(tgt);
                else if (ins.Operand is Instruction[] tgts) foreach (var st in tgts) jumpTargets.Add(st);
            }
            foreach (var eh in body.ExceptionHandlers)
            {
                if (eh.TryStart != null) jumpTargets.Add(eh.TryStart);
                if (eh.TryEnd != null) jumpTargets.Add(eh.TryEnd);
                if (eh.HandlerStart != null) jumpTargets.Add(eh.HandlerStart);
                if (eh.HandlerEnd != null) jumpTargets.Add(eh.HandlerEnd);
                if (eh.FilterStart != null) jumpTargets.Add(eh.FilterStart);
            }

            bool modified = false;
            for (int i = 0; i < instrs.Count - 1; i++)
            {
                if (!TryGetConstInt(instrs[i], out int cval)) continue;
                var next = instrs[i + 1];
                if (jumpTargets.Contains(next)) continue;

                var nc = next.OpCode.Code;
                if (nc == Code.Brtrue || nc == Code.Brtrue_S)
                {
                    if (cval != 0)
                    {
                        instrs[i].OpCode = OpCodes.Nop; instrs[i].Operand = null;
                        next.OpCode = OpCodes.Br;
                    }
                    else
                    {
                        instrs[i].OpCode = OpCodes.Nop; instrs[i].Operand = null;
                        next.OpCode = OpCodes.Nop; next.Operand = null;
                    }
                    opaquePredicatesFolded++;
                    modified = true;
                }
                else if (nc == Code.Brfalse || nc == Code.Brfalse_S)
                {
                    if (cval == 0)
                    {
                        instrs[i].OpCode = OpCodes.Nop; instrs[i].Operand = null;
                        next.OpCode = OpCodes.Br;
                    }
                    else
                    {
                        instrs[i].OpCode = OpCodes.Nop; instrs[i].Operand = null;
                        next.OpCode = OpCodes.Nop; next.Operand = null;
                    }
                    opaquePredicatesFolded++;
                    modified = true;
                }
            }

            if (modified)
            {
                // 清理完全不可达的死代码指令（如伪 pop 序列），保留 try/catch 边界占位 nop
                var idxMap = new Dictionary<Instruction, int>(instrs.Count);
                for (int i = 0; i < instrs.Count; i++) idxMap[instrs[i]] = i;
                var reachable = new bool[instrs.Count];
                var q = new Queue<int>();
                reachable[0] = true; q.Enqueue(0);
                foreach (var eh in body.ExceptionHandlers)
                {
                    if (eh.HandlerStart != null && idxMap.TryGetValue(eh.HandlerStart, out int hi) && !reachable[hi]) { reachable[hi] = true; q.Enqueue(hi); }
                    if (eh.FilterStart != null && idxMap.TryGetValue(eh.FilterStart, out int fi) && !reachable[fi]) { reachable[fi] = true; q.Enqueue(fi); }
                }
                while (q.Count > 0)
                {
                    int cur = q.Dequeue();
                    var ins = instrs[cur];
                    var flow = ins.OpCode.FlowControl;
                    if (flow == FlowControl.Branch)
                    {
                        if (ins.Operand is Instruction tgt && idxMap.TryGetValue(tgt, out int ti) && !reachable[ti]) { reachable[ti] = true; q.Enqueue(ti); }
                    }
                    else if (flow == FlowControl.Cond_Branch)
                    {
                        if (ins.Operand is Instruction tgt && idxMap.TryGetValue(tgt, out int ti) && !reachable[ti]) { reachable[ti] = true; q.Enqueue(ti); }
                        else if (ins.Operand is Instruction[] tgts)
                            foreach (var st in tgts)
                                if (idxMap.TryGetValue(st, out int si) && !reachable[si]) { reachable[si] = true; q.Enqueue(si); }
                        if (cur + 1 < instrs.Count && !reachable[cur + 1]) { reachable[cur + 1] = true; q.Enqueue(cur + 1); }
                    }
                    else if (flow != FlowControl.Return && flow != FlowControl.Throw)
                    {
                        if (cur + 1 < instrs.Count && !reachable[cur + 1]) { reachable[cur + 1] = true; q.Enqueue(cur + 1); }
                    }
                }
                for (int i = 0; i < instrs.Count; i++)
                {
                    if (!reachable[i] && instrs[i].OpCode != OpCodes.Nop)
                    {
                        instrs[i].OpCode = OpCodes.Nop;
                        instrs[i].Operand = null;
                        deadInstrsCleared++;
                    }
                }
                body.OptimizeBranches();
            }
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段0(折叠不透明谓词): 折叠={opaquePredicatesFolded}, 清理死指令={deadInstrsCleared}");

    // =========================================================================
    // 阶段 1：解析并内联还原 SmartAssembly MemberRefsProxy 动态代理委托
    // =========================================================================
    char[] saAlphabet =
    [
        '\u0001', '\u0002', '\u0003', '\u0004', '\u0005', '\u0006', '\a', '\b', '\u000e', '\u000f',
        '\u0010', '\u0011', '\u0012', '\u0013', '\u0014', '\u0015', '\u0016', '\u0017', '\u0018', '\u0019',
        '\u001a', '\u001b', '\u001c', '\u001d', '\u001e', '\u001f', '\u007f', '\u0080', '\u0081', '\u0082',
        '\u0083', '\u0084', '\u0086', '\u0087', '\u0088', '\u0089', '\u008a', '\u008b', '\u008c', '\u008d',
        '\u008e', '\u008f', '\u0090', '\u0091', '\u0092', '\u0093', '\u0094', '\u0095', '\u0096', '\u0097',
        '\u0098', '\u0099', '\u009a', '\u009b', '\u009c', '\u009d', '\u009e', '\u009f'
    ];
    var charToDigit = new Dictionary<char, int>(saAlphabet.Length);
    for (int i = 0; i < saAlphabet.Length; i++) charToDigit[saAlphabet[i]] = i;

    var proxyTypes = new HashSet<TypeDef>();
    var proxyInvokeMethods = new HashSet<MethodDef>();
    var proxyFieldMap = new Dictionary<FieldDef, (IMethod target, bool isVirt)>();

    foreach (var t in mod.Types)
    {
        if (!string.IsNullOrEmpty(t.Namespace.String)) continue;
        if (t.BaseType?.FullName != "System.MulticastDelegate") continue;
        if (!HasIllegalChars(t.Name.String)) continue;

        var invokeMethod = t.FindMethod("Invoke");
        if (invokeMethod == null) continue;

        bool anyResolved = false;
        foreach (var f in t.Fields)
        {
            if (!f.IsStatic) continue;
            var name = f.Name.String;
            bool isVirt = false;
            int val = 0;
            bool ok = true;
            for (int i = name.Length - 1; i >= 0; i--)
            {
                char c = name[i];
                if (c == '~') { isVirt = true; break; }
                if (charToDigit.TryGetValue(c, out int d)) val = val * 58 + d;
                else { ok = false; break; }
            }
            if (ok)
            {
                uint token = (uint)(val + 167772161); // 0x0A000001 + val
                if (mod.ResolveToken(token) is IMethod resolved)
                {
                    proxyFieldMap[f] = (resolved, isVirt);
                    anyResolved = true;
                }
            }
        }
        if (anyResolved)
        {
            proxyTypes.Add(t);
            proxyInvokeMethods.Add(invokeMethod);
        }
    }

    int proxyCallsInlined = 0;
    int proxyCallsSkipped = 0;
    var proxyRemainingFields = new HashSet<FieldDef>();

    foreach (var t in mod.GetTypes())
    {
        if (proxyTypes.Contains(t)) continue;
        foreach (var m in t.Methods)
        {
            if (!m.HasBody) continue;
            var instrs = m.Body.Instructions;
            bool hasProxyCall = false;
            for (int i = 0; i < instrs.Count; i++)
            {
                if (instrs[i].OpCode == OpCodes.Ldsfld && instrs[i].Operand is FieldDef fd && proxyFieldMap.ContainsKey(fd))
                {
                    hasProxyCall = true;
                    break;
                }
            }
            if (!hasProxyCall) continue;

            // 使用精确控制流（CFG）前向栈槽模拟追踪每条 ldsfld <proxyField> 到达 callvirt <proxyDelegate>::Invoke 的精确生产指令
            m.Body.SimplifyBranches();
            var instrIndex = new Dictionary<Instruction, int>(instrs.Count);
            for (int i = 0; i < instrs.Count; i++) instrIndex[instrs[i]] = i;

            var entryStacks = new int[instrs.Count][];
            var work = new Queue<int>();

            void Propagate(int targetIdx, int[] stack)
            {
                if (targetIdx < 0 || targetIdx >= instrs.Count) return;
                if (entryStacks[targetIdx] == null)
                {
                    entryStacks[targetIdx] = (int[])stack.Clone();
                    work.Enqueue(targetIdx);
                }
                else
                {
                    var existing = entryStacks[targetIdx];
                    if (existing.Length != stack.Length) return;
                    bool changed = false;
                    for (int k = 0; k < existing.Length; k++)
                    {
                        if (existing[k] != stack[k] && existing[k] != -1)
                        {
                            existing[k] = -1;
                            changed = true;
                        }
                    }
                    if (changed) work.Enqueue(targetIdx);
                }
            }

            Propagate(0, Array.Empty<int>());
            foreach (var eh in m.Body.ExceptionHandlers)
            {
                if (eh.HandlerStart != null && instrIndex.TryGetValue(eh.HandlerStart, out int hi))
                {
                    var hStack = (eh.HandlerType == ExceptionHandlerType.Catch || eh.HandlerType == ExceptionHandlerType.Filter)
                        ? new[] { -1 }
                        : Array.Empty<int>();
                    Propagate(hi, hStack);
                }
                if (eh.FilterStart != null && instrIndex.TryGetValue(eh.FilterStart, out int fi))
                {
                    Propagate(fi, new[] { -1 });
                }
            }

            while (work.Count > 0)
            {
                int idx = work.Dequeue();
                var ins = instrs[idx];
                var cur = entryStacks[idx];
                ins.CalculateStackUsage(m.HasReturnType, out int pushes, out int pops);

                int[] next;
                if (pops < 0)
                {
                    // leave / endfinally 等清空求值栈
                    next = Array.Empty<int>();
                }
                else if (ins.OpCode == OpCodes.Dup && cur.Length >= 1)
                {
                    next = new int[cur.Length + 1];
                    Array.Copy(cur, next, cur.Length);
                    next[cur.Length] = cur[^1];
                }
                else
                {
                    int keep = Math.Max(0, cur.Length - pops);
                    next = new int[keep + pushes];
                    if (keep > 0) Array.Copy(cur, next, keep);
                    for (int p = 0; p < pushes; p++) next[keep + p] = idx;
                }

                var flow = ins.OpCode.FlowControl;
                if (flow == FlowControl.Branch)
                {
                    if (ins.Operand is Instruction tgt && instrIndex.TryGetValue(tgt, out int ti))
                        Propagate(ti, next);
                }
                else if (flow == FlowControl.Cond_Branch)
                {
                    if (ins.Operand is Instruction tgt && instrIndex.TryGetValue(tgt, out int ti))
                        Propagate(ti, next);
                    else if (ins.Operand is Instruction[] tgts)
                    {
                        foreach (var st in tgts)
                            if (instrIndex.TryGetValue(st, out int si)) Propagate(si, next);
                    }
                    Propagate(idx + 1, next);
                }
                else if (flow != FlowControl.Return && flow != FlowControl.Throw)
                {
                    Propagate(idx + 1, next);
                }
            }

            var pairs = new List<(int ldsfldIdx, int invokeIdx, FieldDef fd)>();
            var ldsfldConsumers = new Dictionary<int, int>();

            for (int i = 0; i < instrs.Count; i++)
            {
                var ins = instrs[i];
                if ((ins.OpCode == OpCodes.Callvirt || ins.OpCode == OpCodes.Call)
                    && ins.Operand is MethodDef invokeMd
                    && proxyInvokeMethods.Contains(invokeMd))
                {
                    var cur = entryStacks[i];
                    int argCount = invokeMd.MethodSig.Params.Count;
                    int receiverSlot = cur != null ? cur.Length - argCount - 1 : -1;
                    if (cur != null && receiverSlot >= 0 && receiverSlot < cur.Length)
                    {
                        int prodIdx = cur[receiverSlot];
                        if (prodIdx >= 0
                            && instrs[prodIdx].OpCode == OpCodes.Ldsfld
                            && instrs[prodIdx].Operand is FieldDef fd
                            && proxyFieldMap.ContainsKey(fd)
                            && fd.DeclaringType == invokeMd.DeclaringType)
                        {
                            pairs.Add((prodIdx, i, fd));
                            ldsfldConsumers[prodIdx] = ldsfldConsumers.GetValueOrDefault(prodIdx) + 1;
                            continue;
                        }
                    }
                    proxyCallsSkipped++;
                }
            }

            foreach (var (ldIdx, invIdx, fd) in pairs)
            {
                // 仅当该 ldsfld 唯一服务于本次调用时替换（或同一个字段多处消费时也需全部对应同一 target）
                var (target, isVirt) = proxyFieldMap[fd];
                instrs[ldIdx].OpCode = OpCodes.Nop;
                instrs[ldIdx].Operand = null;
                instrs[invIdx].OpCode = isVirt ? OpCodes.Callvirt : OpCodes.Call;
                instrs[invIdx].Operand = target;
                proxyCallsInlined++;
            }

            // 检查是否还有残留的 proxy ldsfld
            for (int i = 0; i < instrs.Count; i++)
            {
                if (instrs[i].OpCode == OpCodes.Ldsfld && instrs[i].Operand is FieldDef remFd && proxyFieldMap.ContainsKey(remFd))
                    proxyRemainingFields.Add(remFd);
            }
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段1(动态代理内联): 已内联={proxyCallsInlined}, 跳过={proxyCallsSkipped}, 残留代理字段={proxyRemainingFields.Count}");

    // =========================================================================
    // 阶段 2：精确剥离 SmartExceptionsCore 崩溃上报 try/catch 包装
    // =========================================================================
    var smartExcNs = "\u009C\u0002";
    int handlersStripped = 0;
    int handlersSkipped = 0;
    int methodsCleaned = 0;

    static bool IsSmartExceptionsCatch(CilBody body, ExceptionHandler eh, string smartExcNs)
    {
        if (eh.HandlerType != ExceptionHandlerType.Catch) return false;
        if (eh.CatchType?.FullName != "System.Exception") return false;
        if (eh.HandlerStart == null) return false;

        var instrs = body.Instructions;
        int start = instrs.IndexOf(eh.HandlerStart);
        int end = eh.HandlerEnd != null ? instrs.IndexOf(eh.HandlerEnd) : instrs.Count;
        if (start < 0 || end <= start) return false;

        bool callsSmartExc = false;
        bool endsWithRethrow = false;

        for (int i = start; i < end; i++)
        {
            var ins = instrs[i];
            var code = ins.OpCode.Code;
            if (code == Code.Call || code == Code.Callvirt || code == Code.Newobj)
            {
                if (ins.Operand is IMethod im && im.DeclaringType?.Namespace == smartExcNs)
                {
                    callsSmartExc = true;
                }
                else if (code == Code.Call && ins.Operand is IMethod im2
                    && im2.DeclaringType?.FullName == "System.IntPtr" && im2.Name == "op_Explicit")
                {
                    // 允许 SmartAssembly 捕获指针参数时调用 IntPtr.op_Explicit
                }
                else
                {
                    // 包含业务调用，绝不剥离！
                    return false;
                }
            }
            else if (code == Code.Rethrow)
            {
                endsWithRethrow = true;
            }
            else if (code == Code.Stfld || code == Code.Stsfld || code == Code.Throw)
            {
                // 修改对象/静态字段或抛出新异常，非纯上报器
                return false;
            }
        }
        return callsSmartExc && endsWithRethrow;
    }

    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            if (!m.HasBody || m.Body.ExceptionHandlers.Count == 0) continue;
            var body = m.Body;
            var toRemove = new List<ExceptionHandler>();
            foreach (var eh in body.ExceptionHandlers)
            {
                if (IsSmartExceptionsCatch(body, eh, smartExcNs))
                    toRemove.Add(eh);
                else if (eh.HandlerType == ExceptionHandlerType.Catch && eh.HandlerStart != null)
                {
                    // 检查是否含 SmartExceptions 调用但未通过严格检查
                    int s = body.Instructions.IndexOf(eh.HandlerStart);
                    int e = eh.HandlerEnd != null ? body.Instructions.IndexOf(eh.HandlerEnd) : body.Instructions.Count;
                    for (int i = s; i < e && i >= 0; i++)
                    {
                        if (body.Instructions[i].Operand is IMethod im && im.DeclaringType?.Namespace == smartExcNs)
                        {
                            handlersSkipped++;
                            break;
                        }
                    }
                }
            }
            if (toRemove.Count == 0) continue;

            methodsCleaned++;
            body.SimplifyBranches();
            var instrs = body.Instructions;
            var removedRanges = new List<(int start, int end)>();

            foreach (var eh in toRemove)
            {
                int hs = instrs.IndexOf(eh.HandlerStart);
                int he = eh.HandlerEnd != null ? instrs.IndexOf(eh.HandlerEnd) : instrs.Count;
                if (hs >= 0 && he > hs)
                    removedRanges.Add((hs, he));
                body.ExceptionHandlers.Remove(eh);
                handlersStripped++;
            }

            // 将被移除的 catch 块指令置为 nop，并把 try 块中不再处于任何保护区内的 leave 改为 br
            foreach (var (hs, he) in removedRanges)
            {
                for (int i = hs; i < he; i++)
                {
                    instrs[i].OpCode = OpCodes.Nop;
                    instrs[i].Operand = null;
                }
            }

            // 如果指令原本是 leave/leave.s，且不再跨出任何剩余 ExceptionHandler 的 try/handler 区域，改为 br
            for (int i = 0; i < instrs.Count; i++)
            {
                var ins = instrs[i];
                if ((ins.OpCode == OpCodes.Leave || ins.OpCode == OpCodes.Leave_S) && ins.Operand is Instruction target)
                {
                    int targetIdx = instrs.IndexOf(target);
                    bool crossesAny = false;
                    foreach (var rem in body.ExceptionHandlers)
                    {
                        int ts = instrs.IndexOf(rem.TryStart);
                        int te = rem.TryEnd != null ? instrs.IndexOf(rem.TryEnd) : instrs.Count;
                        int rhs = instrs.IndexOf(rem.HandlerStart);
                        int rhe = rem.HandlerEnd != null ? instrs.IndexOf(rem.HandlerEnd) : instrs.Count;
                        bool inTry = i >= ts && i < te;
                        bool tgtInTry = targetIdx >= ts && targetIdx < te;
                        bool inH = i >= rhs && i < rhe;
                        bool tgtInH = targetIdx >= rhs && targetIdx < rhe;
                        if ((inTry && !tgtInTry) || (inH && !tgtInH))
                        {
                            crossesAny = true;
                            break;
                        }
                    }
                    if (!crossesAny)
                    {
                        ins.OpCode = OpCodes.Br;
                    }
                }
            }

            body.OptimizeBranches();
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段2(剥离SmartExceptions): 清理方法={methodsCleaned}, 剥离handler={handlersStripped}, 跳过非标准={handlersSkipped}");

    // 移除已完全无引用的 proxyTypes（减少导出冗余文件 535 个）
    int removedProxyTypes = 0;
    if (proxyRemainingFields.Count == 0 && proxyCallsSkipped == 0)
    {
        foreach (var pt in proxyTypes)
        {
            if (mod.Types.Remove(pt)) removedProxyTypes++;
        }
        Console.WriteLine($"[IlPreprocessor] 已清理完全无引用的代理委托类型: {removedProxyTypes}");
    }

    // =========================================================================
    // 阶段 3：无冲突保映射符号规范化
    // =========================================================================
    var mapEntries = new List<string>();
    var nsMap = new Dictionary<string, string>(StringComparer.Ordinal);
    var typeNewName = new Dictionary<TypeDef, string>();
    var fieldNewName = new Dictionary<FieldDef, string>();
    var methodNewName = new Dictionary<MethodDef, string>();
    var propNewName = new Dictionary<PropertyDef, string>();
    var eventNewName = new Dictionary<EventDef, string>();

    static bool IsLegalIdent(string name, bool allowDots, bool allowBacktick)
    {
        if (string.IsNullOrEmpty(name)) return true;
        if (name.StartsWith('<') || name.StartsWith("CS$<>", StringComparison.Ordinal) || name is ".ctor" or ".cctor") return true;
        foreach (var c in name)
        {
            if (c < 0x20 || c >= 0x7F) return false;
            bool ok = char.IsLetterOrDigit(c) || c == '_' || (allowDots && c == '.') || (allowBacktick && c == '`');
            if (!ok) return false;
        }
        if (char.IsDigit(name[0])) return false;
        return true;
    }

    static string HexEncode(string s) => Convert.ToHexString(Encoding.UTF8.GetBytes(s));

    string GetMappedNamespace(string ns)
    {
        if (string.IsNullOrEmpty(ns) || IsLegalIdent(ns, allowDots: true, allowBacktick: false)) return ns;
        if (!nsMap.TryGetValue(ns, out var mapped))
        {
            // 若是多段命名空间，仅替换非法段
            var parts = ns.Split('.');
            for (int i = 0; i < parts.Length; i++)
            {
                if (!IsLegalIdent(parts[i], allowDots: false, allowBacktick: false))
                    parts[i] = $"ObfN_{HexEncode(parts[i])}";
            }
            mapped = string.Join('.', parts);
            nsMap[ns] = mapped;
            mapEntries.Add($"namespace\t0x00000000\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(ns))}\t{mapped}");
        }
        return mapped;
    }

    // 3.0 预先反序列化所有 CustomAttribute，使所有 typeof(...) 参数绑定为内存中的活 TypeDef 对象，
    // 这样在 3.1 改名后 dnlib 写出时会自动使用新类型名与新命名空间！
    static void TouchCustomAttrs(IHasCustomAttribute target)
    {
        if (!target.HasCustomAttributes) return;
        foreach (var ca in target.CustomAttributes)
        {
            _ = ca.ConstructorArguments.Count;
            _ = ca.NamedArguments.Count;
        }
    }
    TouchCustomAttrs(mod);
    if (mod.Assembly != null) TouchCustomAttrs(mod.Assembly);
    foreach (var t in mod.GetTypes())
    {
        TouchCustomAttrs(t);
        foreach (var f in t.Fields) TouchCustomAttrs(f);
        foreach (var p in t.Properties) TouchCustomAttrs(p);
        foreach (var e in t.Events) TouchCustomAttrs(e);
        foreach (var m in t.Methods)
        {
            TouchCustomAttrs(m);
            foreach (var pd in m.ParamDefs) TouchCustomAttrs(pd);
        }
    }

    // 3.1 规范化命名空间与类型名（保证同命名空间/同宿主类型内不重名）
    // 同时记录改名前的原始 FullName -> TypeDef 映射，供阶段 3.5 修复 CustomAttribute 中的 typeof(...)
    var oldFullNameToType = new Dictionary<string, TypeDef>(StringComparer.Ordinal);
    foreach (var t in mod.GetTypes())
    {
        if (!t.IsGlobalModuleType)
            oldFullNameToType[t.FullName] = t;
    }

    var usedTypeKeys = new HashSet<string>(StringComparer.Ordinal);
    foreach (var t in mod.GetTypes())
    {
        if (t.IsGlobalModuleType) continue;
        var origNs = t.Namespace.String;
        var origName = t.Name.String;
        var newNs = t.DeclaringType == null ? GetMappedNamespace(origNs) : origNs;
        var newName = origName;

        // 保留泛型 arity 后缀 `N
        string basePart = origName;
        string aritySuffix = string.Empty;
        int bt = origName.IndexOf('`');
        if (bt >= 0)
        {
            basePart = origName[..bt];
            aritySuffix = origName[bt..];
        }

        if (!IsLegalIdent(basePart, allowDots: false, allowBacktick: false))
        {
            newName = $"ObfT_{t.Rid:X4}{aritySuffix}";
        }

        // 检查同作用域重名
        string scopePrefix = t.DeclaringType != null ? $"nested:{t.DeclaringType.MDToken.Raw:X8}:" : $"ns:{newNs}:";
        if (!usedTypeKeys.Add(scopePrefix + newName))
        {
            newName = $"{(IsLegalIdent(basePart, false, false) ? basePart : "ObfT")}_{t.Rid:X4}{aritySuffix}";
            usedTypeKeys.Add(scopePrefix + newName);
        }

        if (newNs != origNs) t.Namespace = newNs;
        if (newName != origName)
        {
            typeNewName[t] = newName;
            mapEntries.Add($"type\t0x{t.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(origName))}\t{newName}");
            t.Name = newName;
        }

        // 泛型参数
        for (int i = 0; i < t.GenericParameters.Count; i++)
        {
            var gp = t.GenericParameters[i];
            if (!IsLegalIdent(gp.Name.String, false, false))
            {
                var gn = $"T_{t.Rid:X4}_{i}";
                mapEntries.Add($"generic\t0x{gp.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(gp.Name.String))}\t{gn}");
                gp.Name = gn;
            }
        }
    }

    // 3.1b 同步本地模块内指向自身 TypeDef 的 TypeRef（防止出现 using _0004_0002 等未映射命名空间）
    int typeRefsUpdated = 0;
    foreach (var tr in mod.GetTypeRefs())
    {
        if (tr.ResolutionScope == mod || tr.ResolutionScope is AssemblyRef ar && ar.Name == mod.Assembly?.Name)
        {
            if (HasIllegalChars(tr.Namespace.String))
            {
                tr.Namespace = GetMappedNamespace(tr.Namespace.String);
                typeRefsUpdated++;
            }
        }
    }

    // 3.1c 反转 SmartAssembly "Seal Classes" 对含虚方法类造成的 CS0549（sealed 类型不能声明新 virtual 成员）
    int unsealedClasses = 0;
    foreach (var t in mod.GetTypes())
    {
        if (!t.IsSealed || t.IsValueType || t.IsEnum || t.IsInterface) continue;
        if (t.BaseType?.FullName is "System.MulticastDelegate" or "System.Delegate") continue;
        bool hasNewVirtual = t.Methods.Any(m => m.IsVirtual && !m.IsFinal && m.IsNewSlot && !m.IsPrivate);
        if (hasNewVirtual)
        {
            t.IsSealed = false;
            unsealedClasses++;
        }
    }

    // 3.1d 消除 SmartAssembly 降低类型可见性引起的 CS0050/CS0051/CS0052/CS0060/CS0122
    // 先将包含嵌套 ObfT_*（混淆异步状态机）的 <>c 闭包类改名为显式 ObfClosure_XXXX，避免 ILSpy 隐藏外层 <>c 却引用其嵌套 ObfT_*（CS0246）
    int exposedObfClosures = 0;
    foreach (var t in mod.GetTypes())
    {
        if (t.DeclaringType != null && t.Name.String.StartsWith("<", StringComparison.Ordinal)
            && t.NestedTypes.Any(nt => nt.Name.String.StartsWith("ObfT_", StringComparison.Ordinal)))
        {
            var oldN = t.Name.String;
            var newN = $"ObfClosure_{t.Rid:X4}";
            t.Name = newN;
            mapEntries.Add($"type\t0x{t.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(oldN))}\t{newN}");
            for (int ci = t.CustomAttributes.Count - 1; ci >= 0; ci--)
            {
                if (t.CustomAttributes[ci].TypeFullName == "System.Runtime.CompilerServices.CompilerGeneratedAttribute")
                    t.CustomAttributes.RemoveAt(ci);
            }
            exposedObfClosures++;
        }
    }

    // 将 ObfT_*（含嵌套私有异步状态机/闭包 ObfT_*）及公开成员引用的类型提升为可访问，并沿继承链传递提升
    // 严格跳过以 '<' 开头的编译器生成闭包/迭代器类型，以免破坏 ILSpy 的 lambda/yield 还原
    int promotedObfTypes = 0;
    void PromoteTypeAndBases(TypeDef td)
    {
        if (td.IsGlobalModuleType) return;
        if (td.Name.String.StartsWith("<", StringComparison.Ordinal)) return;
        if (td.DeclaringType == null)
        {
            if (!td.IsPublic) { td.Visibility = TypeAttributes.Public; promotedObfTypes++; }
        }
        else
        {
            if (!td.IsNestedPublic && (td.IsNestedAssembly || td.Name.String.StartsWith("ObfT_", StringComparison.Ordinal) || td.Name.String.StartsWith("ObfClosure_", StringComparison.Ordinal)))
            {
                td.Visibility = TypeAttributes.NestedPublic;
                promotedObfTypes++;
            }
            PromoteTypeAndBases(td.DeclaringType);
        }
        var bt = td.BaseType;
        TypeDef? baseTd = bt as TypeDef;
        if (baseTd == null && bt is TypeSpec bts) baseTd = bts.TypeSig?.TryGetTypeDef();
        if (baseTd != null) PromoteTypeAndBases(baseTd);
    }

    foreach (var t in mod.GetTypes())
    {
        if (t.IsGlobalModuleType) continue;
        if (!t.Name.String.StartsWith("ObfT_", StringComparison.Ordinal) && !t.Name.String.StartsWith("ObfClosure_", StringComparison.Ordinal)) continue;
        PromoteTypeAndBases(t);
        // 同步开放 ObfT_* / ObfClosure_* 嵌套状态机/闭包内部的私有混淆字段与方法（防止同外部类访问报 CS0122）
        if (t.DeclaringType != null)
        {
            foreach (var f in t.Fields)
                if (f.IsPrivate && (HasIllegalChars(f.Name.String) || t.Name.String.StartsWith("ObfClosure_", StringComparison.Ordinal))) f.Access = FieldAttributes.Assembly;
            foreach (var m in t.Methods)
                if (m.IsPrivate && (HasIllegalChars(m.Name.String) || t.Name.String.StartsWith("ObfClosure_", StringComparison.Ordinal)) && m.Overrides.Count == 0) m.Access = MethodAttributes.Assembly;
        }
    }
    // 再次扫描所有 public 字段/方法，若引用了更低可见性的本地类型（如 ObfT_22F3 / ObfT_22DA），一并提升
    void PromoteTypeSig(TypeSig? sig)
    {
        if (sig == null) return;
        if (sig is GenericInstSig gis)
        {
            PromoteTypeSig(gis.GenericType);
            foreach (var ga in gis.GenericArguments) PromoteTypeSig(ga);
            return;
        }
        if (sig is NonLeafSig nls) { PromoteTypeSig(nls.Next); return; }
        var td = sig.TryGetTypeDef();
        if (td != null && !td.Name.String.StartsWith("<", StringComparison.Ordinal) && (td.IsNestedPrivate || td.IsNestedAssembly || !td.IsPublic))
        {
            if (td.DeclaringType != null) { td.Visibility = TypeAttributes.NestedPublic; PromoteTypeAndBases(td.DeclaringType); }
            else { td.Visibility = TypeAttributes.Public; }
            promotedObfTypes++;
        }
    }
    foreach (var t in mod.GetTypes())
    {
        foreach (var f in t.Fields)
            if (f.IsPublic || f.IsFamily || f.IsFamilyOrAssembly || f.IsAssembly) PromoteTypeSig(f.FieldType);
        foreach (var m in t.Methods)
        {
            if (!m.IsPublic && !m.IsFamily && !m.IsFamilyOrAssembly && !m.IsAssembly) continue;
            if (m.MethodSig == null) continue;
            PromoteTypeSig(m.MethodSig.RetType);
            foreach (var p in m.MethodSig.Params) PromoteTypeSig(p);
        }
    }

    // 3.2 建立虚拟/接口方法覆盖等价类（Union-Find），确保基类/接口与派生类覆写方法同步改名
    var ufParent = new Dictionary<MethodDef, MethodDef>();
    MethodDef FindRoot(MethodDef x)
    {
        if (!ufParent.TryGetValue(x, out var p)) return ufParent[x] = x;
        if (p == x) return x;
        return ufParent[x] = FindRoot(p);
    }
    void UnionMethods(MethodDef a, MethodDef b)
    {
        var ra = FindRoot(a);
        var rb = FindRoot(b);
        if (ra == rb) return;
        // 优先让非混淆/合法名或更小 RID 的成为根
        bool aLegal = IsLegalIdent(ra.Name.String, false, false);
        bool bLegal = IsLegalIdent(rb.Name.String, false, false);
        if (bLegal && !aLegal) (ra, rb) = (rb, ra);
        else if (aLegal == bLegal && rb.Rid < ra.Rid) (ra, rb) = (rb, ra);
        ufParent[rb] = ra;
    }

    static bool SigMatches(MethodDef a, MethodDef b)
    {
        if (a.MethodSig == null || b.MethodSig == null) return false;
        if (a.MethodSig.GenParamCount != b.MethodSig.GenParamCount) return false;
        if (a.MethodSig.Params.Count != b.MethodSig.Params.Count) return false;
        var cmp = new SigComparer(SigComparerOptions.IgnoreModifiers);
        if (!cmp.Equals(a.MethodSig.RetType, b.MethodSig.RetType)) return false;
        for (int i = 0; i < a.MethodSig.Params.Count; i++)
        {
            if (!cmp.Equals(a.MethodSig.Params[i], b.MethodSig.Params[i])) return false;
        }
        return true;
    }

    static TypeDef? ResolveLocalTypeDef(ITypeDefOrRef? tdr)
    {
        if (tdr is TypeDef td) return td;
        if (tdr is TypeSpec ts)
        {
            var sig = ts.TypeSig;
            if (sig is GenericInstSig gis) return gis.GenericType?.TypeDefOrRef as TypeDef;
            return sig?.TryGetTypeDef();
        }
        return null;
    }

    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            if (!m.IsVirtual) continue;
            FindRoot(m);

            // 显式 MethodImpl 覆盖
            foreach (var ov in m.Overrides)
            {
                if (ov.MethodDeclaration is MethodDef targetMd)
                    UnionMethods(m, targetMd);
                else if (ov.MethodDeclaration is MemberRef mr && ResolveLocalTypeDef(mr.DeclaringType) is TypeDef td)
                {
                    foreach (var cand in td.Methods)
                    {
                        if (cand.Name == mr.Name && cand.MethodSig?.Params.Count == mr.MethodSig?.Params.Count)
                            UnionMethods(m, cand);
                    }
                }
            }

            // 隐式基类虚方法覆盖
            if (!m.IsNewSlot)
            {
                var curBase = ResolveLocalTypeDef(t.BaseType);
                while (curBase != null)
                {
                    foreach (var bm in curBase.Methods)
                    {
                        if (bm.IsVirtual && bm.Name == m.Name && SigMatches(m, bm))
                        {
                            UnionMethods(m, bm);
                            break;
                        }
                    }
                    curBase = ResolveLocalTypeDef(curBase.BaseType);
                }
            }

            // 隐式接口方法实现
            foreach (var ifaceImpl in t.Interfaces)
            {
                var iface = ResolveLocalTypeDef(ifaceImpl.Interface);
                if (iface == null) continue;
                foreach (var im in iface.Methods)
                {
                    if (im.Name == m.Name && SigMatches(m, im))
                        UnionMethods(m, im);
                }
            }
        }
    }

    // 3.2b 还原 SmartAssembly Prune Metadata 剥离的属性/事件元数据，并规范化显式接口实现命名
    // 避免 private 显式接口方法改名撞车（CS0111/CS0535/CS0738/CS0683/CS0470）
    int restoredProps = 0;
    int restoredEvents = 0;
    int explicitImplFixed = 0;

    static string FormatInterfacePrefix(ITypeDefOrRef? declType)
    {
        if (declType == null) return "Iface";
        if (declType is TypeSpec ts && ts.TypeSig is GenericInstSig gis)
        {
            var gName = gis.GenericType?.FullName ?? "Iface";
            int bt = gName.IndexOf('`');
            if (bt > 0) gName = gName[..bt];
            var args = string.Join(",", gis.GenericArguments.Select(a => a.FullName));
            return $"{gName}<{args}>";
        }
        return declType.FullName;
    }

    foreach (var t in mod.GetTypes())
    {
        var attachedGetters = t.Properties.Where(p => p.GetMethod != null).Select(p => p.GetMethod).ToHashSet();
        var attachedSetters = t.Properties.Where(p => p.SetMethod != null).Select(p => p.SetMethod).ToHashSet();
        var attachedAdders = t.Events.Where(e => e.AddMethod != null).Select(e => e.AddMethod).ToHashSet();
        var attachedRemovers = t.Events.Where(e => e.RemoveMethod != null).Select(e => e.RemoveMethod).ToHashSet();

        foreach (var m in t.Methods)
        {
            if (m.Overrides.Count == 0) continue;
            var ovMethod = m.Overrides[0].MethodDeclaration;
            if (ovMethod == null) continue;
            var ovName = ovMethod.Name.String;
            if (!IsLegalIdent(ovName, false, false)) continue;

            bool isExplicitPrivate = m.IsPrivate;
            string ifacePrefix = isExplicitPrivate ? FormatInterfacePrefix(ovMethod.DeclaringType) + "." : "";

            // 还原被 SmartAssembly 裁剪的 PropertyDef（get_/set_）
            if (ovName.StartsWith("get_", StringComparison.Ordinal) || ovName.StartsWith("set_", StringComparison.Ordinal))
            {
                bool isGetter = ovName.StartsWith("get_", StringComparison.Ordinal);
                if ((isGetter && !attachedGetters.Contains(m)) || (!isGetter && !attachedSetters.Contains(m)))
                {
                    var propName = ifacePrefix + ovName[4..];
                    var prop = t.Properties.FirstOrDefault(p => p.Name == propName && ((isGetter && p.GetMethod == null) || (!isGetter && p.SetMethod == null)));
                    if (prop == null && m.MethodSig != null)
                    {
                        PropertySig? psig = isGetter
                            ? PropertySig.CreateInstance(m.MethodSig.RetType, m.MethodSig.Params.ToArray())
                            : (m.MethodSig.Params.Count >= 1
                                ? PropertySig.CreateInstance(m.MethodSig.Params[^1], m.MethodSig.Params.Take(m.MethodSig.Params.Count - 1).ToArray())
                                : null);
                        if (psig != null)
                        {
                            prop = new PropertyDefUser(propName, psig);
                            t.Properties.Add(prop);
                            restoredProps++;
                        }
                    }
                    if (prop != null)
                    {
                        if (isGetter) { prop.GetMethod = m; attachedGetters.Add(m); }
                        else { prop.SetMethod = m; attachedSetters.Add(m); }
                    }
                }
                if (isExplicitPrivate)
                {
                    var targetMName = ifacePrefix + ovName;
                    if (m.Name.String != targetMName)
                    {
                        methodNewName[m] = targetMName;
                        explicitImplFixed++;
                    }
                }
                else if (!IsLegalIdent(m.Name.String, false, false))
                {
                    methodNewName[m] = ovName;
                }
                continue;
            }

            // 还原被 SmartAssembly 裁剪的 EventDef（add_/remove_）
            if (ovName.StartsWith("add_", StringComparison.Ordinal) || ovName.StartsWith("remove_", StringComparison.Ordinal))
            {
                bool isAdd = ovName.StartsWith("add_", StringComparison.Ordinal);
                if ((isAdd && !attachedAdders.Contains(m)) || (!isAdd && !attachedRemovers.Contains(m)))
                {
                    var evtName = ifacePrefix + ovName[(isAdd ? 4 : 7)..];
                    var evt = t.Events.FirstOrDefault(e => e.Name == evtName && ((isAdd && e.AddMethod == null) || (!isAdd && e.RemoveMethod == null)));
                    if (evt == null && m.MethodSig != null && m.MethodSig.Params.Count == 1)
                    {
                        var evtType = m.MethodSig.Params[0].ToTypeDefOrRef();
                        if (evtType != null)
                        {
                            evt = new EventDefUser(evtName, evtType);
                            t.Events.Add(evt);
                            restoredEvents++;
                        }
                    }
                    if (evt != null)
                    {
                        if (isAdd) { evt.AddMethod = m; attachedAdders.Add(m); }
                        else { evt.RemoveMethod = m; attachedRemovers.Add(m); }
                    }
                }
                if (isExplicitPrivate)
                {
                    var targetMName = ifacePrefix + ovName;
                    if (m.Name.String != targetMName)
                    {
                        methodNewName[m] = targetMName;
                        explicitImplFixed++;
                    }
                }
                else if (!IsLegalIdent(m.Name.String, false, false))
                {
                    methodNewName[m] = ovName;
                }
                continue;
            }

            // 普通显式接口方法（如 private IEnumerable.GetEnumerator）：使用完整接口限定名避免与 public GetEnumerator 冲突
            if (isExplicitPrivate)
            {
                var targetMName = ifacePrefix + ovName;
                if (m.Name.String != targetMName)
                {
                    methodNewName[m] = targetMName;
                    explicitImplFixed++;
                }
            }
            else if (!IsLegalIdent(m.Name.String, false, false))
            {
                bool dup = t.Methods.Any(other => other != m && other.Name == ovName && SigMatches(other, m));
                if (!dup) methodNewName[m] = ovName;
            }
        }

        // 额外处理被 SmartAssembly Prune Metadata 剥离的隐式接口/公开 [SpecialName] 属性/事件访问器（如 OculusStreamer.add_DeviceCreated / get_GraphicsDevice）
        foreach (var m in t.Methods)
        {
            if (!m.IsSpecialName || m.IsPrivate) continue;
            var mn = methodNewName.TryGetValue(m, out var rn) ? rn : m.Name.String;
            if (!IsLegalIdent(mn, false, false)) continue;

            if ((mn.StartsWith("get_", StringComparison.Ordinal) || mn.StartsWith("set_", StringComparison.Ordinal)) && mn.Length > 4)
            {
                bool isGetter = mn.StartsWith("get_", StringComparison.Ordinal);
                if ((isGetter && !attachedGetters.Contains(m)) || (!isGetter && !attachedSetters.Contains(m)))
                {
                    var propName = mn[4..];
                    var prop = t.Properties.FirstOrDefault(p => p.Name == propName && ((isGetter && p.GetMethod == null) || (!isGetter && p.SetMethod == null)));
                    if (prop == null && m.MethodSig != null)
                    {
                        PropertySig? psig = isGetter
                            ? (m.IsStatic ? PropertySig.CreateStatic(m.MethodSig.RetType, m.MethodSig.Params.ToArray()) : PropertySig.CreateInstance(m.MethodSig.RetType, m.MethodSig.Params.ToArray()))
                            : (m.MethodSig.Params.Count >= 1
                                ? (m.IsStatic ? PropertySig.CreateStatic(m.MethodSig.Params[^1], m.MethodSig.Params.Take(m.MethodSig.Params.Count - 1).ToArray()) : PropertySig.CreateInstance(m.MethodSig.Params[^1], m.MethodSig.Params.Take(m.MethodSig.Params.Count - 1).ToArray()))
                                : null);
                        if (psig != null)
                        {
                            prop = new PropertyDefUser(propName, psig);
                            t.Properties.Add(prop);
                            restoredProps++;
                        }
                    }
                    if (prop != null)
                    {
                        if (isGetter) { prop.GetMethod = m; attachedGetters.Add(m); }
                        else { prop.SetMethod = m; attachedSetters.Add(m); }
                    }
                }
            }
            else if ((mn.StartsWith("add_", StringComparison.Ordinal) || mn.StartsWith("remove_", StringComparison.Ordinal)) && mn.Length > 7)
            {
                bool isAdd = mn.StartsWith("add_", StringComparison.Ordinal);
                if ((isAdd && !attachedAdders.Contains(m)) || (!isAdd && !attachedRemovers.Contains(m)))
                {
                    var evtName = mn[(isAdd ? 4 : 7)..];
                    var evt = t.Events.FirstOrDefault(e => e.Name == evtName && ((isAdd && e.AddMethod == null) || (!isAdd && e.RemoveMethod == null)));
                    if (evt == null && m.MethodSig != null && m.MethodSig.Params.Count == 1)
                    {
                        var evtType = m.MethodSig.Params[0].ToTypeDefOrRef();
                        if (evtType != null)
                        {
                            evt = new EventDefUser(evtName, evtType);
                            t.Events.Add(evt);
                            restoredEvents++;
                        }
                    }
                    if (evt != null)
                    {
                        if (isAdd) { evt.AddMethod = m; attachedAdders.Add(m); }
                        else { evt.RemoveMethod = m; attachedRemovers.Add(m); }
                    }
                }
            }
        }
    }

    // 为所有仍包含非法字符的方法等价类分配统一名称
    var groupNewName = new Dictionary<MethodDef, string>();
    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            if (methodNewName.ContainsKey(m)) continue;
            if (IsLegalIdent(m.Name.String, false, false)) continue;

            if (m.IsVirtual)
            {
                var root = FindRoot(m);
                if (!groupNewName.TryGetValue(root, out var gName))
                {
                    gName = IsLegalIdent(root.Name.String, false, false)
                        ? root.Name.String
                        : $"ObfM_{root.Rid:X5}";
                    groupNewName[root] = gName;
                }
                methodNewName[m] = gName;
            }
            else
            {
                methodNewName[m] = $"ObfM_{m.Rid:X5}";
            }
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段3辅助: TypeRef={typeRefsUpdated}, 解除sealed={unsealedClasses}, 提升可见性={promotedObfTypes}, 还原属性={restoredProps}, 还原事件={restoredEvents}, 规范显式接口={explicitImplFixed}");

    // 3.3 在改名之前记录所有 FieldDef/MethodDef 的原始名称，供 3.4 精确同步泛型实例 MemberRef！
    var origFieldNames = new Dictionary<FieldDef, string>();
    var origMethodNames = new Dictionary<MethodDef, string>();
    foreach (var t in mod.GetTypes())
    {
        foreach (var f in t.Fields) origFieldNames[f] = f.Name.String;
        foreach (var m in t.Methods) origMethodNames[m] = m.Name.String;
    }

    // 3.3 对字段、属性、事件与参数去重规范化（严防同类型内字段/方法/属性/嵌套类型重名）
    foreach (var t in mod.GetTypes())
    {
        var reservedNames = new HashSet<string>(StringComparer.Ordinal) { t.Name.String };
        foreach (var nt in t.NestedTypes) reservedNames.Add(nt.Name.String);
        foreach (var m in t.Methods)
        {
            var mn = methodNewName.TryGetValue(m, out var rn) ? rn : m.Name.String;
            reservedNames.Add(mn);
        }

        // 属性（严禁覆盖显式接口属性或已含合法点分接口名的属性！）
        foreach (var p in t.Properties)
        {
            var orig = p.Name.String;
            bool isExplicitIfaceProp = (p.GetMethod?.Overrides.Count > 0 || p.SetMethod?.Overrides.Count > 0)
                || (!HasIllegalChars(orig) && orig.Contains('.'));
            if (isExplicitIfaceProp)
            {
                reservedNames.Add(orig);
                continue;
            }
            if (!IsLegalIdent(orig, false, false))
            {
                var nn = $"ObfP_{p.Rid:X5}";
                while (!reservedNames.Add(nn)) nn += "_";
                propNewName[p] = nn;
                mapEntries.Add($"property\t0x{p.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(orig))}\t{nn}");
                p.Name = nn;
                // 同步更新 get_/set_ 访问器名称以保持标准属性语法
                if (p.GetMethod != null && !IsLegalIdent(p.GetMethod.Name.String, false, false) && !methodNewName.ContainsKey(p.GetMethod))
                {
                    methodNewName[p.GetMethod] = "get_" + nn;
                }
                if (p.SetMethod != null && !IsLegalIdent(p.SetMethod.Name.String, false, false) && !methodNewName.ContainsKey(p.SetMethod))
                {
                    methodNewName[p.SetMethod] = "set_" + nn;
                }
            }
            else
            {
                reservedNames.Add(orig);
            }
        }

        // 事件（严禁覆盖显式接口事件或已含合法点分接口名的事件！）
        foreach (var e in t.Events)
        {
            var orig = e.Name.String;
            bool isExplicitIfaceEvt = (e.AddMethod?.Overrides.Count > 0 || e.RemoveMethod?.Overrides.Count > 0)
                || (!HasIllegalChars(orig) && orig.Contains('.'));
            if (isExplicitIfaceEvt)
            {
                reservedNames.Add(orig);
                continue;
            }
            if (!IsLegalIdent(orig, false, false))
            {
                var nn = $"ObfE_{e.Rid:X5}";
                while (!reservedNames.Add(nn)) nn += "_";
                eventNewName[e] = nn;
                mapEntries.Add($"event\t0x{e.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(orig))}\t{nn}");
                e.Name = nn;
                if (e.AddMethod != null && !IsLegalIdent(e.AddMethod.Name.String, false, false) && !methodNewName.ContainsKey(e.AddMethod))
                    methodNewName[e.AddMethod] = "add_" + nn;
                if (e.RemoveMethod != null && !IsLegalIdent(e.RemoveMethod.Name.String, false, false) && !methodNewName.ContainsKey(e.RemoveMethod))
                    methodNewName[e.RemoveMethod] = "remove_" + nn;
            }
            else
            {
                reservedNames.Add(orig);
            }
        }

        // 字段（同一类中绝对不允许两个字段同名，或与方法/属性/嵌套类型同名）
        var usedFields = new HashSet<string>(reservedNames, StringComparer.Ordinal);
        foreach (var f in t.Fields)
        {
            var orig = f.Name.String;
            if (!IsLegalIdent(orig, false, false) || usedFields.Contains(orig))
            {
                // 若字段原本就是合法名称但撞名（例如枚举或 backing field），只有混淆字段或冲突字段才改名
                if (!IsLegalIdent(orig, false, false))
                {
                    var nn = $"ObfF_{f.Rid:X5}";
                    while (!usedFields.Add(nn)) nn += "_";
                    fieldNewName[f] = nn;
                    mapEntries.Add($"field\t0x{f.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(orig))}\t{nn}");
                    f.Name = nn;
                }
            }
            else
            {
                usedFields.Add(orig);
            }
        }

        // 应用方法改名并清理非法参数/泛型参数名
        foreach (var m in t.Methods)
        {
            if (methodNewName.TryGetValue(m, out var nn) && nn != m.Name.String)
            {
                mapEntries.Add($"method\t0x{m.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(m.Name.String))}\t{nn}");
                m.Name = nn;
            }

            for (int i = 0; i < m.GenericParameters.Count; i++)
            {
                var gp = m.GenericParameters[i];
                if (!IsLegalIdent(gp.Name.String, false, false))
                {
                    var gn = $"TM_{m.Rid:X5}_{i}";
                    mapEntries.Add($"mgeneric\t0x{gp.MDToken.Raw:X8}\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(gp.Name.String))}\t{gn}");
                    gp.Name = gn;
                }
            }

            var usedParams = new HashSet<string>(StringComparer.Ordinal);
            foreach (var pd in m.ParamDefs)
            {
                if (pd.Sequence == 0) continue; // return param
                var pn = pd.Name?.String ?? string.Empty;
                if (!string.IsNullOrEmpty(pn) && (!IsLegalIdent(pn, false, false) || !usedParams.Add(pn)))
                {
                    var np = $"arg_{pd.Sequence}";
                    while (!usedParams.Add(np)) np += "_";
                    pd.Name = np;
                }
            }
        }

        // 确保所有属性 setter 的最后一个参数以及事件 add/remove 的参数名为标准 "value"（避免 ILSpy 生成 b/value2/text 等未声明标识符 CS0103）
        static void EnsureValueParam(MethodDef? accessor, int seq)
        {
            if (accessor == null || accessor.MethodSig == null || seq < 1 || seq > accessor.MethodSig.Params.Count) return;
            var pd = accessor.ParamDefs.FirstOrDefault(p => p.Sequence == seq);
            if (pd == null)
            {
                pd = new ParamDefUser("value", (ushort)seq, (dnlib.DotNet.ParamAttributes)0);
                accessor.ParamDefs.Add(pd);
            }
            else if (pd.Name.String != "value")
            {
                pd.Name = "value";
            }
        }
        foreach (var p in t.Properties)
        {
            if (p.SetMethod?.MethodSig != null)
                EnsureValueParam(p.SetMethod, p.SetMethod.MethodSig.Params.Count);
        }
        foreach (var e in t.Events)
        {
            EnsureValueParam(e.AddMethod, 1);
            EnsureValueParam(e.RemoveMethod, 1);
        }
    }

    // 3.4 精确同步同模块内全部 MemberRef（包括指令、MethodSpec、Overrides 与 MemberRefTable 中的泛型实例引用）
    // 严格按 (DeclaringType, 原名, 泛型实例化签名) 匹配，杜绝错配导致 MoveNext 被错改为 Current 等严重问题！
    int memberRefsUpdated = 0;
    int memberRefsUnmatched = 0;
    var fieldsByTypeOldName = new Dictionary<(TypeDef, string), List<FieldDef>>();
    foreach (var kv in origFieldNames)
    {
        var key = (kv.Key.DeclaringType, kv.Value);
        if (!fieldsByTypeOldName.TryGetValue(key, out var list)) fieldsByTypeOldName[key] = list = new List<FieldDef>();
        list.Add(kv.Key);
    }
    var methodsByTypeOldName = new Dictionary<(TypeDef, string), List<MethodDef>>();
    foreach (var kv in origMethodNames)
    {
        var key = (kv.Key.DeclaringType, kv.Value);
        if (!methodsByTypeOldName.TryGetValue(key, out var list)) methodsByTypeOldName[key] = list = new List<MethodDef>();
        list.Add(kv.Key);
    }

    static TypeSig? SubstituteTypeVars(TypeSig? sig, IList<TypeSig>? typeArgs)
    {
        if (sig == null || typeArgs == null) return sig;
        if (sig is GenericVar gv && gv.Number < typeArgs.Count) return typeArgs[(int)gv.Number];
        if (sig is SZArraySig sza) return new SZArraySig(SubstituteTypeVars(sza.Next, typeArgs));
        if (sig is ByRefSig br) return new ByRefSig(SubstituteTypeVars(br.Next, typeArgs));
        if (sig is PtrSig ptr) return new PtrSig(SubstituteTypeVars(ptr.Next, typeArgs));
        if (sig is GenericInstSig gis)
        {
            var newArgs = gis.GenericArguments.Select(a => SubstituteTypeVars(a, typeArgs)!).ToList();
            return new GenericInstSig(gis.GenericType, newArgs);
        }
        return sig;
    }

    TypeDef? ResolveLocalTypeDefDeep(ITypeDefOrRef? tdr)
    {
        if (tdr is TypeDef td) return td;
        if (tdr is TypeRef tr && (tr.ResolutionScope == mod || (tr.ResolutionScope is AssemblyRef ar && ar.Name == mod.Assembly?.Name)))
            return mod.Find(tr.FullName, false);
        if (tdr is TypeSpec ts)
        {
            var sig = ts.TypeSig;
            if (sig is GenericInstSig gis)
            {
                var gt = gis.GenericType?.TypeDefOrRef;
                if (gt is TypeDef gtd) return gtd;
                if (gt is TypeRef gtr && (gtr.ResolutionScope == mod || (gtr.ResolutionScope is AssemblyRef gar && gar.Name == mod.Assembly?.Name)))
                    return mod.Find(gtr.FullName, false);
            }
            return sig?.TryGetTypeDef();
        }
        return null;
    }

    // 从 MemberRefTable、所有方法指令、MethodSpec 与 Overrides 收集全部 MemberRef，避免 mod.GetMemberRefs() 遗漏！
    var allMemberRefs = new HashSet<MemberRef>();
    foreach (var mr in mod.GetMemberRefs()) allMemberRefs.Add(mr);
    uint mrRows = mod.TablesStream.MemberRefTable.Rows;
    for (uint rid = 1; rid <= mrRows; rid++)
    {
        var mr = mod.ResolveMemberRef(rid);
        if (mr != null) allMemberRefs.Add(mr);
    }
    foreach (var t in mod.GetTypes())
    {
        foreach (var m in t.Methods)
        {
            foreach (var ov in m.Overrides)
            {
                if (ov.MethodDeclaration is MemberRef omr) allMemberRefs.Add(omr);
                if (ov.MethodBody is MemberRef omb) allMemberRefs.Add(omb);
            }
            if (!m.HasBody) continue;
            foreach (var ins in m.Body.Instructions)
            {
                if (ins.Operand is MemberRef imr) allMemberRefs.Add(imr);
                else if (ins.Operand is MethodSpec ms && ms.Method is MemberRef msmr) allMemberRefs.Add(msmr);
            }
        }
    }

    var unmatchedSamples = new List<string>();
    foreach (var mr in allMemberRefs)
    {
        if (mr.DeclaringType == null) continue;
        var td = ResolveLocalTypeDefDeep(mr.DeclaringType);
        if (td == null) continue;
        var oldMrName = mr.Name.String;

        // 提取泛型类型实参用于实例化签名比对
        IList<TypeSig>? typeGenArgs = null;
        if (mr.DeclaringType is TypeSpec ts && ts.TypeSig is GenericInstSig gis)
            typeGenArgs = gis.GenericArguments;
        var sigCmp = new SigComparer(SigComparerOptions.IgnoreModifiers);

        if (mr.IsFieldRef)
        {
            if (fieldsByTypeOldName.TryGetValue((td, oldMrName), out var cands))
            {
                FieldDef? best = null;
                if (cands.Count == 1)
                {
                    best = cands[0];
                }
                else
                {
                    foreach (var f in cands)
                    {
                        var fType = SubstituteTypeVars(f.FieldSig?.Type, typeGenArgs);
                        if (sigCmp.Equals(fType, mr.FieldSig?.Type)) { best = f; break; }
                    }
                    best ??= cands.FirstOrDefault(f => sigCmp.Equals(f.FieldSig?.Type, mr.FieldSig?.Type));
                }
                if (best != null)
                {
                    if (mr.Name.String != best.Name.String)
                    {
                        mr.Name = best.Name;
                        memberRefsUpdated++;
                    }
                }
                else if (!IsLegalIdent(oldMrName, false, false))
                {
                    memberRefsUnmatched++;
                    if (unmatchedSamples.Count < 10) unmatchedSamples.Add($"FIELD {td.FullName}::{HexEncode(oldMrName)}");
                }
            }
            else if (!IsLegalIdent(oldMrName, false, false))
            {
                memberRefsUnmatched++;
                if (unmatchedSamples.Count < 10) unmatchedSamples.Add($"FIELD_NOKEY {td.FullName}::{HexEncode(oldMrName)}");
            }
        }
        else if (mr.IsMethodRef)
        {
            if (methodsByTypeOldName.TryGetValue((td, oldMrName), out var cands))
            {
                MethodDef? best = null;
                var mrSig = mr.MethodSig;
                var filtered = cands.Where(m =>
                    m.MethodSig != null && mrSig != null
                    && m.MethodSig.Params.Count == mrSig.Params.Count
                    && m.MethodSig.GenParamCount == mrSig.GenParamCount
                    && m.MethodSig.HasThis == mrSig.HasThis).ToList();

                if (filtered.Count == 1)
                {
                    best = filtered[0];
                }
                else
                {
                    foreach (var m in filtered)
                    {
                        var mRet = SubstituteTypeVars(m.MethodSig!.RetType, typeGenArgs);
                        if (!sigCmp.Equals(mRet, mrSig!.RetType)) continue;
                        bool allMatch = true;
                        for (int i = 0; i < mrSig.Params.Count; i++)
                        {
                            var mp = SubstituteTypeVars(m.MethodSig.Params[i], typeGenArgs);
                            if (!sigCmp.Equals(mp, mrSig.Params[i])) { allMatch = false; break; }
                        }
                        if (allMatch) { best = m; break; }
                    }
                    best ??= filtered.FirstOrDefault(m =>
                    {
                        if (!sigCmp.Equals(m.MethodSig!.RetType, mrSig!.RetType)) return false;
                        for (int i = 0; i < mrSig.Params.Count; i++)
                            if (!sigCmp.Equals(m.MethodSig.Params[i], mrSig.Params[i])) return false;
                        return true;
                    });
                }
                if (best != null)
                {
                    if (mr.Name.String != best.Name.String)
                    {
                        mr.Name = best.Name;
                        memberRefsUpdated++;
                    }
                }
                else if (!IsLegalIdent(oldMrName, false, false))
                {
                    memberRefsUnmatched++;
                    if (unmatchedSamples.Count < 10) unmatchedSamples.Add($"METHOD {td.FullName}::{HexEncode(oldMrName)} (cands={cands.Count}, filt={filtered.Count})");
                }
            }
            else if (!IsLegalIdent(oldMrName, false, false))
            {
                memberRefsUnmatched++;
                if (unmatchedSamples.Count < 10) unmatchedSamples.Add($"METHOD_NOKEY {td.FullName}::{HexEncode(oldMrName)}");
            }
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段3.4(全量精确MemberRef同步): 扫描={allMemberRefs.Count} (TableRows={mrRows}), 暴露闭包={exposedObfClosures}, 成功={memberRefsUpdated}, 未匹配={memberRefsUnmatched}");
    foreach (var s in unmatchedSamples) Console.WriteLine($"  [未匹配MemberRef] {s}");
    // 3.5 强制反序列化所有 CustomAttribute（如 AsyncStateMachineAttribute / IteratorStateMachineAttribute / JsonConverter）
    // 使 dnlib 在写出时用改名后的 TypeDef.FullName 重新编码 typeof(...) 参数，彻底消除 _000F / _0004_0002 等旧类型名残影
    // 注意：必须在修改 TypeDef 名称前就解析或按旧全名映射表替换！因为 TypeDef 已经改名，下面先将含控制字符的 TypeSig 字符串替换为新全名
    // 为保证 100% 精准，我们在上面 3.1 改名时同步记录 oldFullName -> TypeDef 映射，此处遍历所有 CustomAttribute 重绑定
    int caFixed = 0;
    void FixCustomAttrs(IHasCustomAttribute target)
    {
        if (!target.HasCustomAttributes) return;
        foreach (var ca in target.CustomAttributes)
        {
            if (ca.ConstructorArguments.Count == 0 && ca.NamedArguments.Count == 0) continue;
            for (int i = 0; i < ca.ConstructorArguments.Count; i++)
            {
                var arg = ca.ConstructorArguments[i];
                if (arg.Value is TypeSig ts)
                {
                    var tdr = ts.TryGetTypeDefOrRef();
                    if (tdr is TypeRef tr && (HasIllegalChars(tr.Name.String) || HasIllegalChars(tr.Namespace.String)))
                    {
                        var mappedNs = GetMappedNamespace(tr.Namespace.String);
                        // 尝试通过原始名表或 DeclaringType 定位改名后的 TypeDef
                        if (oldFullNameToType.TryGetValue(tr.FullName, out var resolvedTd))
                        {
                            ca.ConstructorArguments[i] = new CAArgument(arg.Type, resolvedTd.ToTypeSig());
                            caFixed++;
                        }
                        else if (HasIllegalChars(tr.Namespace.String))
                        {
                            tr.Namespace = mappedNs;
                            caFixed++;
                        }
                    }
                }
            }
        }
    }
    FixCustomAttrs(mod);
    if (mod.Assembly != null) FixCustomAttrs(mod.Assembly);
    foreach (var t in mod.GetTypes())
    {
        FixCustomAttrs(t);
        foreach (var f in t.Fields) FixCustomAttrs(f);
        foreach (var p in t.Properties) FixCustomAttrs(p);
        foreach (var e in t.Events) FixCustomAttrs(e);
        foreach (var m in t.Methods)
        {
            FixCustomAttrs(m);
            foreach (var pd in m.ParamDefs) FixCustomAttrs(pd);
        }
    }
    Console.WriteLine($"[IlPreprocessor] 阶段3(保映射规范化): 映射条目={mapEntries.Count}, 本地MemberRef同步={memberRefsUpdated}, CA typeof修复={caFixed}");

    // 注意：同步规范化含控制字符的嵌入资源及其 ResourceManager 加载字符串字面量，确保运行期可正常读取托盘图标
    foreach (var r in mod.Resources)
    {
        if (r is EmbeddedResource er && HasIllegalChars(er.Name.String))
        {
            var oldResName = er.Name.String;
            var oldBaseName = oldResName.EndsWith(".resources", StringComparison.OrdinalIgnoreCase)
                ? oldResName[..^".resources".Length]
                : oldResName;
            var safeBaseName = "VirtualDesktop.Streamer.ObfResources";
            var safeName = safeBaseName + ".resources";
            mapEntries.Add($"resource\t0x00000000\t{Convert.ToBase64String(Encoding.UTF8.GetBytes(oldResName))}\t{safeName}");
            er.Name = safeName;

            int ldstrUpdated = 0;
            foreach (var t in mod.GetTypes())
            {
                foreach (var m in t.Methods)
                {
                    if (!m.HasBody) continue;
                    foreach (var ins in m.Body.Instructions)
                    {
                        if (ins.OpCode == OpCodes.Ldstr && ins.Operand is string s && s == oldBaseName)
                        {
                            ins.Operand = safeBaseName;
                            ldstrUpdated++;
                        }
                    }
                }
            }
            Console.WriteLine($"[IlPreprocessor] 资源规范化: [hex:{HexEncode(oldResName)}] -> {safeName} (同步 ldstr={ldstrUpdated})");
        }
    }

    // 写出预处理程序集（先写临时文件再原子替换）
    Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
    Directory.CreateDirectory(Path.GetDirectoryName(mapPath)!);
    var tmpPath = outputPath + ".tmp";
    if (File.Exists(tmpPath)) File.Delete(tmpPath);

    var writerOpts = new ModuleWriterOptions(mod);
    writerOpts.MetadataOptions.Flags |= MetadataFlags.KeepOldMaxStack;
    writerOpts.Logger = DummyLogger.NoThrowInstance;
    mod.Write(tmpPath, writerOpts);
    File.Move(tmpPath, outputPath, overwrite: true);

    File.WriteAllLines(mapPath, mapEntries.Distinct(), new UTF8Encoding(false));

    // 回读校验
    var outBytes = File.ReadAllBytes(outputPath);
    var outSha = Convert.ToHexString(SHA256.HashData(outBytes)).ToLowerInvariant();
    using var verifyMod = ModuleDefMD.Load(outBytes);
    if (verifyMod.EntryPoint == null)
        throw new InvalidDataException("回读校验失败：缺少入口点");

    if (!string.IsNullOrEmpty(reportPath))
    {
        Directory.CreateDirectory(Path.GetDirectoryName(reportPath)!);
        var rep = new
        {
            generatedAtUtc = DateTime.UtcNow.ToString("O"),
            inputPath,
            inputSha256 = inputSha,
            outputPath,
            outputSha256 = outSha,
            outputSize = outBytes.Length,
            entryPoint = verifyMod.EntryPoint.FullName,
            strDecryptInitCalls,
            strDecryptCalls,
            proxyTypesFound = proxyTypes.Count,
            proxyFieldsResolved = proxyFieldMap.Count,
            proxyCallsInlined,
            proxyCallsSkipped,
            proxyRemainingFields = proxyRemainingFields.Count,
            removedProxyTypes,
            smartExceptionsMethodsCleaned = methodsCleaned,
            smartExceptionsHandlersStripped = handlersStripped,
            smartExceptionsHandlersSkipped = handlersSkipped,
            symbolMapCount = mapEntries.Count,
            memberRefsUpdated
        };
        File.WriteAllText(reportPath, JsonSerializer.Serialize(rep, new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));
    }

    Console.WriteLine($"[IlPreprocessor] 完成并回读通过! 输出={outputPath} (SHA256={outSha})");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[IlPreprocessor] 失败: " + ex);
    return 1;
}
