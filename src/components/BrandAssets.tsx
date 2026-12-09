import React, { useState } from 'react';
import {
  BookOpen,
  Building2,
  Car,
  Compass,
  Dumbbell,
  GraduationCap,
  HeartPulse,
  HelpCircle,
  IdCard,
  Wifi,
} from 'lucide-react';

export const CAMPUS_IMAGES = {
  welcomeBanner: '/src/assets/images/campus_welcome_banner_1796798168998.jpg',
  assistantEmblem: '/src/assets/images/campus_assistant_emblem_1796798168999.jpg',
  libraryCard: '/src/assets/images/library_services_card_1796798170465.jpg',
  staffDesk: '/src/assets/images/staff_support_desk_1796798169780.jpg',
} as const;

interface CampusLogoMarkProps {
  className?: string;
}

export const CampusLogoMark: React.FC<CampusLogoMarkProps> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="crestGrad" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#2457C5" />
        <stop offset="100%" stopColor="#16856B" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="36" height="36" rx="11" fill="url(#crestGrad)" />
    <path
      d="M11 13.5C11 12.1193 12.1193 11 13.5 11H19.5V28.5H13.5C12.1193 28.5 11 27.3807 11 26V13.5Z"
      fill="white"
      fillOpacity="0.92"
    />
    <path
      d="M29 13.5C29 12.1193 27.8807 11 26.5 11H20.5V28.5H26.5C27.8807 28.5 29 27.3807 29 26V13.5Z"
      fill="white"
      fillOpacity="0.72"
    />
    <circle cx="29.5" cy="10.5" r="4.5" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="1.5" />
  </svg>
);

interface CategorySymbolProps {
  category: string;
  size?: 'sm' | 'md';
}

export const CategorySymbol: React.FC<CategorySymbolProps> = ({ category, size = 'md' }) => {
  const lower = category.toLowerCase();
  const boxClass = size === 'sm' ? 'w-7 h-7 rounded-lg' : 'w-9 h-9 rounded-xl';
  const iconClass = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4.5 h-4.5';

  if (lower.includes('it') || lower.includes('lab') || lower.includes('wi-fi')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#2457C5]/12 text-[#2457C5] dark:bg-[#3B6FE0]/20 dark:text-[#6094FF] shrink-0`}
      >
        <Wifi className={iconClass} />
      </span>
    );
  }
  if (lower.includes('library')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#16856B]/12 text-[#16856B] dark:bg-[#22A788]/20 dark:text-[#22A788] shrink-0`}
      >
        <BookOpen className={iconClass} />
      </span>
    );
  }
  if (lower.includes('wellbeing') || lower.includes('health')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#B42332]/12 text-[#B42332] dark:bg-[#E54857]/20 dark:text-[#E54857] shrink-0`}
      >
        <HeartPulse className={iconClass} />
      </span>
    );
  }
  if (lower.includes('academic')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#2457C5]/12 text-[#2457C5] dark:bg-[#3B6FE0]/20 dark:text-[#6094FF] shrink-0`}
      >
        <GraduationCap className={iconClass} />
      </span>
    );
  }
  if (lower.includes('life') || lower.includes('sport')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#A85D00]/12 text-[#A85D00] dark:bg-[#E08A1E]/20 dark:text-[#E08A1E] shrink-0`}
      >
        <Dumbbell className={iconClass} />
      </span>
    );
  }
  if (lower.includes('transport') || lower.includes('parking')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#A85D00]/12 text-[#A85D00] dark:bg-[#E08A1E]/20 dark:text-[#E08A1E] shrink-0`}
      >
        <Car className={iconClass} />
      </span>
    );
  }
  if (lower.includes('student')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#16856B]/12 text-[#16856B] dark:bg-[#22A788]/20 dark:text-[#22A788] shrink-0`}
      >
        <IdCard className={iconClass} />
      </span>
    );
  }
  if (lower.includes('general') || lower.includes('facilit')) {
    return (
      <span
        aria-hidden="true"
        className={`${boxClass} inline-flex items-center justify-center bg-[#2457C5]/12 text-[#2457C5] dark:bg-[#3B6FE0]/20 dark:text-[#6094FF] shrink-0`}
      >
        <Building2 className={iconClass} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${boxClass} inline-flex items-center justify-center bg-[#5B6475]/12 text-[#5B6475] dark:bg-[#94A3B8]/20 dark:text-[#94A3B8] shrink-0`}
    >
      <Compass className={iconClass} />
    </span>
  );
};

interface IllustratedImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
}

export const IllustratedImage: React.FC<IllustratedImageProps> = ({
  src,
  alt,
  className = '',
  fallbackTitle = 'Campus Support',
}) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#2457C5] via-[#1D4295] to-[#16856B] text-white p-4 ${className}`}
      >
        <HelpCircle className="w-7 h-7 opacity-90" aria-hidden="true" />
        <span className="font-display text-xs font-semibold tracking-tight opacity-95">
          {fallbackTitle}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};
