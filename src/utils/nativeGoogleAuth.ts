import { Capacitor } from '@capacitor/core';
import { GoogleAuth } from '@codetrix-studio/capacitor-google-auth';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  type UserCredential,
} from 'firebase/auth';
import { auth, createCleanGoogleProvider } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_WEB_CLIENT_ID =
  String((firebaseConfig as { oAuthClientId?: string })?.oAuthClientId || '').trim() ||
  '869240721616-6pjkt6ic1b6csjp3q6hkj72rmitjh0i8.apps.googleusercontent.com';
export const GOOGLE_REDIRECT_PENDING_KEY = 'anivora_google_redirect_pending_v1';
const GOOGLE_REDIRECT_ATTEMPTED_KEY = 'anivora_google_redirect_attempted_v1';
export const TOP_LEVEL_GOOGLE_AUTH_PARAM = 'anivoraGoogleAuth';


let googleAuthInitialized = false;
let googleAuthInitPromise: Promise<void> | null = null;
let nativeSignInInFlight = false;
let nativeSignInStartedAt = 0;
let webPopupInFlightPromise: Promise<UserCredential> | null = null;
let redirectResultSharedPromise: Promise<UserCredential | null> | null = null;

function createAuthError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string, timeoutCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(createAuthError(timeoutCode, timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isAndroidWebViewUA(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /; wv\)/i.test(navigator.userAgent || '');
}

export function isEmbeddedIframeWindow(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isSameOriginFirebaseAuthDomain(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const host = String(window.location?.hostname || '').trim().toLowerCase();
    const authDomain = String((firebaseConfig as { authDomain?: string })?.authDomain || '')
      .trim()
      .toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '127.0.0.1') return true;
    return Boolean(authDomain && host === authDomain);
  } catch {
    return false;
  }
}

export function canUseGoogleRedirectFallback(): boolean {
  // Direct in-app popup / native sign-in only — never redirect the main window out to firebaseapp.com or external sites.
  return false;
}

