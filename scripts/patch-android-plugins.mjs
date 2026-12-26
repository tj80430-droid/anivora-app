import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();

function patchFile(relativePath, transforms) {
  const fullPath = path.join(rootDir, relativePath);
  try {
    if (!fs.existsSync(fullPath)) {
      return false;
    }

    const original = fs.readFileSync(fullPath, 'utf8');
    let updated = original;
    for (const [pattern, replacement] of transforms) {
      updated = updated.replace(pattern, replacement);
    }

    if (updated !== original) {
      // Break hardlinks (e.g. Bun's global cache) via atomic temp file + rename
      // so patching never mutates shared cache files or fails on read-only hardlinks.
      const tempPath = `${fullPath}.anivora-patch.${process.pid}.tmp`;
      fs.writeFileSync(tempPath, updated, 'utf8');
      fs.renameSync(tempPath, fullPath);
      console.log(`[patch-android-plugins] Patched ${relativePath}`);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[patch-android-plugins] Skipped ${relativePath}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

// Patch @codetrix-studio/capacitor-google-auth for Gradle 8.14 / AGP 8.13 / Capacitor 8 (Java 21, SDK 36)
patchFile('node_modules/@codetrix-studio/capacitor-google-auth/android/build.gradle', [
  [/\bjcenter\(\)/g, 'mavenCentral()'],
  [/mavenCentral\(\)\s*\r?\n\s*mavenCentral\(\)/g, 'mavenCentral()'],
  [/buildscript\s*\{\s*repositories\s*\{\s*google\(\)\s*\}/g, 'buildscript {\n    repositories {\n        google()\n        mavenCentral()\n    }'],
  [/classpath\s+['"]com\.android\.tools\.build:gradle:[^'"]+['"]/g, "classpath 'com.android.tools.build:gradle:8.13.0'"],
  [/classpath\s+['"]com\.google\.gms:google-services:[^'"]+['"]/g, "classpath 'com.google.gms:google-services:4.4.4'"],
  [/getDefaultProguardFile\(['"]proguard-android\.txt['"]\)/g, "getDefaultProguardFile('proguard-android-optimize.txt')"],
  [/JavaVersion\.VERSION_(1_8|11|17)/g, 'JavaVersion.VERSION_21'],
  [/\blintOptions\s*\{/g, 'lint {'],
  [/android\.support\.test\.runner\.AndroidJUnitRunner/g, 'androidx.test.runner.AndroidJUnitRunner'],
  [/com\.google\.android\.gms:play-services-auth:18\.\+/g, 'com.google.android.gms:play-services-auth:21.2.0'],
]);

// Patch @codetrix-studio/capacitor-google-auth GoogleAuth.java so signInResult resolves idToken in 0ms
// without blocking on AccountManager.getAuthToken() or timeout-less tokeninfo HTTP calls in Android WebView APKs
patchFile('node_modules/@codetrix-studio/capacitor-google-auth/android/src/main/java/com/codetrixstudio/capacitor/GoogleAuth/GoogleAuth.java', [
  [
    /  @Override\s*\n  public void load\(\) \{\}/,
    `  private void ensureClientLoadedFromConfig() {
    if (googleSignInClient != null) return;
    try {
      String configClientId = getConfig().getString("androidClientId",
        getConfig().getString("clientId",
          getConfig().getString("serverClientId",
            this.getContext().getString(R.string.server_client_id))));
      boolean configForceCodeForRefreshToken = getConfig().getBoolean("forceCodeForRefreshToken", false);
      if (configClientId != null && !configClientId.trim().isEmpty()) {
        loadSignInClient(configClientId.trim(), configForceCodeForRefreshToken, new String[] { "profile", "email" });
      }
    } catch (Exception ignored) {}
  }

  @Override
  public void load() {
    ensureClientLoadedFromConfig();
  }`,
  ],
  [
    /  @PluginMethod\(\)\s*\n  public void signIn\(PluginCall call\) \{\s*\n    Intent signInIntent = googleSignInClient\.getSignInIntent\(\);\s*\n    startActivityForResult\(call, signInIntent, "signInResult"\);\s*\n  \}/,
    `  @PluginMethod()
  public void signIn(PluginCall call) {
    ensureClientLoadedFromConfig();
    if (googleSignInClient == null) {
      call.reject("Google Sign-In client is not initialized", "auth/native-google-not-configured");
      return;
    }
    Intent signInIntent = googleSignInClient.getSignInIntent();
    startActivityForResult(call, signInIntent, "signInResult");
  }`,
  ],
  [
    /      \/\/ The accessToken is retrieved by executing a network request against the Google API, so it needs to run in a thread[\s\S]*?call\.reject\("Something went wrong while retrieving access token", e\);\s*\n        \}\s*\n      \}\);/,
    `      // Fast-path: resolve Firebase-ready idToken & user metadata immediately in 0ms without blocking on AccountManager/tokeninfo
      String idToken = account.getIdToken();
      JSObject authentication = new JSObject();
      authentication.put("idToken", idToken);
      authentication.put(FIELD_ACCESS_TOKEN, "");
      authentication.put(FIELD_TOKEN_EXPIRES, 0);
      authentication.put(FIELD_TOKEN_EXPIRES_IN, 0);

      JSObject user = new JSObject();
      user.put("serverAuthCode", account.getServerAuthCode());
      user.put("idToken", idToken);
      user.put("authentication", authentication);
      user.put("name", account.getDisplayName());
      user.put("displayName", account.getDisplayName());
      user.put("email", account.getEmail());
      user.put("familyName", account.getFamilyName());
      user.put("givenName", account.getGivenName());
      user.put("id", account.getId());
      user.put("imageUrl", account.getPhotoUrl() != null ? account.getPhotoUrl().toString() : null);

      call.resolve(user);`,
  ],
  [
    /    Scope\[\] scopes = new Scope\[scopeArray\.length - 1\];\s*\n    Scope firstScope = new Scope\(scopeArray\[0\]\);\s*\n    for \(int i = 1; i < scopeArray\.length; i\+\+\) \{\s*\n      scopes\[i - 1\] = new Scope\(scopeArray\[i\]\);\s*\n    \}\s*\n    googleSignInBuilder\.requestScopes\(firstScope, scopes\);/,
    `    if (scopeArray != null && scopeArray.length > 0) {
      java.util.ArrayList<Scope> extraScopes = new java.util.ArrayList<>();
      for (String rawScope : scopeArray) {
        if (rawScope == null) continue;
        String cleanScope = rawScope.trim();
        if (cleanScope.isEmpty()
            || "null".equalsIgnoreCase(cleanScope)
            || "profile".equalsIgnoreCase(cleanScope)
            || "email".equalsIgnoreCase(cleanScope)
            || "openid".equalsIgnoreCase(cleanScope)) {
          continue;
        }
        extraScopes.add(new Scope(cleanScope));
      }
      if (!extraScopes.isEmpty()) {
        Scope firstScope = extraScopes.get(0);
        Scope[] remaining = new Scope[extraScopes.size() - 1];
        for (int i = 1; i < extraScopes.size(); i++) {
          remaining[i - 1] = extraScopes.get(i);
        }
        googleSignInBuilder.requestScopes(firstScope, remaining);
      }
    }`,
  ],
  [
    /    if \(scopeArray != null && scopeArray\.length > 0 && scopeArray\[0\] != null && !scopeArray\[0\]\.trim\(\)\.isEmpty\(\)\) \{\s*\n      Scope\[\] scopes = new Scope\[Math\.max\(0, scopeArray\.length - 1\)\];\s*\n      Scope firstScope = new Scope\(scopeArray\[0\]\.trim\(\)\);\s*\n      for \(int i = 1; i < scopeArray\.length; i\+\+\) \{\s*\n        scopes\[i - 1\] = new Scope\(scopeArray\[i\]\.trim\(\)\);\s*\n      \}\s*\n      googleSignInBuilder\.requestScopes\(firstScope, scopes\);\s*\n    \}/,
    `    if (scopeArray != null && scopeArray.length > 0) {
      java.util.ArrayList<Scope> extraScopes = new java.util.ArrayList<>();
      for (String rawScope : scopeArray) {
        if (rawScope == null) continue;
        String cleanScope = rawScope.trim();
        if (cleanScope.isEmpty()
            || "null".equalsIgnoreCase(cleanScope)
            || "profile".equalsIgnoreCase(cleanScope)
            || "email".equalsIgnoreCase(cleanScope)
            || "openid".equalsIgnoreCase(cleanScope)) {
          continue;
        }
        extraScopes.add(new Scope(cleanScope));
      }
      if (!extraScopes.isEmpty()) {
        Scope firstScope = extraScopes.get(0);
        Scope[] remaining = new Scope[extraScopes.size() - 1];
        for (int i = 1; i < extraScopes.size(); i++) {
          remaining[i - 1] = extraScopes.get(i);
        }
        googleSignInBuilder.requestScopes(firstScope, remaining);
      }
    }`,
  ],
]);

