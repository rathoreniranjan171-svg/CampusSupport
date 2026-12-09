import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected application error occurred.',
    };
  }

  override componentDidCatch(error: Error): void {
    console.error('Application ErrorBoundary caught:', error);
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      let friendlyText = 'Something went wrong while loading this workspace. Please retry.';
      try {
        const parsed = JSON.parse(this.state.message) as { operationType?: string; error?: string };
        if (parsed?.error?.includes('Missing or insufficient permissions')) {
          friendlyText = 'Permission denied while accessing requested data.';
        }
      } catch {
        // plain error message
      }

      return (
        <div className="min-h-screen campus-atmosphere flex items-center justify-center p-6 text-[#172033] dark:text-[#F1F5F9]">
          <div className="max-w-md w-full glass-panel rounded-2xl p-6 text-center space-y-4">
            <AlertTriangle className="w-10 h-10 text-[#B42332] dark:text-[#E54857] mx-auto" />
            <h1 className="font-display text-lg font-bold">Unable to continue</h1>
            <p className="text-sm text-[#5B6475] dark:text-[#94A3B8]">{friendlyText}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-sm font-semibold inline-flex items-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Reload workspace</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
