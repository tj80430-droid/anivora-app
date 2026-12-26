import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  FileArchive,
  Link2,
  Lock,
  LogOut,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  onAuthStateChanged,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth } from '../firebase';
import {
  APK_STORAGE_PATH,
  DEFAULT_APK_RELEASE,
  DEFAULT_APK_RELEASE_NOTES,
  MASTER_ADMIN_EMAIL,
  deleteLatestApkRelease,
  formatFileSizeMb,
  formatReleaseDate,
  isMasterAdminUser,
  isSafeApkDownloadUrl,
  isSafeHttpsUrl,
  saveLatestApkRelease,
  startSafeApkDownload,
  subscribeToLatestApkRelease,
  uploadApkFileToStorage,
  validateApkFile,
  type ApkReleaseData,
  type ApkUploadController,
} from '../services/apkReleaseService';
import {
  formatGoogleSignInError,
  isCapacitorNativePlatform,
  signInWithGoogleSmart,
} from '../utils/nativeGoogleAuth';
import {
  OPEN_ADMIN_AFTER_REDIRECT_KEY,
  hasLiveFirebaseMasterAdmin,
  persistVerifiedAdminSession,
} from '../services/adminAuthService';
import { AdminFirebaseReauthBanner } from './AdminFirebaseReauthBanner';
import { AniVoraEmblem } from './AniVoraEmblem';

interface ApkReleaseManagerPanelProps {
  onShowToast?: (msg: string) => void;
}

