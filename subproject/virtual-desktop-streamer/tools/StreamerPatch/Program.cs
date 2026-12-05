using StreamerPatch;

try
{
    if(args.Length==4 && args[0]=="patch-capture")
    {
        CaptureHooks.Patch(args[1],args[2],args[3]);return 0;
    }
    if (args.Length == 2 && args[0] == "encoder")
    {
        EncoderReport.Write(args[1]);
        return 0;
    }
    if (args.Length == 2 && args[0] == "inspect")
    {
        PatchEngine.Inspect(args[1]);
        return 0;
    }
    if (args.Length == 2 && args[0] == "protocol")
    {
        ProtocolReport.Write(args[1]);
        return 0;
    }
    if (args.Length == 2 && args[0] == "media")
    {
        MediaReport.Write(args[1]);
        return 0;
    }
    if (args.Length == 2 && args[0] == "desktop")
    {
        DesktopReport.Write(args[1]);
        return 0;
    }
    if (args.Length == 2 && args[0] == "input-service")
    {
        MediaReport.WriteService(args[1]);
        return 0;
    }
    if (args.Length != 4 || (args[0] != "patch" && args[0] != "patch-media"))
        throw new ArgumentException("用法：StreamerPatch inspect <EXE> 或 patch <原始 EXE> <net471 宿主输出目录> <全新输出目录>");
    PatchEngine.Patch(args[1], args[2], args[3], args[0] == "patch-media");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("补丁工具失败：" + ex.Message);
    return 1;
}