export function hasRecentGoogleRedirectAttempt(): boolean {
  try {
    const raw = sessionStorage.getItem(GOOGLE_REDIRECT_ATTEMPTED_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || Date.now() - ts > 15000) {
      sessionStorage.removeItem(GOOGLE_REDIRECT_ATTEMPTED_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getPendingGoogleRedirectTimestamp(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) ||
      localStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) ||
      sessionStorage.getItem(GOOGLE_REDIRECT_ATTEMPTED_KEY) ||
      localStorage.getItem(GOOGLE_REDIRECT_ATTEMPTED_KEY);
    if (!raw) return null;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return null;
    if (Date.now() - ts > 180000) {
      clearGoogleRedirectPendingMarkers();
      return null;
    }
    return ts;
  } catch {
    return null;
  }
}

export function clearGoogleRedirectPendingMarkers(): void {
  try {
    sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    sessionStorage.removeItem(GOOGLE_REDIRECT_ATTEMPTED_KEY);
    localStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    localStorage.removeItem(GOOGLE_REDIRECT_ATTEMPTED_KEY);
  } catch {
    // ignore storage restrictions
  }
}

export async function consumePendingGoogleRedirectResultOnce(): Promise<UserCredential | null> {
  if (typeof window === 'undefined') return null;
  // Only query getRedirectResult if a legacy redirect marker was actually pending;
  // avoids spawning a hidden firebaseapp.com iframe on every mount or clobbering active popup sign-in.
  if (!getPendingGoogleRedirectTimestamp()) {
    return null;
  }
  if (redirectResultSharedPromise) return redirectResultSharedPromise;

  const runPromise = getRedirectResult(auth, browserPopupRedirectResolver)
    .then((res) => {
      clearGoogleRedirectPendingMarkers();
      return res ?? null;
    })
    .catch(() => {
      clearGoogleRedirectPendingMarkers();
      return null;
    });

  redirectResultSharedPromise = runPromise;
  return redirectResultSharedPromise;
}

export function resetAllGoogleAuthState(): void {
  nativeSignInInFlight = false;
  nativeSignInStartedAt = 0;
  webPopupInFlightPromise = null;
  redirectResultSharedPromise = null;
  clearGoogleRedirectPendingMarkers();
}

/**
 * Guards Capacitor `GoogleAuth.signIn()` against dropped Android activity callbacks:
 * once the account picker leaves and returns focus/visibility to the WebView, if the native plugin
 * neither resolves nor rejects within 3.2s, we reject cleanly as cancelled instead of hanging for 26s+.
 */
function withNativeResumeGuard<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  timeoutCode: string
): Promise<T> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return withTimeout(promise, timeoutMs, timeoutMessage, timeoutCode);
  }
  const previousUid =
    auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : null;
  const isNewFirebaseUser = (candidate: typeof auth.currentUser): candidate is NonNullable<typeof auth.currentUser> =>
    Boolean(candidate && !candidate.isAnonymous && (!previousUid || candidate.uid !== previousUid));

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let wentHidden = false;
    let resumeGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let visiblePollTimer: ReturnType<typeof setInterval> | null = null;
    let unsubAuth: (() => void) | null = null;
    let initialAuthFired = false;

    const cleanup = () => {
      clearTimeout(hardTimer);
      if (resumeGraceTimer) {
        clearTimeout(resumeGraceTimer);
        resumeGraceTimer = null;
      }
      if (visiblePollTimer) {
        clearInterval(visiblePollTimer);
        visiblePollTimer = null;
      }
      if (unsubAuth) {
        try {
          unsubAuth();
        } catch {
          // ignore
        }
        unsubAuth = null;
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };

    const finishResolve = (val: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    try {
      unsubAuth = onAuthStateChanged(auth, (user) => {
        if (!initialAuthFired) {
          initialAuthFired = true;
          return;
        }
        if (isNewFirebaseUser(user)) {
          finishResolve({
            authentication: { idToken: 'firebase-auth-active' },
            user,
          } as unknown as T);
        }
      });
    } catch {
      // ignore
    }

    const scheduleResumeGrace = () => {
      if (settled || !wentHidden || resumeGraceTimer) return;
      resumeGraceTimer = setTimeout(() => {
        if (settled) return;
        if (isNewFirebaseUser(auth.currentUser)) {
          finishResolve({
            authentication: { idToken: 'firebase-auth-active' },
            user: auth.currentUser,
          } as unknown as T);
          return;
        }
        finishReject(
          createAuthError(
            'auth/popup-closed-by-user',
            'Google sign-in was cancelled or closed before finishing.'
          )
        );
      }, 4800);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wentHidden = true;
        if (resumeGraceTimer) {
          clearTimeout(resumeGraceTimer);
          resumeGraceTimer = null;
        }
        if (visiblePollTimer) {
          clearInterval(visiblePollTimer);
          visiblePollTimer = null;
        }
      } else if (document.visibilityState === 'visible') {
        if (isNewFirebaseUser(auth.currentUser)) {
          finishResolve({
            authentication: { idToken: 'firebase-auth-active' },
            user: auth.currentUser,
          } as unknown as T);
          return;
        }
        if (visiblePollTimer) clearInterval(visiblePollTimer);
        let pollCount = 0;
        visiblePollTimer = setInterval(() => {
          pollCount++;
          if (settled || pollCount > 18) {
            if (visiblePollTimer) {
              clearInterval(visiblePollTimer);
              visiblePollTimer = null;
            }
            return;
          }
          if (isNewFirebaseUser(auth.currentUser)) {
            if (visiblePollTimer) {
              clearInterval(visiblePollTimer);
              visiblePollTimer = null;
            }
            finishResolve({
              authentication: { idToken: 'firebase-auth-active' },
              user: auth.currentUser,
            } as unknown as T);
          }
        }, 250);
        scheduleResumeGrace();
      }
    };

    const onFocus = () => {
      if (isNewFirebaseUser(auth.currentUser)) {
        finishResolve({
          authentication: { idToken: 'firebase-auth-active' },
          user: auth.currentUser,
        } as unknown as T);
        return;
      }
      if (wentHidden) {
        scheduleResumeGrace();
      }
    };

    const hardTimer = setTimeout(() => {
      if (isNewFirebaseUser(auth.currentUser)) {
        finishResolve({
          authentication: { idToken: 'firebase-auth-active' },
          user: auth.currentUser,
        } as unknown as T);
        return;
      }
      finishReject(createAuthError(timeoutCode, timeoutMessage));
    }, timeoutMs);

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);

    promise.then(finishResolve, finishReject);
  });
}

