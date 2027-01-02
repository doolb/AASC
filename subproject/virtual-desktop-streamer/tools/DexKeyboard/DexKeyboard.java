package com.aasc.vd.dex;

import android.os.Build;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.lang.reflect.Method;
import java.util.LinkedHashMap;

/**
 * 仅供已获机主授权的网关在三星 Android 9 DeX 上使用。没有网络入口。
 * 显示编号在进程启动时固定。控制端不能修改编号、指定任意键或输入文本。
 */
public final class DexKeyboard {
    private final int display;
    private final Object manager;
    private final Method setDisplay, getDisplay, inject;
    private final LinkedHashMap<Integer,Long> held=new LinkedHashMap<>();

    private DexKeyboard(int display) throws Exception {
        if(display<=0 || Build.VERSION.SDK_INT!=28 || !"samsung".equalsIgnoreCase(Build.MANUFACTURER))
            throw new UnsupportedOperationException();
        this.display=display;
        Class<?> input=Class.forName("android.hardware.input.InputManager");
        manager=input.getMethod("getInstance").invoke(null);
        inject=input.getMethod("injectInputEvent",InputEvent.class,int.class);
        setDisplay=KeyEvent.class.getMethod("semSetDisplayId",int.class);
        getDisplay=KeyEvent.class.getMethod("semGetDisplayId");
        // 启动检查只构造内存对象，绝不向系统发送测试键。
        make(KeyEvent.KEYCODE_A,true,SystemClock.uptimeMillis());
    }
    private static boolean allowed(int key) {
        return key>=7 && key<=16 || key>=19 && key<=23 || key>=29 && key<=62 ||
            key>=66 && key<=76 || key==92 || key==93 || key>=111 && key<=114 || key==122 || key==123;
    }
    private int meta(){
        int state=0;
        if(held.containsKey(59))state|=KeyEvent.META_SHIFT_LEFT_ON;
        if(held.containsKey(60))state|=KeyEvent.META_SHIFT_RIGHT_ON;
        if(held.containsKey(57))state|=KeyEvent.META_ALT_LEFT_ON;
        if(held.containsKey(58))state|=KeyEvent.META_ALT_RIGHT_ON;
        if(held.containsKey(113))state|=KeyEvent.META_CTRL_LEFT_ON;
        if(held.containsKey(114))state|=KeyEvent.META_CTRL_RIGHT_ON;
        return KeyEvent.normalizeMetaState(state);
    }
    private KeyEvent make(int code,boolean down,long start) throws Exception {
        KeyEvent key=new KeyEvent(start,SystemClock.uptimeMillis(),down?KeyEvent.ACTION_DOWN:KeyEvent.ACTION_UP,
            code,0,meta(),KeyCharacterMap.VIRTUAL_KEYBOARD,0,0,InputDevice.SOURCE_KEYBOARD);
        setDisplay.invoke(key,display);
        if(((Integer)getDisplay.invoke(key)).intValue()!=display)throw new IllegalStateException();
        return key;
    }
    private void key(int code,boolean down) throws Exception {
        if(!allowed(code))throw new IllegalArgumentException();
        if(down==held.containsKey(code))return;
        if(down && held.size()>=10)throw new IllegalStateException();
        long start=down?SystemClock.uptimeMillis():held.get(code);
        if(down)held.put(code,start);else held.remove(code);
        KeyEvent event=make(code,down,start);
        // 只向固定显示请求一次。拒绝时不能换成全局按键或注入到内屏。
        if(!Boolean.TRUE.equals(inject.invoke(manager,event,2)))throw new IllegalStateException();
    }
    private void loop() throws Exception {
        DataInputStream in=new DataInputStream(System.in);
        DataOutputStream out=new DataOutputStream(System.out);
        try {
            out.writeByte(1);out.flush();
            while(true){
                int action=in.read();
                if(action<0 || action==2)break;
                if(action>1)throw new IllegalArgumentException();
                key(in.readUnsignedByte(),action==0);
                out.writeByte(1);out.flush();
            }
        } finally {
            for(Integer code:held.keySet().toArray(new Integer[0])){
                try{key(code,false);}catch(Exception ignored){}
            }
        }
    }
    public static void main(String[] args) {
        try {
            if(args.length!=1)throw new IllegalArgumentException();
            new DexKeyboard(Integer.parseInt(args[0])).loop();
        } catch(Exception ignored){
            System.out.write(0);System.out.flush();
            System.exit(2);
        }
    }
}
