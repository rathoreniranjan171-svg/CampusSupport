import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  Headphones,
  KeyRound,
  Loader2,
  Moon,
  ShieldCheck,
  Sun,
  UserRound,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { auth, googleProvider } from '../lib/firebase';
import { clearDemoSession, clearGoogleSession } from '../lib/apiClient';
import { LoginRole } from '../types/domain';
import { CAMPUS_IMAGES, CampusLogoMark, IllustratedImage } from './BrandAssets';

export const LOGIN_ROLE_STORAGE_KEY = 'campus_support_login_role';

const DEMO_CREDENTIAL_CARDS = [
  {
    role: 'user' as LoginRole,
    title: 'Campus User Demo',
    roleLabel: 'Campus Users',
    email: 'campus.user@campus.demo',
    password: 'CampusUser#2026',
    summary: 'Chat, FAQ Library, and My Tickets only',
  },
  {
    role: 'staff' as LoginRole,
    title: 'Help Desk Staff Demo',
    roleLabel: 'Help Desk Staff',
    email: 'helpdesk.staff@campus.demo',
    password: 'StaffDesk#2026',
    summary: 'Staff Inbox and FAQ Library (Upload & Publish)',
  },
];

interface SignInViewProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  sessionExpiredNotice?: boolean;
  authError?: string | null;
  hasFirebaseSession?: boolean;
  onRetryWorkspace?: (selectedRole: LoginRole) => Promise<void> | void;
  onDemoLogin: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
}

