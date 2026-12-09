# Keep JavascriptInterface bridge methods
-keepclassmembers class com.aritsia.client.AritsiaNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
