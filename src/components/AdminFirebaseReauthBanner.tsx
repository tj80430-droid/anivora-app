import React from 'react';

interface AdminFirebaseReauthBannerProps {
  compact?: boolean;
  reasonMessage?: string | null;
  onDismiss?: () => void;
  onVerified?: () => void;
  onShowToast?: (msg: string) => void;
}

// Master Admin Cloud Verification Required box is intentionally disabled across all Admin Panel views.
export const AdminFirebaseReauthBanner: React.FC<AdminFirebaseReauthBannerProps> = () => null;

export default AdminFirebaseReauthBanner;
