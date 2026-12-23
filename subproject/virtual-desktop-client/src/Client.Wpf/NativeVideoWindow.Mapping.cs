using System.Windows;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private MappingPanel? mappingPanel;
    private KeyInputArbiter? keyboardSources,mouseSources;
    private bool overrideLeft;

    private void InitializeMappingPanel()
    {
        keyboardSources=new KeyInputArbiter((code,down)=>Send(new {type="input.send",kind=down?"KeyDown":"KeyUp",code}),virtualKeys:true);
        mouseSources=new KeyInputArbiter((code,down)=>Send(new {type="input.send",kind=down?"MouseDown":"MouseUp",code}));
        void Emit(MappingKey key,bool down)
        {
            if(key.MouseButton!=0){mouseSources.Set("mapping",key.MouseButton,down);return;}
            if(key.Wheel!=0){if(down)Send(new {type="input.send",kind="Scroll",x=0,y=15*key.Wheel});return;}
            keyboardSources.Set("mapping",key.VirtualKey,down);
        }
        void Local(string name,bool down)
        {
            if(name=="zoom"&&playback!=null)playback.TemporaryZoom=down;
            if(name=="keyboard"&&down){SetDrawer(true);InputTools.Visibility=Visibility.Visible;TextInputBox.Focus();}
        }
        mappingPanel=new MappingPanel(this,VideoContainer,InputTools,
            Path.Combine(Path.GetDirectoryName(preferences)!,"mapping-library.json"),Emit,
            (x,y)=>Send(new {type="input.send",kind="MouseRelative",x,y}),Local,
            ()=>AllowInput&&IsActive,
            ReleaseInput,message=>SetStatus(message));
        mappingPanel.TouchFeedback=()=>{
            if(!AllowInput||!padConnected||!enableRumble||rumbleUntil>Environment.TickCount64)return;
            GamepadInput.Vibrate(.25f,.25f);rumbleUntil=Environment.TickCount64+35;
        };
    }
}