/**
 * Returns true strictly when running inside a native Capacitor / Cordova APK shell
 * or Android WebView localhost wrapper (NOT regular mobile Chrome/Safari browsers on HTTPS).
 */
export function isCapacitorNativePlatform(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    // 1. Direct native bridge injected by AniVora's MainActivity.java
    if (Boolean((window as any).AniVoraNative)) return true;
  } catch {
    // ignore
  }
  try {
    // 2. Official Capacitor native platform check
    if (Capacitor.isNativePlatform()) return true;
  } catch {
    // ignore Capacitor check errors
  }
  try {
    // 3. Native platform descriptor
    const platform = Capacitor.getPlatform();
    if (platform === 'android' || platform === 'ios') return true;
  } catch {
    // ignore
  }
  // 4. Protocol check (Capacitor / Ionic / local asset files)
  const proto = String(window.location?.protocol || '').toLowerCase();
  if (proto === 'capacitor:' || proto === 'ionic:' || proto === 'file:') {
    return true;
  }
  // 5. Capacitor Android localhost scheme (androidScheme: 'https' or cleartext http on localhost with no dev port)
  try {
    const host = String(window.location?.hostname || '').toLowerCase();
    const port = String(window.location?.port || '');
    if (host === 'localhost' && !port) {
      return true;
    }
  } catch {
    // ignore UA/location inspection errors
  }
  return false;
}

export function isNativeGoogleAuthPluginAvailable(): boolean {
  try {
    return Capacitor.isPluginAvailable('GoogleAuth');
  } catch {
    return false;
  }
}

async function ensureNativeGoogleAuthInitialized(): Promise<void> {
  if (googleAuthInitialized) return;
  if (googleAuthInitPromise) {
    return googleAuthInitPromise;
  }

  if (!isNativeGoogleAuthPluginAvailable()) {
    throw createAuthError(
      'auth/native-google-not-configured',
      'Native Google Sign-In is not configured in this APK build yet. Please use Email & Password or Continue as Guest.'
    );
  }

  googleAuthInitPromise = (async () => {
    try {
      await withTimeout(
        GoogleAuth.initialize({
          clientId: GOOGLE_WEB_CLIENT_ID,
          scopes: ['profile', 'email'],
          grantOfflineAccess: false,
        }),
        5500,
        'Native Google Sign-In did not initialize in time. Please use Email & Password or Continue as Guest.',
        'auth/native-google-timeout'
      );
      googleAuthInitialized = true;
    } catch (err: any) {
      const code = String(err?.code || '').toUpperCase();
      const msg = String(err?.message || err || '').toLowerCase();
      if (
        code === 'UNIMPLEMENTED' ||
        msg.includes('not implemented') ||
        msg.includes('plugin') ||
        msg.includes('missing')
      ) {
        throw createAuthError(
          'auth/native-google-not-configured',
          'Native Google Sign-In is not configured in this APK build yet. Please use Email & Password or Continue as Guest.'
        );
      }
      throw createAuthError(
        err?.code || 'auth/native-google-init-failed',
        err?.message ||
          'Could not initialize native Google Sign-In. Please use Email & Password or Continue as Guest.'
      );
    } finally {
      googleAuthInitPromise = null;
    }
  })();

  return googleAuthInitPromise;
}

/**
 * Proactively pre-initializes the native GoogleAuth plugin in the background when the Login screen mounts
 * so the very first tap on "Continue with Google" opens the account chooser with zero cold-init delay.
 */
