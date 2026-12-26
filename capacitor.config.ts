const config = {
  appId: 'com.anivora.app',
  appName: 'AniVora',
  webDir: 'dist',
  bundledWebRuntime: false,
  server: {
    androidScheme: 'https',
    cleartext: true,
    allowNavigation: ['*'],
  },
  android: {
    backgroundColor: '#000000',
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
    overrideUserAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  plugins: {
    GoogleAuth: {
      scopes: ['profile', 'email'],
      serverClientId: '869240721616-6pjkt6ic1b6csjp3q6hkj72rmitjh0i8.apps.googleusercontent.com',
      clientId: '869240721616-6pjkt6ic1b6csjp3q6hkj72rmitjh0i8.apps.googleusercontent.com',
      androidClientId: '869240721616-6pjkt6ic1b6csjp3q6hkj72rmitjh0i8.apps.googleusercontent.com',
      forceCodeForRefreshToken: false,
    },
  },
};

export default config;

