package app.alwayson.coffeeverify;

import android.app.Instrumentation;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Isolated from the credential helper. No activity, shared cookies or account data. */
public final class Verify extends Instrumentation {
    private final CountDownLatch done = new CountDownLatch(1);
    private String url;
    private WebView page;
    private String result = "failed";

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        url = args.getString("url", "");
        start();
    }

    private static boolean trusted(Uri uri) {
        return "https".equals(uri.getScheme()) && uri.getUserInfo() == null && uri.getPort() == -1
            && ("www.coffeebeanrewards.com".equals(uri.getHost()) || "coffeebeanrewards.com".equals(uri.getHost()));
    }

    private void load() {
        page = new WebView(getTargetContext());
        page.getSettings().setAllowFileAccess(false);
        page.getSettings().setAllowContentAccess(false);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !trusted(request.getUrl());
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError error) {
                if (r.isForMainFrame()) done.countDown();
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse response) {
                if (r.isForMainFrame()) done.countDown();
            }
            @Override public void onPageFinished(WebView view, String location) {
                if (!trusted(Uri.parse(location))) return;
                // Let the verification page finish its asynchronous request.
                new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                    if (done.getCount() > 0 && location.equals(view.getUrl())) {
                        result = "loaded";
                        done.countDown();
                    }
                }, 2500);
            }
        });
        page.loadUrl(url);
    }

    @Override public void onStart() {
        Uri uri = Uri.parse(url);
        try {
            if (trusted(uri) && uri.getPath().startsWith("/verify/")) {
                runOnMainSync(this::load);
                done.await(11, TimeUnit.SECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            runOnMainSync(() -> { if (page != null) page.destroy(); });
        }
        Bundle out = new Bundle();
        out.putString("stream", "\nAO_RESULT " + result + "\n");
        finish(0, out);
    }
}