export function prewarmNativeGoogleAuth(): void {
  if (!isCapacitorNativePlatform() || googleAuthInitialized || googleAuthInitPromise) return;
  if (!isNativeGoogleAuthPluginAvailable()) return;
  void ensureNativeGoogleAuthInitialized().catch(() => {
    // non-fatal background prewarm
  });
}

if (typeof window !== 'undefined' && isCapacitorNativePlatform()) {
  try {
    prewarmNativeGoogleAuth();
  } catch {
    // ignore
  }
  window.setTimeout(() => {
    prewarmNativeGoogleAuth();
  }, 100);
}

function normalizeNativeGoogleError(nativeErr: any): Error & { code: string } {
  const errCode = String(nativeErr?.code || '').trim();
  const upperCode = errCode.toUpperCase();
  const rawMsg = String(nativeErr?.message || nativeErr || '');
  const lowerMsg = rawMsg.toLowerCase();

  if (
    errCode === '12501' ||
    lowerMsg.includes('12501') ||
    lowerMsg.includes('cancel') ||
    lowerMsg.includes('user_cancelled')
  ) {
    return createAuthError(
      'auth/popup-closed-by-user',
      'Google sign-in was cancelled. You can use Email & Password or Continue as Guest.'
    );
  }

  if (errCode === '12502' || lowerMsg.includes('12502') || lowerMsg.includes('in progress')) {
    return createAuthError(
      'auth/cancelled-popup-request',
      'Google sign-in is already open. Please finish or cancel it, or use Email & Password / Guest.'
    );
  }

  if (errCode === '10' || lowerMsg.includes('developer_error')) {
    return createAuthError(
      'auth/native-google-not-configured',
      'Google Sign-In is unavailable in this app build. Please use Email & Password or Continue as Guest.'
    );
  }

  if (errCode === '12500' || lowerMsg.includes('12500') || lowerMsg.includes('sign_in_failed')) {
    return createAuthError(
      'auth/native-google-not-configured',
      'Native Google Sign-In is not configured or Google Play Services is unavailable on this device. Please use Email & Password or Continue as Guest.'
    );
  }

  if (
    upperCode === 'UNIMPLEMENTED' ||
    lowerMsg.includes('not implemented') ||
    lowerMsg.includes('null object reference') ||
    lowerMsg.includes('auth/native-google-not-configured')
  ) {
    return createAuthError(
      'auth/native-google-not-configured',
      'Native Google Sign-In is not configured in this APK build yet. Please use Email & Password or Continue as Guest.'
    );
  }

  if (errCode === '7' || lowerMsg.includes('network')) {
    return createAuthError(
      'auth/network-request-failed',
      'Network error while connecting to Google Sign-In. Check your internet connection or Continue as Guest.'
    );
  }

  if (
    errCode === 'auth/internal-error' ||
    lowerMsg.includes('internal-error') ||
    lowerMsg.includes('internal error')
  ) {
    return createAuthError(
      'auth/internal-error',
      'Google sign-in unavailable here — use Email & Password or Guest'
    );
  }

  if (errCode.startsWith('auth/')) {
    return createAuthError(errCode, rawMsg || 'Could not complete Google sign-in.');
  }

  return createAuthError(
    'auth/native-google-failed',
    'Could not complete native Google Sign-In on this device. Please use Email & Password or Continue as Guest.'
  );
}

/**
 * Signs in with Google seamlessly on both Web (`signInWithPopup`) and Android Capacitor APK
 * (`@codetrix-studio/capacitor-google-auth` native Google account picker -> Firebase `signInWithCredential`),
 * with automatic silent retry on first-click cold starts so the user never sees a premature timeout error.
 */
export function resetNativeGoogleSignInLock(): void {
  nativeSignInInFlight = false;
  nativeSignInStartedAt = 0;
  webPopupInFlightPromise = null;
}

