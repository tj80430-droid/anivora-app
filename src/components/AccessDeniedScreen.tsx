import React from 'react';
import { ShieldAlert, ArrowLeft, LogOut, KeyRound } from 'lucide-react';
import { auth } from '../firebase';
import { signOut } from 'firebase/auth';
import { clearUserSessionBackup } from '../utils/avatar';

interface AccessDeniedScreenProps {
  reason?: string;
  currentEmail?: string | null;
  setupComplete?: boolean;
  onReturnHome: () => void;
  onOpenOwnerSetup?: () => void;
  onAccountSwitched?: () => void;
}

export const AccessDeniedScreen: React.FC<AccessDeniedScreenProps> = ({
  reason,
  currentEmail,
  setupComplete = true,
  onReturnHome,
  onOpenOwnerSetup,
  onAccountSwitched,
}) => {
  const handleSignOut = async () => {
    try {
      clearUserSessionBackup();
      await signOut(auth);
      onAccountSwitched?.();
    } catch (err) {
      console.warn('Sign-out notice:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] min-h-[100dvh] w-full bg-[#09090b] text-white flex items-center justify-center px-5 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
      <div className="w-full max-w-md bg-[#121216] border border-red-500/30 rounded-3xl p-7 shadow-[0_24px_70px_rgba(0,0,0,0.9)] space-y-6 text-center">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-red-600/15 border border-red-500/35 flex items-center justify-center text-red-400">
          <ShieldAlert className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-black tracking-tight text-white">Access Denied</h1>
          <p className="text-sm text-neutral-300 leading-relaxed">
            {reason ||
              'This route is protected by Master Admin security. Only the single verified app owner can access the AniVora Admin Panel.'}
          </p>
        </div>

        {currentEmail && (
          <div className="py-2.5 px-4 rounded-xl bg-black/50 border border-white/10 text-xs text-neutral-400">
            Signed in as <span className="text-white font-semibold">{currentEmail}</span>
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            onClick={onReturnHome}
            className="w-full min-h-[44px] py-3 px-4 rounded-xl bg-white hover:bg-neutral-200 text-black text-sm font-bold flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Return to Home
          </button>

          {auth.currentUser && (
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full min-h-[44px] py-3 px-4 rounded-xl bg-[#1a1a20] hover:bg-[#23232b] border border-white/10 text-neutral-200 text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <LogOut className="w-4 h-4 text-neutral-400" />
              Switch Account
            </button>
          )}

          {!setupComplete && onOpenOwnerSetup && (
            <button
              type="button"
              onClick={onOpenOwnerSetup}
              className="w-full min-h-[44px] py-3 px-4 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              One-Time Owner Verification Setup
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
