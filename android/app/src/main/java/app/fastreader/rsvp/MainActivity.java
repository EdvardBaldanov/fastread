package app.fastreader.rsvp;

import android.os.Bundle;
import android.view.KeyEvent;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FastReadPlugin.class);
        super.onCreate(savedInstanceState);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                FastReadPlugin plugin = getFastReadPlugin();
                if (plugin != null && plugin.notifyBackPressed()) {
                    return;
                }
                moveTaskToBack(true);
            }
        });
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            FastReadPlugin plugin = getFastReadPlugin();
            if (plugin != null && plugin.isVolumeKeysEnabled()) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    plugin.notifyVolumeKey(keyCode == KeyEvent.KEYCODE_VOLUME_UP ? "up" : "down");
                }
                // Consume both ACTION_DOWN and ACTION_UP to suppress Android volume HUD
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private FastReadPlugin getFastReadPlugin() {
        if (getBridge() == null) return null;
        PluginHandle handle = getBridge().getPlugin("FastRead");
        if (handle != null && handle.getInstance() instanceof FastReadPlugin) {
            return (FastReadPlugin) handle.getInstance();
        }
        return null;
    }
}