async function signInWithWebPopupWithAuthFallback(timeoutMs: number = 120000): Promise<UserCredential> {
  if (webPopupInFlightPromise) {
    return webPopupInFlightPromise;
  }

  let previousUid: string | null =
    auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : null;

  const isNewlyAuthenticatedUser = (
    candidate: typeof auth.currentUser
  ): candidate is NonNullable<typeof auth.currentUser> => {
    if (!candidate || candidate.isAnonymous) return false;
    if (previousUid && candidate.uid === previousUid) return false;
    return true;
  };

  const makeCredFromUser = (user: NonNullable<typeof auth.currentUser>): UserCredential =>
    ({
      user,
      providerId: 'google.com',
      operationType: 'signIn',
    }) as unknown as UserCredential;

  const waitForSettledUser = async (maxWaitMs: number): Promise<UserCredential | null> => {
    if (isNewlyAuthenticatedUser(auth.currentUser)) {
      return makeCredFromUser(auth.currentUser);
    }
    try {
      if (typeof (auth as unknown as { authStateReady?: () => Promise<void> }).authStateReady === 'function') {
        await (auth as unknown as { authStateReady: () => Promise<void> }).authStateReady();
      }
    } catch {
      // ignore
    }
    if (isNewlyAuthenticatedUser(auth.currentUser)) {
      return makeCredFromUser(auth.currentUser);
    }
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      if (isNewlyAuthenticatedUser(auth.currentUser)) {
        return makeCredFromUser(auth.currentUser);
      }
    }
    return null;
  };

  const popupPromise = new Promise<UserCredential>((resolve, reject) => {
    let settled = false;
    let unsubAuth: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resumeTimers: Array<ReturnType<typeof setTimeout>> = [];

    const clearResumeTimers = () => {
      while (resumeTimers.length > 0) {
        const id = resumeTimers.pop();
        if (id) clearTimeout(id);
      }
    };

    const checkCurrentUserNow = () => {
      if (settled) return false;
      if (isNewlyAuthenticatedUser(auth.currentUser)) {
        resolveOnce(makeCredFromUser(auth.currentUser));
        return true;
      }
      return false;
    };

    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (checkCurrentUserNow()) return;
      clearResumeTimers();
      for (const delay of [250, 700, 1400, 2400]) {
        resumeTimers.push(
          setTimeout(() => {
            checkCurrentUserNow();
          }, delay)
        );
      }
    };

    const cleanup = () => {
      clearResumeTimers();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (unsubAuth) {
        try {
          unsubAuth();
        } catch {
          // ignore
        }
        unsubAuth = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibilityOrFocus);
      }
    };

    const resolveOnce = (cred: UserCredential) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(cred);
    };

    const rejectOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisibilityOrFocus);
    }

    // Parallel auth listener: clear stale previousUid if signOut finishes, and resolve immediately on new Google user
    unsubAuth = onAuthStateChanged(auth, (user) => {
      if (!user || user.isAnonymous) {
        previousUid = null;
        return;
      }
      if (!isNewlyAuthenticatedUser(user)) return;
      resolveOnce(makeCredFromUser(user));
    });

    // Generous failsafe watchdog timer so account selection / 2FA is never cut off prematurely
    timer = setTimeout(() => {
      if (isNewlyAuthenticatedUser(auth.currentUser)) {
        resolveOnce(makeCredFromUser(auth.currentUser));
        return;
      }
      rejectOnce(
        createAuthError(
          'auth/popup-closed-by-user',
          'Google sign-in timed out. Please try again.'
        )
      );
    }, timeoutMs);

    // Must run synchronously inside user click gesture so browser allows popup directly in-app
    const provider = createCleanGoogleProvider();
    signInWithPopup(auth, provider, browserPopupRedirectResolver).then(
      (cred) => {
        if (cred?.user) {
          resolveOnce(cred);
          return;
        }
        if (auth.currentUser && !auth.currentUser.isAnonymous) {
          resolveOnce(makeCredFromUser(auth.currentUser));
          return;
        }
        resolveOnce(cred);
      },
      async (err) => {
        if (settled) return;
        const errCode = String(err?.code || '');
        // Even if the popup window closed or reported an error right as focus returned,
        // wait briefly for an in-flight signInWithIdp token exchange to commit auth.currentUser.
        const waitMs =
          errCode === 'auth/popup-blocked' || errCode === 'auth/unauthorized-domain'
            ? 250
            : 2200;
        const settledCred = await waitForSettledUser(waitMs);
        if (settled) return;
        if (settledCred) {
          resolveOnce(settledCred);
          return;
        }
        rejectOnce(err);
      }
    );
  });

  webPopupInFlightPromise = popupPromise;
  try {
    return await popupPromise;
  } finally {
    if (webPopupInFlightPromise === popupPromise) {
      webPopupInFlightPromise = null;
    }
  }
}