export const ApkReleaseManagerPanel: React.FC<ApkReleaseManagerPanelProps> = ({
  onShowToast,
}) => {
  const [liveRelease, setLiveRelease] = useState<ApkReleaseData | null>(null);
  const [releaseExists, setReleaseExists] = useState(false);

  const [version, setVersion] = useState(DEFAULT_APK_RELEASE.version);
  const [releaseNotes, setReleaseNotes] = useState(DEFAULT_APK_RELEASE_NOTES);
  const [backupUrl, setBackupUrl] = useState('');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [fileName, setFileName] = useState(DEFAULT_APK_RELEASE.fileName);
  const [fileSize, setFileSize] = useState(DEFAULT_APK_RELEASE.fileSize);
  const [fileSizeBytes, setFileSizeBytes] = useState(0);

  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [transferredBytes, setTransferredBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [savingMeta, setSavingMeta] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [liveAdminVerified, setLiveAdminVerified] = useState<boolean>(() =>
    hasLiveFirebaseMasterAdmin()
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeUploadControllerRef = useRef<ApkUploadController | null>(null);
  const isDirtyRef = useRef(false);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (current) => {
      setLiveAdminVerified(hasLiveFirebaseMasterAdmin(current));
    });
    const unsub = subscribeToLatestApkRelease((data, meta) => {
      setLiveRelease(data);
      setReleaseExists(meta.exists && Boolean(data));
      if (!isDirtyRef.current && data) {
        setVersion(data.version || DEFAULT_APK_RELEASE.version);
        setReleaseNotes(data.releaseNotes || DEFAULT_APK_RELEASE_NOTES);
        setBackupUrl(data.backupUrl || '');
        setDownloadUrl(data.downloadUrl || '');
        setFileName(data.fileName || DEFAULT_APK_RELEASE.fileName);
        setFileSize(data.fileSize || DEFAULT_APK_RELEASE.fileSize);
        setFileSizeBytes(data.fileSizeBytes || 0);
      }
    });
    return () => {
      unsubAuth();
      unsub();
    };
  }, []);

  const handleSelectedFile = async (file: File | null | undefined) => {
    if (!file || uploading) return;
    setFeedback(null);
    setConfirmDelete(false);

    const validationErr = validateApkFile(file);
    if (validationErr) {
      setFeedback({ type: 'error', text: validationErr });
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    setTransferredBytes(0);
    setTotalBytes(file.size);

    try {
      const trimmedVersion = version.trim() || DEFAULT_APK_RELEASE.version;
      const trimmedBackup = backupUrl.trim();
      const trimmedNotes = releaseNotes.trim() || DEFAULT_APK_RELEASE_NOTES;

      const uploaded = await uploadApkFileToStorage(
        file,
        (pct, bytesDone, bytesTotal) => {
          setUploadProgress(pct);
          setTransferredBytes(bytesDone);
          setTotalBytes(bytesTotal);
        },
        (controller) => {
          activeUploadControllerRef.current = controller;
        },
        {
          version: trimmedVersion,
          releaseNotes: trimmedNotes,
          backupUrl: trimmedBackup,
        }
      );

      activeUploadControllerRef.current = null;

      const saved = uploaded.alreadyCommitted && uploaded.committedRelease
        ? await saveLatestApkRelease({
            downloadUrl: uploaded.committedRelease.downloadUrl || uploaded.downloadUrl,
            relativeDownloadUrl: uploaded.committedRelease.relativeDownloadUrl || uploaded.relativeDownloadUrl,
            backupUrl: trimmedBackup || uploaded.committedRelease.backupUrl || '',
            fileName: uploaded.fileName,
            fileSize: uploaded.fileSize,
            fileSizeBytes: uploaded.fileSizeBytes,
            version: trimmedVersion,
            releaseNotes: trimmedNotes,
            storagePath: uploaded.storagePath,
            source: uploaded.source,
          })
        : await saveLatestApkRelease({
            downloadUrl: uploaded.downloadUrl,
            relativeDownloadUrl: uploaded.relativeDownloadUrl,
            backupUrl: trimmedBackup,
            fileName: uploaded.fileName,
            fileSize: uploaded.fileSize,
            fileSizeBytes: uploaded.fileSizeBytes,
            version: trimmedVersion,
            releaseNotes: trimmedNotes,
            storagePath: uploaded.storagePath,
            source: uploaded.source,
          });

      isDirtyRef.current = false;
      setDownloadUrl(saved.downloadUrl);
      setFileName(saved.fileName);
      setFileSize(saved.fileSize);
      setFileSizeBytes(saved.fileSizeBytes || uploaded.fileSizeBytes);
      setVersion(saved.version);
      setReleaseNotes(saved.releaseNotes);
      setBackupUrl(saved.backupUrl || '');

      const channelLabel = uploaded.source === 'server' ? 'AniVora Release Server' : 'Firebase Storage';
      const successMsg = `Uploaded ${saved.fileName} (${saved.fileSize}) to ${channelLabel} & published ${saved.version} live on Landing Page.`;
      setFeedback({ type: 'success', text: successMsg });
      onShowToast?.(successMsg);
    } catch (err: unknown) {
      activeUploadControllerRef.current = null;
      const msg = err instanceof Error ? err.message : 'APK upload failed.';
      setFeedback({ type: 'error', text: msg });
      onShowToast?.(msg);
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleCancelUpload = () => {
    try {
      activeUploadControllerRef.current?.cancel();
    } catch {
      // ignore cancel errors
    }
    activeUploadControllerRef.current = null;
    setUploading(false);
    setUploadProgress(0);
    setFeedback({ type: 'error', text: 'APK upload canceled.' });
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploading || savingMeta) return;
    setFeedback(null);
    setConfirmDelete(false);

    const trimmedBackup = backupUrl.trim();
    if (trimmedBackup && !isSafeHttpsUrl(trimmedBackup)) {
      setFeedback({
        type: 'error',
        text: 'Backup External APK URL must start with https:// (or leave blank).',
      });
      return;
    }

    const trimmedVersion = version.trim();
    if (!trimmedVersion) {
      setFeedback({ type: 'error', text: 'Version number is required (e.g. 3.6.0).' });
      return;
    }

    setSavingMeta(true);
    try {
      const saved = await saveLatestApkRelease({
        downloadUrl: downloadUrl.trim(),
        relativeDownloadUrl: liveRelease?.relativeDownloadUrl,
        backupUrl: trimmedBackup,
        fileName: fileName.trim() || DEFAULT_APK_RELEASE.fileName,
        fileSize: fileSize.trim() || DEFAULT_APK_RELEASE.fileSize,
        fileSizeBytes,
        version: trimmedVersion,
        releaseNotes: releaseNotes.trim() || DEFAULT_APK_RELEASE_NOTES,
        storagePath: liveRelease?.storagePath || APK_STORAGE_PATH,
        source: liveRelease?.source,
      });

      isDirtyRef.current = false;
      setVersion(saved.version);
      setReleaseNotes(saved.releaseNotes);
      setBackupUrl(saved.backupUrl || '');

      const msg = `Published release ${saved.version} live to Landing Page.`;
      setFeedback({ type: 'success', text: msg });
      onShowToast?.(msg);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update release metadata.';
      setFeedback({ type: 'error', text: msg });
      onShowToast?.(msg);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteRelease = async () => {
    if (uploading || deleting) return;
    setDeleting(true);
    setFeedback(null);
    try {
      await deleteLatestApkRelease();
      isDirtyRef.current = false;
      setConfirmDelete(false);
      setDownloadUrl('');
      setBackupUrl('');
      setFileName(DEFAULT_APK_RELEASE.fileName);
      setFileSize(DEFAULT_APK_RELEASE.fileSize);
      setFileSizeBytes(0);
      setVersion(DEFAULT_APK_RELEASE.version);
      setReleaseNotes(DEFAULT_APK_RELEASE_NOTES);
      const msg = 'Deleted hosted APK binary & cleared release metadata.';
      setFeedback({ type: 'success', text: msg });
      onShowToast?.(msg);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete APK release.';
      setFeedback({ type: 'error', text: msg });
      onShowToast?.(msg);
    } finally {
      setDeleting(false);
    }
  };

  const activeEffectiveUrl =
    isSafeApkDownloadUrl(liveRelease?.downloadUrl) ||
    isSafeApkDownloadUrl(liveRelease?.relativeDownloadUrl) ||
    isSafeHttpsUrl(liveRelease?.backupUrl);

  return (
    <div className="space-y-4">
      {!liveAdminVerified && (
        <AdminFirebaseReauthBanner
          onVerified={() => setLiveAdminVerified(true)}
        />
      )}

      {/* Live Published Status Card */}
      <div className="p-3.5 sm:p-4 rounded-2xl bg-white/[0.04] border border-white/15 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#ff1744]/25 to-[#9333ea]/25 border border-white/15 flex items-center justify-center shrink-0">
            <FileArchive className="w-5 h-5 text-cyan-300" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-black text-white">
                {releaseExists ? `${liveRelease?.version || version} Live Release` : 'No Hosted APK Uploaded Yet'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border ${
                  activeEffectiveUrl
                    ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                    : 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                }`}
              >
                {activeEffectiveUrl ? 'DIRECT APK ACTIVE' : 'NO APK YET'}
              </span>
            </div>
            <p className="text-[11px] font-mono text-neutral-300 truncate">
              {liveRelease?.fileName || fileName} · {liveRelease?.fileSize || fileSize} ·{' '}
              {liveRelease?.updatedAt ? `Updated ${formatReleaseDate(liveRelease.updatedAt)}` : 'Not published yet'}
            </p>
          </div>
        </div>

        {activeEffectiveUrl && (
          <button
            type="button"
            onClick={async () => {
              const lower = activeEffectiveUrl.toLowerCase();
              const isPortalLink =
                lower.includes('page=download') ||
                lower.endsWith('/download') ||
                lower.includes('/download?') ||
                lower.includes('#download');
              if (isPortalLink) {
                try {
                  window.history.pushState(null, '', '/?page=download');
                } catch {
                  // ignore
                }
                window.dispatchEvent(new CustomEvent('anivora-open-download-portal'));
                return;
              }
              const result = await startSafeApkDownload(
                activeEffectiveUrl,
                liveRelease?.fileName || fileName || 'AniVora-latest.apk'
              );
              if (result.started) {
                onShowToast?.(
                  `Testing direct APK download (${liveRelease?.fileName || fileName || 'AniVora-latest.apk'})...`
                );
              } else {
                setFeedback({
                  type: 'error',
                  text: result.reason || 'Download link verification failed.',
                });
              }
            }}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-xs font-bold text-cyan-200 flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition"
          >
            <span>Test Link</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Inline Success / Error Feedback Banner */}
      {feedback && (
        <div
          className={`p-3 rounded-2xl text-xs font-semibold flex items-start gap-2.5 border ${
            feedback.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
              : 'bg-rose-500/15 border-rose-400/40 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          <span className="leading-relaxed flex-1">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-neutral-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Drag & Drop + Mobile File Picker APK Uploader */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = e.dataTransfer?.files?.[0];
          void handleSelectedFile(dropped);
        }}
        className={`relative rounded-2xl border-2 border-dashed p-5 text-center transition-all ${
          dragActive
            ? 'border-cyan-400 bg-cyan-500/15 shadow-[0_0_25px_rgba(6,182,212,0.25)]'
            : 'border-white/20 bg-white/[0.03] hover:border-purple-400/60'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".apk,application/vnd.android.package-archive"
          className="hidden"
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            void handleSelectedFile(chosen);
          }}
        />

        {uploading ? (
          <div className="space-y-3 py-1">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-cyan-300 font-bold flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" />
                Publishing APK build...
              </span>
              <span className="text-white font-black tabular-nums">{uploadProgress}%</span>
            </div>

            <div className="w-full h-3 rounded-full bg-black/60 border border-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#ff1744] via-[#a855f7] to-[#06b6d4] transition-all duration-200"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-[11px] font-mono text-neutral-300 tabular-nums">
              <span>
                {formatFileSizeMb(transferredBytes)} / {formatFileSizeMb(totalBytes)}
              </span>
              <button
                type="button"
                onClick={handleCancelUpload}
                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 text-rose-200 font-sans font-bold text-[11px] cursor-pointer"
              >
                Cancel Upload
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-gradient-to-br from-[#ff1744]/20 via-[#9333ea]/25 to-[#06b6d4]/20 border border-white/15 flex items-center justify-center">
              <CloudUpload className="w-6 h-6 text-cyan-300" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-black text-white">
                Upload Official Android APK (.apk)
              </p>
              <p className="text-xs text-neutral-400 max-w-md mx-auto">
                Drag &amp; drop your <span className="text-neutral-200 font-mono">.apk</span> package here or select it directly to publish live to the Landing Page Download button, version badge &amp; package size.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[42px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#ff1744] via-[#e50914] to-[#9333ea] hover:brightness-110 text-white text-xs font-black flex items-center gap-2 shadow-[0_0_24px_rgba(229,9,20,0.4)] cursor-pointer transition"
              >
                <Upload className="w-4 h-4" />
                <span>{downloadUrl ? 'Replace .apk File' : 'Select .apk File'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Release Metadata Form */}
      <form onSubmit={handleSaveMetadata} className="space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-neutral-300 mb-1">
              Version Number
            </label>
            <input
              type="text"
              maxLength={40}
              value={version}
              onChange={(e) => {
                isDirtyRef.current = true;
                setVersion(e.target.value);
              }}
              placeholder="v3.0"
              required
              className="w-full min-h-[42px] bg-[#0e101c] border border-white/15 rounded-xl px-3.5 py-2 text-xs font-mono font-bold text-white focus:border-cyan-400 outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-neutral-300 mb-1">
              Detected File Size &amp; Name
            </label>
            <div className="min-h-[42px] bg-[#0a0c15] border border-white/10 rounded-xl px-3.5 py-2 text-xs font-mono text-neutral-300 flex items-center justify-between gap-2">
              <span className="truncate">{fileName}</span>
              <span className="text-cyan-300 font-black shrink-0">{fileSize}</span>
            </div>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-bold text-neutral-300 mb-1 flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5 text-cyan-400" />
            <span>Backup External APK URL (Optional Override / Mirror)</span>
          </label>
          <input
            type="url"
            maxLength={2000}
            value={backupUrl}
            onChange={(e) => {
              isDirtyRef.current = true;
              setBackupUrl(e.target.value);
            }}
            placeholder="https://github.com/.../AniVora-v3.0.apk"
            className="w-full min-h-[42px] bg-[#0e101c] border border-white/15 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:border-cyan-400 outline-none"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-neutral-300 mb-1">
            Release Notes / What&apos;s New
          </label>
          <textarea
            rows={4}
            maxLength={4000}
            value={releaseNotes}
            onChange={(e) => {
              isDirtyRef.current = true;
              setReleaseNotes(e.target.value);
            }}
            placeholder={DEFAULT_APK_RELEASE_NOTES}
            className="w-full bg-[#0e101c] border border-white/15 rounded-xl px-3.5 py-2.5 text-xs text-white focus:border-cyan-400 outline-none leading-relaxed"
          />
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-white/10">
          {/* Delete / Replace APK Action */}
          {confirmDelete ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={deleting || uploading}
                onClick={() => void handleDeleteRelease()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Confirm Delete APK</span>
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="min-h-[40px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-neutral-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={uploading || deleting || (!releaseExists && !downloadUrl)}
              onClick={() => setConfirmDelete(true)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete / Clear APK</span>
            </button>
          )}

          <button
            type="submit"
            disabled={uploading || savingMeta}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:brightness-110 text-black text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shadow-[0_0_24px_rgba(6,182,212,0.3)] transition"
          >
            {savingMeta ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{savingMeta ? 'Publishing...' : 'Publish Release Metadata'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

interface ApkReleaseAdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  onShowToast?: (msg: string) => void;
}

export const ApkReleaseAdminModal: React.FC<ApkReleaseAdminModalProps> = ({
  isOpen,
  onClose,
  onShowToast,
}) => {
  const [user, setUser] = useState<FirebaseUser | null>(() => auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (current) => {
      setUser(current);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  if (!isOpen) return null;

  const isAuthorizedMasterAdmin = isMasterAdminUser(user);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      try {
        sessionStorage.setItem(OPEN_ADMIN_AFTER_REDIRECT_KEY, '1');
      } catch {
        // ignore storage errors
      }
      const cred = await signInWithGoogleSmart();
      const signedUser = cred?.user || auth.currentUser;
      if (!isMasterAdminUser(signedUser)) {
        setAuthError(
          `Signed in as ${signedUser?.email || signedUser?.uid || 'another account'}, which does not match Master Admin (${MASTER_ADMIN_EMAIL}).`
        );
      } else if (signedUser) {
        persistVerifiedAdminSession({
          email: signedUser.email || MASTER_ADMIN_EMAIL,
          uid: signedUser.uid,
          displayName: signedUser.displayName,
        });
      }
    } catch (err: unknown) {
      if (String((err as { code?: unknown })?.code || '') === 'auth/redirect-initiated') {
        return;
      }
      if (isMasterAdminUser(auth.currentUser)) {
        return;
      }
      setAuthError(formatGoogleSignInError(err, isCapacitorNativePlatform(), 'admin'));
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out error
    }
  };

  return (
    <div
      className="fixed inset-0 z-[230] bg-black/82 flex items-center justify-center p-3 sm:p-5 overflow-y-auto ios-modal-enter"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#070811]/94 backdrop-blur-[20px] border border-white/20 rounded-3xl p-5 sm:p-6 shadow-[0_0_60px_rgba(147,51,234,0.28),0_0_30px_rgba(229,9,20,0.18)] text-white space-y-5 my-auto max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-white/10">
          <div className="flex items-center gap-3 min-w-0">
            <AniVoraEmblem size="sm" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-white tracking-tight flex items-center gap-2">
                <span>AniVora APK Release Manager</span>
                <span className="px-2 py-0.5 rounded-md bg-purple-500/20 border border-purple-400/40 text-[10px] font-mono text-purple-200">
                  ADMIN
                </span>
              </h3>
              <p className="text-[11px] text-neutral-400 font-mono truncate">
                {isAuthorizedMasterAdmin
                  ? `Verified Master Admin · ${user?.email || MASTER_ADMIN_EMAIL}`
                  : 'Protected by Firebase Auth · Master Admin Only'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {user && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title="Sign out admin session"
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-[11px] font-bold text-neutral-300 hover:text-white flex items-center gap-1.5 cursor-pointer transition"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Admin Panel"
              className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-neutral-300 hover:text-white cursor-pointer transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Auth Gate or Release Manager */}
        {!authReady ? (
          <div className="py-10 flex flex-col items-center justify-center gap-3 text-xs text-neutral-300">
            <RefreshCw className="w-6 h-6 text-purple-400 animate-spin" />
            <span>Checking Firebase Authentication...</span>
          </div>
        ) : isAuthorizedMasterAdmin ? (
          <ApkReleaseManagerPanel onShowToast={onShowToast} />
        ) : user ? (
          <div className="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/35 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center">
              <ShieldAlert className="w-6 h-6 text-rose-400" />
            </div>
            <div className="space-y-1">
              <h4 className="text-base font-black text-white">Access Denied</h4>
              <p className="text-xs text-neutral-300 max-w-md mx-auto leading-relaxed">
                Signed in as <span className="font-mono text-white">{user.email || user.uid}</span>. Uploading or editing official AniVora APK releases is strictly restricted to Master Admin (<span className="font-mono text-cyan-300">{MASTER_ADMIN_EMAIL}</span>).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="min-h-[42px] px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-black text-white inline-flex items-center gap-2 cursor-pointer transition"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out &amp; Switch Account</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="p-6 rounded-2xl bg-white/[0.03] border border-white/15 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-purple-500/20 border border-purple-400/40 flex items-center justify-center">
                <Lock className="w-6 h-6 text-purple-300" />
              </div>
              <div className="space-y-1.5">
                <h4 className="text-base font-black text-white">Master Admin Authentication</h4>
                <p className="text-xs text-neutral-300 max-w-md mx-auto leading-relaxed">
                  Sign in with your authorized Master Admin account (<span className="font-mono text-cyan-300">{MASTER_ADMIN_EMAIL}</span>) to upload `.apk` builds and manage live release notes.
                </p>
              </div>

              <button
                type="button"
                disabled={signingIn}
                onClick={() => void handleGoogleSignIn()}
                className="min-h-[46px] px-6 py-3 rounded-2xl bg-gradient-to-r from-[#ff1744] via-[#e50914] to-[#9333ea] hover:brightness-110 text-white text-xs sm:text-sm font-black inline-flex items-center gap-2.5 shadow-[0_0_28px_rgba(229,9,20,0.45)] cursor-pointer disabled:opacity-60 transition"
              >
                {signingIn ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>{signingIn ? 'Verifying Google Session...' : 'Sign In as Master Admin'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
