// Makes the Android project for the app in ./android (never committed: it is made fresh for every build).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const version = process.env.APP_VERSION || '1';
rmSync('android', { recursive: true, force: true });
// The app opens start/, which leads to the shared server. The try-out version travels along for use without internet.
rmSync('www', { recursive: true, force: true });
cpSync('start', 'www', { recursive: true });
cpSync('../../staneal', 'www/tryout', { recursive: true });
execFileSync('npx', ['cap', 'add', 'android'], { stdio: 'inherit' });

const app = 'android/app', res = `${app}/src/main/res`;
function change(file, pairs) {
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of pairs) { if (!text.includes(from)) throw new Error(`${file} no longer contains: ${from}`); text = text.replace(from, to); }
  writeFileSync(file, text);
}
// Camera for scanning QR codes; no copies of health data in the phone's cloud backup.
change(`${app}/src/main/AndroidManifest.xml`, [
  ['android:allowBackup="true"', 'android:allowBackup="false"\n        android:dataExtractionRules="@xml/no_backup"\n        android:fullBackupContent="false"'],
  ['<uses-permission android:name="android.permission.INTERNET" />', '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.CAMERA" />\n    <uses-permission android:name="android.permission.VIBRATE" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />'],
]);
writeFileSync(`${res}/xml/no_backup.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules><cloud-backup><exclude domain="root" path="."/></cloud-backup><device-transfer><exclude domain="root" path="."/></device-transfer></data-extraction-rules>\n');
// One fixed test key, so a newer build installs over an older one. A store version needs its own private key.
cpSync('res/tryout.keystore', `${app}/tryout.keystore`);
change(`${app}/build.gradle`, [
  ['versionCode 1', `versionCode ${Number(version)}`], ['versionName "1.0"', `versionName "0.${version}"`],
  ['    buildTypes {\n        release {', "    signingConfigs {\n        tryout { storeFile file('tryout.keystore'); storePassword 'staneal-tryout'; keyAlias 'tryout'; keyPassword 'staneal-tryout' }\n    }\n    buildTypes {\n        release {\n            signingConfig signingConfigs.tryout"],
]);
// The logo as launcher icon and opening screen.
for (const d of readdirSync(res)) if (/^(drawable-(port|land)|mipmap-)/.test(d)) rmSync(`${res}/${d}`, { recursive: true });
rmSync(`${res}/drawable/splash.png`);
for (const d of ['mipmap-anydpi-v26', 'mipmap-xxxhdpi', 'drawable-xxxhdpi']) mkdirSync(`${res}/${d}`, { recursive: true });
cpSync('res/foreground.png', `${res}/drawable-xxxhdpi/logo_foreground.png`);
cpSync('res/monochrome.png', `${res}/drawable-xxxhdpi/logo_monochrome.png`);
for (const n of ['ic_launcher', 'ic_launcher_round']) {
  cpSync('res/icon.png', `${res}/mipmap-xxxhdpi/${n}.png`);
  writeFileSync(`${res}/mipmap-anydpi-v26/${n}.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@android:color/white"/><foreground android:drawable="@drawable/logo_foreground"/><monochrome android:drawable="@drawable/logo_monochrome"/></adaptive-icon>\n');
}
change(`${res}/values/styles.xml`, [['<item name="android:background">@drawable/splash</item>', '<item name="windowSplashScreenBackground">@android:color/white</item>\n        <item name="windowSplashScreenAnimatedIcon">@drawable/logo_foreground</item>\n        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>']]);
// Keeps the sign-in even when the app is closed right after it: Android otherwise saves cookies only now and then.
writeFileSync(`${app}/src/main/java/in/staneal/tryout/MainActivity.java`, `package in.staneal.tryout;

import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
`);
