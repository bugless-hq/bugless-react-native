package app.bugless.reactnative;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.SystemClock;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.UiThreadUtil;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.common.LifecycleState;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

public final class BuglessTriggerModule extends ReactContextBaseJavaModule
    implements LifecycleEventListener, SensorEventListener {
    private static final String SHAKE = "shake";
    private static final String SCREENSHOT = "screenshot";

    private final ReactApplicationContext context;
    private final SharedPreferences preferences;
    private final SensorManager sensors;
    private final Sensor accelerometer;
    private final Map<String, String> subscriptions = new LinkedHashMap<>();
    private boolean disposed;
    private boolean listeningMotion;
    private boolean aboveThreshold;
    private long lastPeak;
    private long motionStart;
    private long screenshotGeneration;
    private Activity screenshotActivity;
    private Runnable unregisterScreenshot;

    BuglessTriggerModule(ReactApplicationContext context) {
        super(context);
        this.context = context;
        // Keep the v0.1.0 store so upgrades retain each mode’s preference.
        preferences = context.getSharedPreferences("ZeroBugs.reportTriggers", Context.MODE_PRIVATE);
        sensors = (SensorManager) context.getSystemService(Context.SENSOR_SERVICE);
        accelerometer = sensors == null ? null : sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        context.addLifecycleEventListener(this);
    }

    @Override
    public String getName() {
        return "BuglessTriggers";
    }

    private boolean supportsMode(String mode) {
        return (SHAKE.equals(mode) && accelerometer != null) ||
            (SCREENSHOT.equals(mode) && Build.VERSION.SDK_INT >= 34 &&
                context.checkSelfPermission("android.permission.DETECT_SCREEN_CAPTURE") ==
                    PackageManager.PERMISSION_GRANTED);
    }

    /** Supplies a per-upload UUID when the JavaScript host lacks Web Crypto. */
    @ReactMethod
    public void newSubmissionKey(Promise promise) {
        promise.resolve(UUID.randomUUID().toString());
    }

    @ReactMethod
    public void getPreference(String mode, Promise promise) {
        WritableMap result = Arguments.createMap();
        result.putBoolean("supported", supportsMode(mode));
        result.putBoolean("enabled", preferences.getBoolean(mode, true));
        promise.resolve(result);
    }

    @ReactMethod
    public void setEnabled(String mode, boolean enabled, Promise promise) {
        if (!supportsMode(mode)) {
            promise.reject("unsupported_trigger", "Report trigger is unavailable.");
            return;
        }
        preferences.edit().putBoolean(mode, enabled).apply();
        UiThreadUtil.runOnUiThread(this::updateListeners);
        promise.resolve(null);
    }

    @ReactMethod
    public void start(String mode, String subscription) {
        if (!supportsMode(mode)) return;
        UiThreadUtil.runOnUiThread(() -> {
            if (disposed) return;
            subscriptions.put(subscription, mode);
            updateListeners();
        });
    }

    @ReactMethod
    public void stop(String subscription) {
        UiThreadUtil.runOnUiThread(() -> {
            subscriptions.remove(subscription);
            updateListeners();
        });
    }

    @ReactMethod
    public void addListener(String eventName) {}

    @ReactMethod
    public void removeListeners(double count) {}

    @Override
    public void onHostResume() {
        updateListeners();
    }

    @Override
    public void onHostPause() {
        stopListeners();
    }

    @Override
    public void onHostDestroy() {
        stopListeners();
    }

    @Override
    public void invalidate() {
        context.removeLifecycleEventListener(this);
        UiThreadUtil.runOnUiThread(() -> {
            disposed = true;
            subscriptions.clear();
            stopListeners();
        });
        super.invalidate();
    }

    private boolean isForeground() {
        return !disposed && context.getLifecycleState() == LifecycleState.RESUMED &&
            context.getCurrentActivity() != null;
    }

    private void updateListeners() {
        if (!isForeground()) {
            stopListeners();
            return;
        }

        boolean wantsMotion = subscriptions.containsValue(SHAKE) && preferences.getBoolean(SHAKE, true);
        if (wantsMotion && !listeningMotion && accelerometer != null) {
            motionStart = SystemClock.elapsedRealtimeNanos();
            listeningMotion = sensors.registerListener(this, accelerometer, 40_000);
        } else if (!wantsMotion && listeningMotion) {
            stopMotion();
        }

        Activity activity = context.getCurrentActivity();
        boolean wantsScreenshot = subscriptions.containsValue(SCREENSHOT) && preferences.getBoolean(SCREENSHOT, true);
        if (!wantsScreenshot || screenshotActivity != activity) {
            stopScreenshot();
        }
        if (Build.VERSION.SDK_INT >= 34 && wantsScreenshot && activity != null && unregisterScreenshot == null) {
            try {
                long generation = ++screenshotGeneration;
                unregisterScreenshot = ScreenshotApi34.register(activity, () -> {
                    if (generation == screenshotGeneration) emit(SCREENSHOT);
                });
                screenshotActivity = activity;
            } catch (SecurityException | IllegalStateException ignored) {
                // A host can opt out of the manifest permission or be finishing its activity.
            }
        }
    }

    private void stopListeners() {
        stopMotion();
        stopScreenshot();
    }

    private void stopMotion() {
        if (listeningMotion) sensors.unregisterListener(this);
        listeningMotion = false;
        aboveThreshold = false;
        lastPeak = 0;
    }

    private void stopScreenshot() {
        screenshotGeneration++;
        if (unregisterScreenshot != null) {
            unregisterScreenshot.run();
            unregisterScreenshot = null;
        }
        screenshotActivity = null;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!listeningMotion || event.timestamp < motionStart) return;
        float[] sample = event.values;
        double squared = (sample[0] * sample[0] + sample[1] * sample[1] + sample[2] * sample[2]) /
            (SensorManager.GRAVITY_EARTH * SensorManager.GRAVITY_EARTH);
        if (squared < 2.25) {
            aboveThreshold = false;
            return;
        }
        if (aboveThreshold || squared < 4.84) return;
        aboveThreshold = true;
        long interval = event.timestamp - lastPeak;
        if (lastPeak > 0 && interval >= 70_000_000L && interval <= 600_000_000L) {
            lastPeak = 0;
            emit(SHAKE);
        } else if (lastPeak == 0 || interval >= 70_000_000L) {
            lastPeak = event.timestamp;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private void emit(String mode) {
        if (!isForeground() || !context.hasActiveReactInstance() ||
            !preferences.getBoolean(mode, true)) return;
        for (Map.Entry<String, String> entry : subscriptions.entrySet()) {
            if (!entry.getValue().equals(mode)) continue;
            WritableMap event = Arguments.createMap();
            event.putString("mode", mode);
            event.putString("subscription", entry.getKey());
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                .emit("BuglessTrigger", event);
        }
    }

    private static final class ScreenshotApi34 {
        static Runnable register(Activity activity, Runnable onScreenshot) {
            Activity.ScreenCaptureCallback callback = onScreenshot::run;
            activity.registerScreenCaptureCallback(activity.getMainExecutor(), callback);
            return () -> activity.unregisterScreenCaptureCallback(callback);
        }
    }
}