export const SignInView: React.FC<SignInViewProps> = ({
  darkMode,
  onToggleDarkMode,
  sessionExpiredNotice = false,
  authError = null,
  hasFirebaseSession = false,
  onRetryWorkspace,
  onDemoLogin,
}) => {
  const [selectedRole, setSelectedRole] = useState<LoginRole | null>(() => {
    if (typeof window === 'undefined') return null;
    const saved = sessionStorage.getItem(LOGIN_ROLE_STORAGE_KEY);
    return saved === 'user' || saved === 'staff' ? saved : null;
  });
  const [signingIn, setSigningIn] = useState(false);
  const [demoSigningIn, setDemoSigningIn] = useState<string | null>(null);
  const [demoEmail, setDemoEmail] = useState('');
  const [demoPassword, setDemoPassword] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [showNewTabHelp, setShowNewTabHelp] = useState(false);
  const [isEmbeddedFrame, setIsEmbeddedFrame] = useState(false);

  useEffect(() => {
    try {
      setIsEmbeddedFrame(window.self !== window.top);
    } catch {
      setIsEmbeddedFrame(true);
    }
  }, []);

  const currentUrl = typeof window !== 'undefined' ? window.location.href : '/';
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';

  const handleSelectRole = (role: LoginRole) => {
    setSelectedRole(role);
    setLocalError(null);
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(LOGIN_ROLE_STORAGE_KEY, role);
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleDemoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (demoSigningIn || signingIn) return;
    if (!demoEmail.trim() || !demoPassword) {
      setLocalError('Please enter both demo email and password, or click a quick demo login button.');
      return;
    }
    setLocalError(null);
    setDemoSigningIn('form');
    const result = await onDemoLogin(demoEmail.trim(), demoPassword);
    setDemoSigningIn(null);
    if (!result.ok && result.error) {
      setLocalError(result.error);
    }
  };

  const handleQuickDemoLogin = async (
    role: LoginRole,
    email: string,
    password: string
  ) => {
    if (demoSigningIn || signingIn) return;
    handleSelectRole(role);
    setDemoEmail(email);
    setDemoPassword(password);
    setLocalError(null);
    setDemoSigningIn(role);
    const result = await onDemoLogin(email, password);
    setDemoSigningIn(null);
    if (!result.ok && result.error) {
      setLocalError(result.error);
    }
  };

  const handleGoogleSignIn = async () => {
    if (signingIn || demoSigningIn) return;
    if (!selectedRole) {
      setLocalError('Please choose a role (Campus Users or Help Desk Staff) before signing in.');
      return;
    }
    clearDemoSession();
    clearGoogleSession();
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(LOGIN_ROLE_STORAGE_KEY, selectedRole);
    }
    setSigningIn(true);
    setLocalError(null);
    const previousUid = auth.currentUser?.uid ?? null;
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      if (previousUid && credential.user?.uid === previousUid && onRetryWorkspace) {
        await onRetryWorkspace(selectedRole);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setLocalError(
          'Sign-in pop-up closed before completing. You can also sign in right away using the Demo Credentials panel.'
        );
        setShowNewTabHelp(true);
      } else if (code === 'auth/popup-blocked') {
        setLocalError(
          'Pop-up was blocked by your browser. Allow pop-ups, open the app in a new tab, or use the Demo Credentials panel.'
        );
        setShowNewTabHelp(true);
      } else if (code === 'auth/unauthorized-domain') {
        setLocalError(
          `This domain (${currentHost || 'current host'}) is not authorized for Google Sign-In in Firebase Authentication. You can use the Demo Credentials panel to explore both workspaces.`
        );
        setShowNewTabHelp(true);
      } else if (
        code === 'auth/operation-not-supported-in-this-environment' ||
        code === 'auth/web-storage-unsupported'
      ) {
        setLocalError(
          'Embedded cookies or storage are restricted in this preview frame. Open in a new tab or use the Demo Credentials panel.'
        );
        setShowNewTabHelp(true);
      } else if (code === 'auth/operation-not-allowed') {
        setLocalError(
          'Google Sign-In is currently disabled in Firebase Authentication for this project.'
        );
      } else if (code === 'auth/network-request-failed') {
        setLocalError(
          'Network error while contacting Google Sign-In. Check your connection and try again.'
        );
      } else {
        setLocalError(
          code
            ? `Could not complete Google Sign-In (${code}). You can open the app in a new tab or use the Demo Credentials panel.`
            : 'Could not complete Google Sign-In. You can open the app in a new tab or use the Demo Credentials panel.'
        );
        setShowNewTabHelp(true);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const displayedError = localError ?? authError;

  return (
    <div className="min-h-screen campus-atmosphere text-[#172033] dark:text-[#F1F5F9] flex flex-col">
      <header className="max-w-[1200px] w-full mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        <div className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <CampusLogoMark className="w-7 h-7" />
          <span className="font-display text-lg font-bold tracking-tight">Campus Support</span>
        </div>
        <button
          type="button"
          onClick={onToggleDarkMode}
          aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white/85 dark:bg-[#111827]/85 text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9] transition-colors"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-8">
        <div className="max-w-[1120px] w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left Column: Welcome Banner + Role Selector + Google Auth Sign-In */}
          <section className="lg:col-span-7 glass-panel rounded-2xl overflow-hidden flex flex-col justify-between">
            <div className="relative h-40 sm:h-44 overflow-hidden">
              <IllustratedImage
                src={CAMPUS_IMAGES.welcomeBanner}
                alt="Illustration of a sunlit university campus courtyard and library pavilion"
                className="w-full h-full object-cover"
                fallbackTitle="Campus Support Hub"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-t from-[#172033]/85 via-[#172033]/35 to-transparent"
              />
              <div className="absolute bottom-4 left-6 right-6 flex items-center gap-3.5">
                <IllustratedImage
                  src={CAMPUS_IMAGES.assistantEmblem}
                  alt="Campus Support shield emblem"
                  className="w-12 h-12 rounded-xl object-cover border border-white/40 shadow-md shrink-0"
                  fallbackTitle="CS"
                />
                <div className="text-white min-w-0">
                  <p className="text-xs font-medium text-white/85">
                    Approved FAQ Assistant & Staff Handoff
                  </p>
                  <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight truncate">
                    Sign in to Campus Support
                  </h1>
                </div>
              </div>
            </div>

            <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between gap-6">
              <div>
                <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] leading-relaxed mb-5">
                  Choose your role to sign in with Google, or use the demo credentials on the right for immediate access.
                </p>

                {/* Two-Role Selection */}
                <fieldset className="mb-5">
                  <legend className="text-xs font-semibold uppercase tracking-wider text-[#5B6475] dark:text-[#94A3B8] mb-2.5">
                    1. Choose your role
                  </legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleSelectRole('user')}
                      aria-pressed={selectedRole === 'user'}
                      className={`text-left p-4 rounded-xl border transition-all flex items-start gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2457C5] ${
                        selectedRole === 'user'
                          ? 'border-[#2457C5] bg-[#EAF1FF] dark:bg-[#172542] ring-2 ring-[#2457C5]/30'
                          : 'border-[#DCE2EC] dark:border-[#243047] bg-white/80 dark:bg-[#0B1120]/80 hover:border-[#2457C5]/50'
                      }`}
                    >
                      <span className="w-9 h-9 rounded-lg bg-[#2457C5]/10 text-[#2457C5] dark:text-[#6094FF] inline-flex items-center justify-center shrink-0">
                        <UserRound className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-sm font-semibold text-[#172033] dark:text-[#F1F5F9]">
                            Campus Users
                          </span>
                          {selectedRole === 'user' && (
                            <CheckCircle2
                              className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="text-xs text-[#5B6475] dark:text-[#94A3B8] mt-1 leading-snug">
                          Chat, FAQ Library, and My Tickets
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleSelectRole('staff')}
                      aria-pressed={selectedRole === 'staff'}
                      className={`text-left p-4 rounded-xl border transition-all flex items-start gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2457C5] ${
                        selectedRole === 'staff'
                          ? 'border-[#16856B] bg-[#16856B]/10 dark:bg-[#16856B]/20 ring-2 ring-[#16856B]/30'
                          : 'border-[#DCE2EC] dark:border-[#243047] bg-white/80 dark:bg-[#0B1120]/80 hover:border-[#16856B]/50'
                      }`}
                    >
                      <span className="w-9 h-9 rounded-lg bg-[#16856B]/10 text-[#16856B] dark:text-[#22A788] inline-flex items-center justify-center shrink-0">
                        <Headphones className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-sm font-semibold text-[#172033] dark:text-[#F1F5F9]">
                            Help Desk Staff
                          </span>
                          {selectedRole === 'staff' && (
                            <CheckCircle2
                              className="w-4 h-4 text-[#16856B] dark:text-[#22A788] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="text-xs text-[#5B6475] dark:text-[#94A3B8] mt-1 leading-snug">
                          Staff Inbox and FAQ Library (Upload & Publish)
                        </p>
                      </div>
                    </button>
                  </div>
                </fieldset>

                {sessionExpiredNotice && (
                  <div
                    role="alert"
                    className="mb-5 rounded-xl border border-[#A85D00]/40 bg-[#A85D00]/10 px-4 py-3 text-sm text-[#A85D00] dark:text-[#E08A1E]"
                  >
                    Your session expired due to inactivity. Please sign in again to continue.
                  </div>
                )}

                {displayedError && (
                  <div
                    role="alert"
                    className="mb-5 rounded-xl border border-[#B42332]/40 bg-[#B42332]/10 px-4 py-3 text-sm text-[#B42332] dark:text-[#E54857]"
                  >
                    {displayedError}
                  </div>
                )}

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={signingIn || Boolean(demoSigningIn)}
                    onClick={handleGoogleSignIn}
                    className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2.5 shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2457C5]"
                  >
                    {signingIn ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>
                      {signingIn
                        ? 'Signing in with Google...'
                        : selectedRole === 'staff'
                        ? 'Continue with Google as Help Desk Staff'
                        : selectedRole === 'user'
                        ? 'Continue with Google as Campus Users'
                        : 'Continue with Google'}
                    </span>
                  </button>

                  {hasFirebaseSession && onRetryWorkspace && selectedRole && (
                    <button
                      type="button"
                      onClick={() => void onRetryWorkspace(selectedRole)}
                      className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-[#2457C5]/40 bg-[#EAF1FF] dark:bg-[#2457C5]/15 text-[#2457C5] dark:text-[#6094FF] text-sm font-semibold hover:bg-[#2457C5]/15 transition-colors"
                    >
                      Continue to workspace as{' '}
                      {selectedRole === 'staff' ? 'Help Desk Staff' : 'Campus Users'}
                    </button>
                  )}

                  {(isEmbeddedFrame || showNewTabHelp) && (
                    <a
                      href={currentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white/80 dark:bg-[#0B1120]/80 hover:border-[#2457C5]/50 text-[#172033] dark:text-[#F1F5F9] text-xs sm:text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
                    >
                      <ExternalLink className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF]" aria-hidden="true" />
                      <span>Pop-up blocked in preview? Open app in a new tab</span>
                    </a>
                  )}
                </div>

                {/* Email / Password Sign-In for Demo Credentials */}
                <form
                  onSubmit={handleDemoSubmit}
                  className="mt-6 pt-5 border-t border-[#DCE2EC] dark:border-[#243047] space-y-3"
                >
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF]" aria-hidden="true" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#5B6475] dark:text-[#94A3B8]">
                      Sign in with Demo Credentials
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="demo-email" className="sr-only">
                        Demo email
                      </label>
                      <input
                        id="demo-email"
                        type="email"
                        value={demoEmail}
                        onChange={(e) => setDemoEmail(e.target.value)}
                        placeholder="Demo email (e.g. campus.user@campus.demo)"
                        className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm text-[#172033] dark:text-[#F1F5F9] focus:outline-none focus:border-[#2457C5]"
                      />
                    </div>
                    <div>
                      <label htmlFor="demo-password" className="sr-only">
                        Demo password
                      </label>
                      <input
                        id="demo-password"
                        type="password"
                        value={demoPassword}
                        onChange={(e) => setDemoPassword(e.target.value)}
                        placeholder="Demo password"
                        className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm text-[#172033] dark:text-[#F1F5F9] focus:outline-none focus:border-[#2457C5]"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={Boolean(demoSigningIn) || signingIn}
                    className="w-full min-h-[42px] px-4 py-2 rounded-lg border border-[#2457C5] text-[#2457C5] dark:text-[#6094FF] hover:bg-[#EAF1FF] dark:hover:bg-[#172542] text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {demoSigningIn === 'form' && (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    )}
                    <span>Sign in with Demo Email & Password</span>
                  </button>
                </form>
              </div>

              <div className="pt-4 border-t border-[#DCE2EC] dark:border-[#243047] flex items-start gap-2.5 text-xs text-[#5B6475] dark:text-[#94A3B8]">
                <ShieldCheck
                  className="w-4 h-4 text-[#16856B] dark:text-[#22A788] shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <p>
                  All sessions, conversation ownership, and role permissions are verified and enforced on the server.
                </p>
              </div>
            </div>
          </section>

          {/* Right Column: Demo Accounts & Two-Role Summary */}
          <section className="lg:col-span-5 glass-panel rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9]">
                  Demo Credentials
                </h2>
                <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mt-1">
                  Use these ready-to-test accounts to explore both interfaces with preloaded campus FAQs.
                </p>
              </div>

              <div className="space-y-3.5">
                {DEMO_CREDENTIAL_CARDS.map((card) => {
                  const isStaffCard = card.role === 'staff';
                  return (
                    <div
                      key={card.role}
                      className="p-4 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white/85 dark:bg-[#0B1120]/85 space-y-3"
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className={`w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0 ${
                            isStaffCard
                              ? 'bg-[#16856B]/10 text-[#16856B] dark:text-[#22A788]'
                              : 'bg-[#2457C5]/10 text-[#2457C5] dark:text-[#6094FF]'
                          }`}
                        >
                          {isStaffCard ? (
                            <Headphones className="w-4 h-4" aria-hidden="true" />
                          ) : (
                            <UserRound className="w-4 h-4" aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-[#172033] dark:text-[#F1F5F9]">
                            {card.title}
                          </p>
                          <p className="text-xs text-[#5B6475] dark:text-[#94A3B8] mt-0.5">
                            {card.summary}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-lg bg-[#F5F7FB] dark:bg-[#162033] px-3 py-2.5 space-y-1.5 text-xs border border-[#DCE2EC]/70 dark:border-[#243047]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#5B6475] dark:text-[#94A3B8]">Email:</span>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <code className="font-mono-tabular font-medium text-[#172033] dark:text-[#F1F5F9] truncate">
                              {card.email}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy(`${card.role}-email`, card.email)}
                              aria-label={`Copy ${card.title} email`}
                              className="text-[#5B6475] hover:text-[#2457C5] p-0.5"
                            >
                              {copiedKey === `${card.role}-email` ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#16856B]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#5B6475] dark:text-[#94A3B8]">Password:</span>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <code className="font-mono-tabular font-medium text-[#172033] dark:text-[#F1F5F9]">
                              {card.password}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy(`${card.role}-pwd`, card.password)}
                              aria-label={`Copy ${card.title} password`}
                              className="text-[#5B6475] hover:text-[#2457C5] p-0.5"
                            >
                              {copiedKey === `${card.role}-pwd` ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#16856B]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={Boolean(demoSigningIn) || signingIn}
                        onClick={() =>
                          void handleQuickDemoLogin(card.role, card.email, card.password)
                        }
                        className={`w-full min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold text-white transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 ${
                          isStaffCard
                            ? 'bg-[#16856B] hover:bg-[#116A55]'
                            : 'bg-[#2457C5] hover:bg-[#1D4295]'
                        }`}
                      >
                        {demoSigningIn === card.role ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {demoSigningIn === card.role
                            ? 'Signing in...'
                            : `Sign in as ${card.roleLabel}`}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-[#DCE2EC] dark:border-[#243047] text-xs text-[#5B6475] dark:text-[#94A3B8]">
              Stored campus FAQs are preloaded and available in both Campus Users and Help Desk Staff workspaces.
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