export async function signInWithGoogleSmart(): Promise<UserCredential> {
  if (!isCapacitorNativePlatform()) {
    const isWebView = isAndroidWebViewUA();
    const popupTimeoutMs = isWebView ? 90000 : 120000;
    return await signInWithWebPopupWithAuthFallback(popupTimeoutMs);
  }

  // Auto-release stale in-flight lock if an Android activity result was dropped after >25s
  if (nativeSignInInFlight && Date.now() - nativeSignInStartedAt > 25000) {
    nativeSignInInFlight = false;
  }

  if (nativeSignInInFlight) {
    throw createAuthError(
      'auth/cancelled-popup-request',
      'Google Sign-In is already in progress. Please complete or cancel it, or use Email & Password / Guest.'
    );
  }

  nativeSignInInFlight = true;
  nativeSignInStartedAt = Date.now();
  try {
    if (!isNativeGoogleAuthPluginAvailable()) {
      return await signInWithWebPopupWithAuthFallback(90000);
    }

    await ensureNativeGoogleAuthInitialized();

    let nativeUser: Awaited<ReturnType<typeof GoogleAuth.signIn>> | null = null;
    let lastNativeErr: any = null;

    for (let signAttempt = 0; signAttempt < 2; signAttempt++) {
      try {
        nativeUser = await withNativeResumeGuard(
          GoogleAuth.signIn(),
          22000,
          'Google Sign-In timed out. Please try again or use Email & Password / Continue as Guest.',
          'auth/native-google-timeout'
        );
        if (nativeUser) break;
      } catch (nativeErr: any) {
        lastNativeErr = nativeErr;
        if (auth.currentUser && !auth.currentUser.isAnonymous) {
          return { user: auth.currentUser, providerId: 'google.com', operationType: 'signIn' } as unknown as UserCredential;
        }
        const normalized = normalizeNativeGoogleError(nativeErr);
        const rawMsg = String(nativeErr?.message || nativeErr || '').toLowerCase();
        if (normalized.code === 'auth/popup-closed-by-user') {
          throw normalized;
        }
        if (normalized.code === 'auth/native-google-timeout') {
          throw normalized;
        }
        if (signAttempt === 0 && (normalized.code === 'auth/network-request-failed' || rawMsg.includes('network'))) {
          googleAuthInitialized = false;
          await ensureNativeGoogleAuthInitialized().catch(() => {});
          continue;
        }
        if (
          normalized.code === 'auth/native-google-not-configured' ||
          normalized.code === 'auth/native-google-failed'
        ) {
          return await signInWithWebPopupWithAuthFallback(90000);
        }
        throw normalized;
      }
    }

    if (!nativeUser) {
      throw normalizeNativeGoogleError(lastNativeErr);
    }

    const idToken =
      nativeUser?.authentication?.idToken ||
      (nativeUser as unknown as { idToken?: string })?.idToken ||
      '';
    const accessToken =
      nativeUser?.authentication?.accessToken ||
      (nativeUser as unknown as { accessToken?: string })?.accessToken ||
      undefined;

    if (idToken === 'firebase-auth-active' || (auth.currentUser && !auth.currentUser.isAnonymous && (!idToken || (nativeUser as any)?.user))) {
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        return {
          user: auth.currentUser,
          providerId: 'google.com',
          operationType: 'signIn',
        } as unknown as UserCredential;
      }
    }

    if (!idToken) {
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        return {
          user: auth.currentUser,
          providerId: 'google.com',
          operationType: 'signIn',
        } as unknown as UserCredential;
      }
      throw createAuthError(
        'auth/missing-id-token',
        'Google Sign-In did not return an ID token. Please verify SHA-1 & server_client_id in Firebase, or use Email & Password / Continue as Guest.'
      );
    }

    const cleanAccessToken =
      typeof accessToken === 'string' && accessToken.trim().length > 0 ? accessToken.trim() : undefined;
    const credential = cleanAccessToken
      ? GoogleAuthProvider.credential(idToken, cleanAccessToken)
      : GoogleAuthProvider.credential(idToken);

    let lastCredErr: any = null;
    for (let credAttempt = 0; credAttempt < 2; credAttempt++) {
      try {
        return await withTimeout(
          signInWithCredential(auth, credential),
          15000,
          'Firebase sign-in timed out after Google account selection. Please retry or use Email & Password / Guest.',
          'auth/native-google-timeout'
        );
      } catch (credErr: any) {
        lastCredErr = credErr;
        if (auth.currentUser && !auth.currentUser.isAnonymous) {
          return { user: auth.currentUser, providerId: 'google.com', operationType: 'signIn' } as unknown as UserCredential;
        }
        if (credAttempt === 0) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    }

    if (auth.currentUser) {
      return { user: auth.currentUser, providerId: 'google.com', operationType: 'signIn' } as unknown as UserCredential;
    }
    throw lastCredErr;
  } finally {
    nativeSignInInFlight = false;
  }
}

