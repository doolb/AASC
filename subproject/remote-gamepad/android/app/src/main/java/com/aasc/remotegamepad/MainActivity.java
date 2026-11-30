package com.aasc.remotegamepad;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.MotionEvent;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private Session session;
    private TextView status;
    private EditText host, port, typing;
    private PadView pad;
    private final Map<String,String> states=new HashMap<>();
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root=new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(Color.rgb(21,25,32));
        LinearLayout bar=new LinearLayout(this);
        host=new EditText(this); host.setSingleLine(); host.setTextColor(Color.WHITE); host.setHintTextColor(Color.LTGRAY); host.setHint("电脑 IP");
        host.setText(getPreferences(0).getString("host", "")); bar.addView(host,new LinearLayout.LayoutParams(0,48,2));
        port=new EditText(this); port.setSingleLine(); port.setTextColor(Color.WHITE); port.setInputType(2); port.setText(getPreferences(0).getString("port","26760")); bar.addView(port,new LinearLayout.LayoutParams(100,48));
        Button connect=new Button(this); connect.setText("连接"); bar.addView(connect); connect.setOnClickListener(v -> connect());
        Button disconnect=new Button(this); disconnect.setText("断开"); bar.addView(disconnect); disconnect.setOnClickListener(v -> stopSession());
        Button keyboard=new Button(this); keyboard.setText("键盘"); bar.addView(keyboard); keyboard.setOnClickListener(v -> { typing.requestFocus(); ((InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).showSoftInput(typing,InputMethodManager.SHOW_IMPLICIT); });
        Button linux=new Button(this); linux.setText("Linux 桌面"); bar.addView(linux); linux.setOnClickListener(v -> { stopSession(); startActivity(new Intent(this, LinuxDesktopActivity.class)); });
        root.addView(bar);
        status=new TextView(this); status.setTextColor(Color.LTGRAY); status.setText("填写地址后连接；仅用于可信网络"); root.addView(status);
        typing=new EditText(this); typing.setSingleLine(); typing.setTextColor(Color.WHITE); typing.setHint("输入英文、数字及空格；服务端键盘布局生效");
        typing.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) {
                if (session==null) return;
                for (int i=0;i<before;i++) tapKey(8,false);
                for (int i=start;i<start+count;i++) { char c=s.charAt(i); if (c>='a'&&c<='z') tapKey(c-32,false); else if (c>='A'&&c<='Z') tapKey(c,true); else if ((c>='0'&&c<='9')||c==' ') tapKey(c,false); }
            }
            public void afterTextChanged(Editable e) {}
        });
        root.addView(typing,new LinearLayout.LayoutParams(-1,42));
        pad=new PadView(this); root.addView(pad,new LinearLayout.LayoutParams(-1,0,1)); setContentView(root);
    }
    private void tapKey(int vk, boolean shift) {
        Session s=session; if (s==null) return;
        if (shift) s.key(Protocol.key(1,16,0,0));
        s.key(Protocol.key(1,vk,0,0)); s.key(Protocol.key(2,vk,0,0));
        if (shift) s.key(Protocol.key(2,16,0,0));
    }
    private void connect() {
        String address=host.getText().toString().trim(); int number;
        try { number=Integer.parseInt(port.getText().toString().trim()); if (address.isEmpty()||number<1||number>65534) throw new IllegalArgumentException(); }
        catch (Exception ex) { status.setText("请输入主机地址及 1–65534 的控制端口"); return; }
        stopSession(); getPreferences(0).edit().putString("host",address).putString("port",Integer.toString(number)).apply();
        states.clear(); final Session[] own=new Session[1];
        own[0]=new Session(address,number,(channel,value)->runOnUiThread(()-> { if (session!=own[0]) return; states.put(channel,value); status.setText("手柄："+state("手柄")+"  键鼠："+state("键鼠")+"  音频："+state("音频")); }));
        session=own[0]; session.start();
    }
    private String state(String channel) { String value=states.get(channel); return value==null ? "连接中" : value; }
    private void stopSession() { if (pad!=null) pad.clear(); Session s=session; session=null; if (s!=null) s.stop(); if (status!=null) status.setText("已断开"); }
    @Override protected void onStop() { stopSession(); super.onStop(); }

    final class PadView extends View {
        private final Paint paint=new Paint(3);
        private final Map<Integer,Point> fingers=new HashMap<>();
        private float lastX,lastY; private int mouseId=-1;
        private final class Point { float x,y; Point(float x,float y) { this.x=x;this.y=y; } }
        PadView(Context c) { super(c); setBackgroundColor(Color.rgb(30,37,48)); }
        void clear() { fingers.clear(); mouseId=-1; update(); invalidate(); }
        private void circle(Canvas c,float x,float y,float r,String text) { paint.setColor(Color.rgb(60,75,94)); c.drawCircle(x,y,r,paint); paint.setColor(Color.WHITE); paint.setTextSize(r*.75f); paint.setTextAlign(Paint.Align.CENTER); c.drawText(text,x,y+r*.25f,paint); }
        @Override protected void onDraw(Canvas c) {
            float w=getWidth(),h=getHeight(),r=Math.min(w/18,h/8);
            circle(c,w*.16f,h*.54f,r*2,"左摇杆"); circle(c,w*.56f,h*.62f,r*2,"右摇杆");
            circle(c,w*.34f,h*.30f,r,"↑"); circle(c,w*.34f,h*.70f,r,"↓"); circle(c,w*.28f,h*.50f,r,"←"); circle(c,w*.40f,h*.50f,r,"→");
            circle(c,w*.84f,h*.30f,r,"Y"); circle(c,w*.84f,h*.70f,r,"A"); circle(c,w*.78f,h*.50f,r,"X"); circle(c,w*.90f,h*.50f,r,"B");
            circle(c,w*.08f,h*.12f,r,"LB"); circle(c,w*.22f,h*.12f,r,"LT"); circle(c,w*.78f,h*.12f,r,"RT"); circle(c,w*.92f,h*.12f,r,"RB");
            circle(c,w*.46f,h*.14f,r,"返回"); circle(c,w*.57f,h*.14f,r,"开始");
            paint.setColor(Color.LTGRAY); paint.setTextSize(r*.5f); paint.setTextAlign(Paint.Align.CENTER); c.drawText("中间空白区滑动鼠标，轻点左键",w*.50f,h*.96f,paint);
        }
        private boolean hit(float x,float y,float cx,float cy,float r) { return Math.hypot(x-cx,y-cy)<r; }
        @Override public boolean onTouchEvent(MotionEvent e) {
            int action=e.getActionMasked(), index=e.getActionIndex(), id=e.getPointerId(index);
            float w=getWidth(), h=getHeight(), r=Math.min(w/18,h/8);
            if (action==MotionEvent.ACTION_CANCEL) { clear(); return true; }
            if (action==MotionEvent.ACTION_DOWN||action==MotionEvent.ACTION_POINTER_DOWN) {
                float x=e.getX(index),y=e.getY(index); fingers.put(id,new Point(x,y));
                if (x>w*.44f&&x<w*.68f&&y>h*.28f&&!hit(x,y,w*.56f,h*.62f,r*2)) { mouseId=id; lastX=x; lastY=y; }
            }
            if (action==MotionEvent.ACTION_MOVE) for (int i=0;i<e.getPointerCount();i++) {
                int pid=e.getPointerId(i); Point p=fingers.get(pid); if (p==null) continue;
                float x=e.getX(i),y=e.getY(i);
                if (pid==mouseId && session!=null) { int dx=Math.round(x-lastX),dy=Math.round(y-lastY); if (dx!=0||dy!=0) session.key(Protocol.key(9,0,dx,dy)); lastX=x;lastY=y; }
                else { p.x=x;p.y=y; }
            }
            if (action==MotionEvent.ACTION_UP||action==MotionEvent.ACTION_POINTER_UP) {
                Point p=fingers.remove(id);
                if (id==mouseId) { if (p!=null && Math.hypot(e.getX(index)-p.x,e.getY(index)-p.y)<r*.3 && session!=null) { session.key(Protocol.key(5,1,0,0));session.key(Protocol.key(6,1,0,0)); } mouseId=-1; }
            }
            update(); invalidate(); return true;
        }
        private void update() {
            if (session==null) return;
            float w=getWidth(),h=getHeight(),r=Math.min(w/18,h/8); int bits=0,lt=0,rt=0,lx=0,ly=0,rx=0,ry=0;
            for (Map.Entry<Integer,Point> entry:fingers.entrySet()) {
                if (entry.getKey()==mouseId) continue; Point p=entry.getValue(); float x=p.x,y=p.y;
                if (hit(x,y,w*.16f,h*.54f,r*2.5f)) { lx=axis((x-w*.16f)/(r*2)); ly=-axis((y-h*.54f)/(r*2)); }
                if (hit(x,y,w*.56f,h*.62f,r*2.5f)) { rx=axis((x-w*.56f)/(r*2)); ry=-axis((y-h*.62f)/(r*2)); }
                if (hit(x,y,w*.34f,h*.30f,r)) bits|=1; if (hit(x,y,w*.34f,h*.70f,r)) bits|=2;
                if (hit(x,y,w*.28f,h*.50f,r)) bits|=4; if (hit(x,y,w*.40f,h*.50f,r)) bits|=8;
                if (hit(x,y,w*.84f,h*.70f,r)) bits|=0x1000; if (hit(x,y,w*.90f,h*.50f,r)) bits|=0x2000;
                if (hit(x,y,w*.78f,h*.50f,r)) bits|=0x4000; if (hit(x,y,w*.84f,h*.30f,r)) bits|=0x8000;
                if (hit(x,y,w*.08f,h*.12f,r)) bits|=0x100; if (hit(x,y,w*.92f,h*.12f,r)) bits|=0x200;
                if (hit(x,y,w*.22f,h*.12f,r)) lt=255; if (hit(x,y,w*.78f,h*.12f,r)) rt=255;
                if (hit(x,y,w*.46f,h*.14f,r)) bits|=0x20; if (hit(x,y,w*.57f,h*.14f,r)) bits|=0x10;
            }
            session.setPad(bits,lt,rt,lx,ly,rx,ry);
        }
        private int axis(float value) { return Math.round(Math.max(-1,Math.min(1,value))*32767); }
    }
}
