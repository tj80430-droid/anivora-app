import React, { useState } from 'react';
import { X, Send, CheckCircle2, AlertCircle } from 'lucide-react';
import { saveSupportTicket } from '../services/firestoreService';
import { Anime, UserProfile, SupportTicket } from '../types';
import { useI18n } from '../i18n/I18nContext';

export type NavTabType = 'home' | 'search' | 'hub' | 'watchlist' | 'profile';

interface SupportTicketModalProps {
  user: UserProfile;
  onClose: () => void;
  animeList?: Anime[];
  onSelectAnime?: (anime: Anime) => void;
  onNavigateTab?: (tab: NavTabType) => void;
}

const FIXED_SYSTEM_REPLY = 'Your request is submitted';

export const SupportTicketModal: React.FC<SupportTicketModalProps> = ({
  user,
  onClose,
}) => {
  const { t } = useI18n();
  const [issueText, setIssueText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedReport, setSubmittedReport] = useState<{
    message: string;
    timestamp: string;
  } | null>(null);

  const handleSubmitIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanText = issueText.trim();
    if (!cleanText || submitting || submittedReport) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const ticket: SupportTicket = {
        id: `ticket_${Date.now()}_${user.uid}`,
        userId: user.uid,
        userEmail: user.email,
        message: cleanText.slice(0, 3900),
        aiReply: FIXED_SYSTEM_REPLY,
        status: 'open',
        createdAt: new Date().toISOString(),
      };
      await saveSupportTicket(ticket);

      setSubmittedReport({
        message: cleanText,
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      });
      setIssueText('');
    } catch {
      setErrorMsg('Unable to submit your request right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('support.title')}
      onClick={onClose}
      className="fixed inset-0 z-[230] flex items-center justify-center p-4 bg-black/78 ios-modal-enter"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-[#121318]/92 backdrop-blur-[20px] border border-white/15 rounded-3xl flex flex-col shadow-[0_24px_60px_rgba(0,0,0,0.85)] overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-3 bg-[#16171d]/90">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-white/[0.08] border border-white/15 flex items-center justify-center text-white shrink-0">
              <AlertCircle className="w-5 h-5 text-[#E50914]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white truncate">
                {t('support.title')}
              </h3>
              <p className="text-[11px] text-neutral-400 truncate">
                {t('support.subtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-10 h-10 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 flex items-center justify-center text-neutral-300 hover:text-white transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {!submittedReport ? (
          <form onSubmit={(e) => void handleSubmitIssue(e)} className="p-4 space-y-4">
            <p className="text-xs text-neutral-300 leading-relaxed">
              Facing a problem or playback issue in AniVora? Describe your issue below and submit it to our team.
            </p>

            <textarea
              value={issueText}
              onChange={(e) => setIssueText(e.target.value)}
              placeholder={t('support.inputPlaceholder')}
              rows={4}
              maxLength={2000}
              className="w-full bg-[#1C1C22] border border-white/12 focus:border-[#E50914]/70 rounded-2xl px-3.5 py-3 text-sm text-white placeholder-neutral-500 outline-none resize-none transition"
            />

            {errorMsg && (
              <p className="text-xs text-red-400 font-medium">{errorMsg}</p>
            )}

            <button
              type="submit"
              disabled={submitting || !issueText.trim()}
              className="w-full min-h-[44px] py-2.5 px-4 rounded-2xl iphone-glass-btn-red text-white text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer ios-spring-press"
            >
              <Send className="w-4 h-4" />
              <span>{submitting ? t('support.loggingTicket') : 'Submit Issue'}</span>
            </button>
          </form>
        ) : (
          <div className="p-4 space-y-4">
            <div className="space-y-3">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 bg-[#E50914] text-white text-xs font-medium leading-relaxed shadow-md">
                  <p className="whitespace-pre-wrap">{submittedReport.message}</p>
                </div>
              </div>

              <div className="flex justify-start">
                <div className="max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 bg-[#1C1C22] border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2 shadow-md">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{FIXED_SYSTEM_REPLY}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[44px] py-2.5 px-4 rounded-2xl iphone-glass-btn text-white text-xs font-bold cursor-pointer ios-spring-press"
            >
              {t('common.close')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