export function formatGoogleSignInError(err: unknown, isNative: boolean, fallbackContext?: 'admin'): string {
  const code = String((err as any)?.code || '');
  const rawMsg = String((err as any)?.message || '');

  // User closed, cancelled, redirected, popup blocked, or preview restrictions - ZERO error banners or cards
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/redirect-initiated' ||
    code === 'auth/popup-blocked' ||
    code === 'auth/popup-restricted-in-preview' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/internal-error' ||
    rawMsg.toLowerCase().includes('internal-error') ||
    rawMsg.toLowerCase().includes('internal error')
  ) {
    return '';
  }

  if (code === 'auth/account-exists-with-different-credential') {
    return 'An account already exists with this email using Email & Password. Please sign in with your email and password.';
  }

  if (code === 'auth/user-disabled') {
    return 'This account has been disabled. Please contact support or use another account.';
  }

  if (code === 'auth/too-many-requests') {
    return 'Too many sign-in attempts right now. Please wait a moment and try again.';
  }

  if (code === 'auth/network-request-failed') {
    return 'Network error while connecting to Google. Please check your internet connection and try again.';
  }

  if (code === 'auth/unauthorized-domain') {
    const currentHost =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname
        : 'this domain';
    const projectId = String((firebaseConfig as { projectId?: string })?.projectId || 'cultivated-rigging-rcb1c');
    return fallbackContext === 'admin'
      ? `Firebase Google Sign-In: "${currentHost}" needs to be authorized in Firebase Console → Authentication → Settings → Authorized domains (${projectId}).`
      : `Google Sign-In requires authorizing "${currentHost}" in Firebase Authentication (${projectId}).`;
  }

  if (
    code === 'auth/native-google-not-configured' ||
    code === 'auth/native-google-init-failed' ||
    code === 'auth/missing-id-token' ||
    code === '10' ||
    rawMsg.toLowerCase().includes('developer_error')
  ) {
    return fallbackContext === 'admin'
      ? 'Google Sign-In is unavailable in this build. Please sign in with Email & Password.'
      : 'Google Sign-In is not configured for this APK build. Please use Email & Password or Continue as Guest.';
  }

  return fallbackContext === 'admin'
    ? `Could not complete Google authentication${code ? ` (${code})` : ''}. Please try again or use Email & Password.`
    : `Could not complete Google sign-in${code ? ` (${code})` : ''}. Please try again, or use Email & Password / Continue as Guest.`;
}

export async function signOutGoogleNativeIfNeeded(): Promise<void> {
  if (!isCapacitorNativePlatform() || !isNativeGoogleAuthPluginAvailable()) return;
  try {
    await ensureNativeGoogleAuthInitialized();
    await GoogleAuth.signOut();
  } catch {
    // Ignore native signOut cleanup failures
  }
}
