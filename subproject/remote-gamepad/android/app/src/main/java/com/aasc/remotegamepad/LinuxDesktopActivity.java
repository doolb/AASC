package com.aasc.remotegamepad;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class LinuxDesktopActivity extends Activity {
    private WebView web;
    private EditText address;
    private TextView status;
    private Uri origin;
    private boolean pageFailed;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root=new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(Color.rgb(21,25,32));
        LinearLayout bar=new LinearLayout(this);
        Button back=new Button(this); back.setText("返回"); back.setOnClickListener(v -> finish()); bar.addView(back);
        address=new EditText(this); address.setSingleLine(); address.setTextColor(Color.WHITE); address.setHintTextColor(Color.LTGRAY); address.setHint("Linux 地址，如 192.168.1.10:26800");
        address.setText(getPreferences(0).getString("linux_address", "")); bar.addView(address,new LinearLayout.LayoutParams(0,48,1));
        Button open=new Button(this); open.setText("打开"); open.setOnClickListener(v -> open()); bar.addView(open);
        root.addView(bar);
        status=new TextView(this); status.setTextColor(Color.LTGRAY); status.setText("输入 Linux 服务地址，打开后在页面输入访问令牌。"); root.addView(status);
        web=new WebView(this); WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(true); settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @SuppressWarnings("deprecation")
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return !sameOrigin(Uri.parse(url)); }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target=request.getUrl(); return !sameOrigin(target);
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) { pageFailed=false; }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) { pageFailed=true; status.setText("页面加载失败，请检查地址和网络。 "+error.getDescription()); }
            }
            @Override public void onPageFinished(WebView view, String url) { if (!pageFailed && !"about:blank".equals(url)) status.setText("已打开 Linux 桌面页面"); }
        });
        root.addView(web,new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1)); setContentView(root);
    }
    private void open() {
        String value=address.getText().toString().trim();
        if (value.isEmpty()) { status.setText("请输入 Linux 服务地址"); return; }
        if (!value.contains("://")) value="http://"+value;
        Uri uri=Uri.parse(value);
        if ((!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))) || uri.getHost()==null || uri.getUserInfo()!=null || uri.getPort()==0 || uri.getPort()>65535) {
            status.setText("地址必须是有效的 HTTP 或 HTTPS 地址"); return;
        }
        if (uri.getPort()==-1) {
            String host=uri.getHost(); if (host.contains(":") && !host.startsWith("[")) host="["+host+"]";
            uri=uri.buildUpon().encodedAuthority(host+":26800").build();
        }
        origin=uri; getPreferences(0).edit().putString("linux_address",uri.toString()).apply();
        status.setText("正在连接…"); web.loadUrl(uri.toString());
    }
    private boolean sameOrigin(Uri uri) {
        return origin!=null && origin.getScheme().equalsIgnoreCase(uri.getScheme()) && origin.getHost().equalsIgnoreCase(uri.getHost()) && port(origin)==port(uri);
    }
    private static int port(Uri uri) { return uri.getPort()!=-1 ? uri.getPort() : "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80; }
    @Override protected void onStop() { if (web!=null) { web.loadUrl("about:blank"); status.setText("已断开，返回后请重新打开。"); } super.onStop(); }
    @Override protected void onDestroy() { if (web!=null) { web.stopLoading(); web.destroy(); web=null; } super.onDestroy(); }
}
