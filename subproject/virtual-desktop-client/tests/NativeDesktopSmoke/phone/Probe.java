package com.aasc.vd.inputcheck;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.KeyEvent;
import android.view.KeyCharacterMap;
import android.view.MotionEvent;
import android.view.View;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/** 只读写本测试页自己的焦点及合成事件计数，无网络权限，无文字输入框。 */
public final class Probe extends Activity {
    private int id, tap, key, hover;
    private boolean active,capture,samsung,gateway;
    private View page;
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);

    @Override public void onCreate(Bundle bundle){
        super.onCreate(bundle);
        // 仅前台测试页请求点亮，离开即交回系统，不改动锁屏、安全策略或全局休眠时长。
        samsung=getIntent().getBooleanExtra("samsung",false);
        capture=getIntent().getBooleanExtra("capture",false);
        gateway=getIntent().getBooleanExtra("gateway",false);
        if(!gateway)setTurnScreenOn(true);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        id=getWindowManager().getDefaultDisplay().getDisplayId();
        page=new View(this){
            @Override public void onDraw(Canvas c){
                int w=getWidth(),h=getHeight();
                if(gateway){
                    c.drawColor(0xff26d59c);
                    paint.setColor(0xff0c3229);
                    paint.setTextSize(Math.max(20,Math.min(w,h)/26));
                    paint.setTextAlign(Paint.Align.CENTER);
                    c.drawText("VD · DeX 专用测试页",w/2f,h*.22f,paint);
                    c.drawText("点击 "+tap+"   键盘 "+key,w/2f,h*.8f,paint);
                    return;
                }
                c.drawColor(0xff101e39);
                paint.setColor(0xff2e75f3);
                c.drawCircle(w/2f,h/2f,Math.min(w,h)*0.24f,paint);
                paint.setColor(0xffffffff);
                paint.setTextSize(Math.max(20,Math.min(w,h)/26));
                paint.setTextAlign(Paint.Align.CENTER);
                c.drawText("VD · 输入验收",w/2f,h*.18f,paint);
                c.drawText("屏幕 "+id,w/2f,h*.51f,paint);
                c.drawText("点按 "+tap+"   ·   键盘 "+key+"   ·   移动 "+hover,w/2f,h*.86f,paint);
            }
            // 在输入法消费英文键之前确认这次合成的 A 键确实抵达本窗口，不接受别的键盘替代。
            @Override public boolean onKeyPreIme(int code,KeyEvent e){
                if(code==KeyEvent.KEYCODE_A && expected(e)){
                    if(active && (!capture || hasPointerCapture()) && e.getAction()==KeyEvent.ACTION_UP){key++;save();}
                    return true;
                }
                return super.onKeyPreIme(code,e);
            }
            @Override public boolean onTouchEvent(MotionEvent e){
                if(active && e.getActionMasked()==MotionEvent.ACTION_UP){tap++;save();}
                return true;
            }
            // 验证 UHID 只在本页独占相对鼠标的窗口内进行，不将鼠标投到系统桌面。
            @Override public void onPointerCaptureChange(boolean value){
                super.onPointerCaptureChange(value);
                save();
            }
            @Override public boolean onCapturedPointerEvent(MotionEvent e){
                if(active && hasPointerCapture() && e.getActionMasked()==MotionEvent.ACTION_MOVE &&
                   (e.getX()!=0 || e.getY()!=0)){hover++;save();}
                return true;
            }
            @Override public boolean onHoverEvent(MotionEvent e){
                if(active && e.getActionMasked()==MotionEvent.ACTION_HOVER_MOVE){hover++;save();}
                return true;
            }
        };
        page.setFocusableInTouchMode(true);
        setContentView(page);page.requestFocus();save();
        if(gateway)page.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->save());
        if(capture)page.postDelayed(new Runnable(){
            @Override public void run(){
                if(isFinishing() || isDestroyed())return;
                if(active)save();
                page.postDelayed(this,400);
            }
        },400);
    }
    private boolean expected(KeyEvent e){
        if(!active || !page.hasWindowFocus() || id!=getWindowManager().getDefaultDisplay().getDisplayId())return false;
        if(samsung)return id>0 && e.getDeviceId()==KeyCharacterMap.VIRTUAL_KEYBOARD;
        return !capture || e.getDevice()!=null && "VD Keyboard".equals(e.getDevice().getName());
    }
    @Override public boolean dispatchKeyEvent(KeyEvent e){
        if(e.getKeyCode()==KeyEvent.KEYCODE_A && expected(e)){
            if(active && e.getAction()==KeyEvent.ACTION_UP){key++;save();}
            return true;
        }
        return super.dispatchKeyEvent(e);
    }
    @Override public void onWindowFocusChanged(boolean value){
        super.onWindowFocusChanged(value);active=value;
        if(value && capture)page.post(()->{if(active && page.hasWindowFocus())page.requestPointerCapture();});
        save();
    }
    @Override public void onPause(){
        active=false;if(page.hasPointerCapture())page.releasePointerCapture();
        save();super.onPause();
    }
    private int keyboardStatus(){
        if(!capture)return 0;
        for(int devId:android.view.InputDevice.getDeviceIds()){
            android.view.InputDevice dev=android.view.InputDevice.getDevice(devId);
            if(dev!=null && "VD Keyboard".equals(dev.getName()))
                return dev.hasKeys(KeyEvent.KEYCODE_A)[0]?2:1;
        }
        return 0;
    }
    private void save(){
        if(page==null)return;
        page.invalidate();
        int[] pos=new int[2];page.getLocationOnScreen(pos);
        android.graphics.Point size=new android.graphics.Point();
        getWindowManager().getDefaultDisplay().getRealSize(size);
        String area=" "+(pos[0]+page.getWidth()/2)+" "+(pos[1]+page.getHeight()/2)+" "+size.x+" "+size.y;
        java.io.File target=new java.io.File(getFilesDir(),"state-"+id);
        java.io.File pending=new java.io.File(getFilesDir(),"state-"+id+".new");
        try(FileOutputStream out=new FileOutputStream(pending)){
            out.write((id+" "+(active && (!capture || page.hasPointerCapture())?1:0)+" "+tap+" "+key+" "+hover+area+" "+keyboardStatus()+"\n").getBytes(StandardCharsets.US_ASCII));
        } catch(Exception ignored){return;}
        pending.renameTo(target);
    }
}
