import React, { useState } from 'react';
import {
  BookOpen,
  Inbox,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  RotateCcw,
  Sun,
  Ticket as TicketIcon,
  Users,
  X,
} from 'lucide-react';
import { AppView, User } from '../types/domain';
import { CampusLogoMark } from './BrandAssets';

interface TopNavProps {
  currentUser: User;
  isBootstrappedAdmin: boolean;
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onResetBackend?: () => Promise<void>;
  onSignOut: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  openInboxCount: number;
}

export const TopNav: React.FC<TopNavProps> = ({
  currentUser,
  isBootstrappedAdmin,
  activeView,
  onNavigate,
  onResetBackend,
  onSignOut,
  darkMode,
  onToggleDarkMode,
  openInboxCount,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const isStaff = currentUser.roles.staff;

  const navItems: {
    id: AppView;
    label: string;
    icon: React.ReactNode;
    visible: boolean;
    count?: number;
  }[] = [
    {
      id: 'chat',
      label: 'Chat',
      icon: <MessageSquare className="w-4 h-4" aria-hidden="true" />,
      visible: !isStaff,
    },
    {
      id: 'staff-inbox',
      label: 'Staff Inbox',
      icon: <Inbox className="w-4 h-4" aria-hidden="true" />,
      visible: isStaff,
      count: openInboxCount,
    },
    {
      id: 'faq-library',
      label: 'FAQ Library',
      icon: <BookOpen className="w-4 h-4" aria-hidden="true" />,
      visible: true,
    },
    {
      id: 'my-tickets',
      label: 'My Tickets',
      icon: <TicketIcon className="w-4 h-4" aria-hidden="true" />,
      visible: !isStaff,
    },
  ];

  const visibleNavItems = navItems.filter((item) => item.visible);

  const handleNavClick = (view: AppView) => {
    onNavigate(view);
    setMobileMenuOpen(false);
  };

  return (
    <header className="sticky top-0 z-30 bg-white/90 dark:bg-[#111827]/90 backdrop-blur-md border-b border-[#DCE2EC] dark:border-[#243047]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Brand Crest + Single-line Wordmark */}
        <button
          type="button"
          onClick={() => handleNavClick(isStaff ? 'staff-inbox' : 'chat')}
          className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-[#172033] dark:text-[#F1F5F9] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2457C5] rounded-md"
        >
          <CampusLogoMark className="w-7 h-7 shrink-0" />
          <span>Campus Support</span>
        </button>

        {/* Zone 2: Role-Specific Primary Navigation Links (Desktop) */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6">
          {visibleNavItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`relative inline-flex items-center gap-2 py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#2457C5] rounded ${
                  active
                    ? 'text-[#2457C5] dark:text-[#6094FF]'
                    : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold text-[#A85D00] dark:text-[#E08A1E]">
                    ({item.count})
                  </span>
                )}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#2457C5] dark:bg-[#6094FF] rounded-full"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Theme Toggle + Account / Sign Out */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-w-[44px] min-h-[44px] md:min-w-[38px] md:min-h-[38px] inline-flex items-center justify-center rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9] hover:border-[#2457C5]/40 transition-colors focus-visible:outline-2 focus-visible:outline-[#2457C5]"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setAccountMenuOpen((prev) => !prev)}
              aria-expanded={accountMenuOpen}
              aria-haspopup="menu"
              className="min-h-[44px] md:min-h-[38px] px-3 py-1.5 inline-flex items-center gap-2 rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-sm font-medium text-[#172033] dark:text-[#F1F5F9] hover:border-[#2457C5]/50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#2457C5]"
            >
              <Users className="w-4 h-4 text-[#2457C5] dark:text-[#6094FF] shrink-0" aria-hidden="true" />
              <span className="max-w-[110px] sm:max-w-[160px] truncate">{currentUser.display_name}</span>
            </button>

            {accountMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setAccountMenuOpen(false)}
                  aria-hidden="true"
                />
                <div
                  role="menu"
                  aria-label="Account menu"
                  className="absolute right-0 mt-2 w-72 rounded-xl bg-white dark:bg-[#111827] border border-[#DCE2EC] dark:border-[#243047] shadow-lg z-50 p-2"
                >
                  <div className="px-3 py-2 border-b border-[#DCE2EC] dark:border-[#243047]">
                    <p className="text-sm font-semibold text-[#172033] dark:text-[#F1F5F9] truncate">
                      {currentUser.display_name}
                    </p>
                    <p className="text-xs font-medium text-[#2457C5] dark:text-[#6094FF] mt-0.5">
                      {isStaff ? 'Help Desk Staff' : 'Campus Users'}
                    </p>
                    <p className="text-xs text-[#5B6475] dark:text-[#94A3B8] truncate">
                      {currentUser.email}
                    </p>
                  </div>

                  <div className="py-1.5 space-y-1">
                    {isBootstrappedAdmin && onResetBackend && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyAction}
                        onClick={async () => {
                          setBusyAction(true);
                          await onResetBackend();
                          setBusyAction(false);
                          setAccountMenuOpen(false);
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-[#172033] dark:text-[#F1F5F9] hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B] transition-colors inline-flex items-center gap-2 disabled:opacity-60"
                      >
                        <RotateCcw className="w-4 h-4 text-[#A85D00] dark:text-[#E08A1E]" aria-hidden="true" />
                        <span>{busyAction ? 'Resetting backend...' : 'Reset backend data'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onSignOut();
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-[#B42332] dark:text-[#E54857] hover:bg-[#B42332]/10 transition-colors inline-flex items-center gap-2"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" />
                      <span>Sign out (switch role)</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            className="md:hidden min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-lg border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-[#172033] dark:text-[#F1F5F9]"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden border-t border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#111827] px-4 py-3 space-y-1"
        >
          {visibleNavItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium flex items-center justify-between transition-colors ${
                  active
                    ? 'bg-[#EAF1FF] dark:bg-[#172542] text-[#2457C5] dark:text-[#6094FF]'
                    : 'text-[#172033] dark:text-[#F1F5F9] hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono-tabular text-xs font-semibold text-[#A85D00] dark:text-[#E08A1E]">
                    {item.count} open
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
};
