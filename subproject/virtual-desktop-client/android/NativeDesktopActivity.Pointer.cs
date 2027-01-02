using Android.Views;
using VirtualDesktopClient.Native;
using View=Android.Views.View;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private bool pad,relative,tracking,dragging,multiple,moved,physical;
    private int x,y,buttons;
    private float previousX,previousY,originX,originY,scrollDistance;
    private long pressedAt,lastMove;
    private void ResetPointer()
    {
        x=remoteWidth/2;y=remoteHeight/2;
        buttons=0;tracking=dragging=multiple=moved=physical=pan=false;scrollDistance=0;
    }
    private void AttachPointer(View view,NativeSession item,bool systemMouse)
    {
        relative=pad=systemMouse;ResetPointer();
        bool Dispatch(MotionEvent? motion)
        {
            if(motion==null || item!=session || !item.Active || !item.Connected || remoteWidth<1 || remoteHeight<1)
                return false;
            if(item.Phone is {Enabled:false,Calibrating:false})return true;
            bool mouse=(motion.Source&InputSourceType.Mouse)==InputSourceType.Mouse;
            if(!mouse && oneToOne && PanImage(item,motion))return true;
            if(!mouse && pad)Touchpad(view,item,motion);
            else Absolute(view,item,motion,mouse);
            return true;
        }
        view.Touch+=(_,args)=>args.Handled=Dispatch(args.Event);
        view.GenericMotion+=(_,args)=>args.Handled=Dispatch(args.Event);
    }
    private void ClickPointer(NativeSession item,int mask)
    {
        if(buttons!=0 || !item.Active || !item.Connected)return;
        SendPointer(item,mask);
        SendPointer(item,0);
    }
    private void SendPointer(NativeSession item,int mask,int wheel=0,int dx=0,int dy=0)
    {
        if(relative){item.Relative(dx,dy,mask,wheel);buttons=mask;return;}
        if(item.Phone?.Mode=="sdk" && (mask&4)!=0 && (buttons&4)==0)PhoneKey(item,4);
        long now=Environment.TickCount64;
        // Samsung 辅助进程只支持定位与单击。限制悬停速率，点击始终包含当时的完整坐标。
        if(mask==buttons && wheel==0 && now-lastMove<(PhoneModes.Point(item.Phone?.Mode)?180:7))return;
        lastMove=now;buttons=mask;
        item.Pointer(x,y,mask,wheel);
    }
    private void Absolute(View view,NativeSession item,MotionEvent e,bool mouse)
    {
        var action=e.ActionMasked;
        if(action==MotionEventActions.Cancel || action==MotionEventActions.HoverExit)
        {
            if(buttons!=0)SendPointer(item,0);
            tracking=physical=false;return;
        }
        if(action is MotionEventActions.PointerDown or MotionEventActions.PointerUp)
        {
            if(buttons!=0)SendPointer(item,0);
            tracking=false;return;
        }
        if(!mouse && action!=MotionEventActions.Down && !tracking)return;
        if(!MapView(view,e.GetX(),e.GetY(),buttons!=0,out int u,out int v))
            return;
        int dx=physical?u-x:0,dy=physical?v-y:0;
        x=u;y=v;physical=mouse;
        int flags=(int)e.ButtonState;
        int mask=action==MotionEventActions.Up?0:mouse?(flags&1)|((flags&2)<<1)|((flags&4)>>1):1;
        int wheel=action==MotionEventActions.Scroll?Math.Sign(e.GetAxisValue(Axis.Vscroll)):0;
        tracking=mask!=0;
        SendPointer(item,mask,wheel,dx,dy);
    }
    private void Touchpad(View view,NativeSession item,MotionEvent e)
    {
        float u=e.GetX(),v=e.GetY();
        switch(e.ActionMasked)
        {
            case MotionEventActions.Down:
                previousX=originX=u;previousY=originY=v;pressedAt=e.EventTime;
                tracking=true;moved=dragging=multiple=false;scrollDistance=0;break;
            case MotionEventActions.PointerDown:
                if(buttons!=0)SendPointer(item,0);
                multiple=true;previousY=v;break;
            case MotionEventActions.Move when tracking:
                if(multiple)
                {
                    if(e.PointerCount!=2)return;
                    scrollDistance+=v-previousY;previousY=v;
                    if(Math.Abs(scrollDistance)>=ui.Dp(14))
                    {
                        SendPointer(item,0,Math.Sign(-scrollDistance));
                        scrollDistance=0;
                    }
                    return;
                }
                if(!moved && Math.Abs(u-originX)+Math.Abs(v-originY)<ui.Dp(5))return;
                if(!moved && e.EventTime-pressedAt>=450){dragging=true;SendPointer(item,1);}
                moved=true;
                double scale=relative || oneToOne?1:Math.Max(1,Math.Max((double)remoteWidth/view.Width,(double)remoteHeight/view.Height));
                int dx=(int)Math.Round((u-previousX)*scale),dy=(int)Math.Round((v-previousY)*scale);
                previousX=u;previousY=v;
                x=Math.Clamp(x+dx,0,remoteWidth-1);y=Math.Clamp(y+dy,0,remoteHeight-1);
                SendPointer(item,dragging?1:0,0,dx,dy);break;
            case MotionEventActions.Up when tracking:
                if(!moved && !multiple)ClickPointer(item,e.EventTime-pressedAt>=450?4:1);
                if(buttons!=0)SendPointer(item,0);
                tracking=false;break;
            case MotionEventActions.Cancel:
                if(buttons!=0)SendPointer(item,0);
                tracking=false;break;
        }
    }
}
