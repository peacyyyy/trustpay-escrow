'use client';

import React from 'react';
import { toSafeExternalUrl } from '@/lib/validators';

export interface SafeUrlBadgeProps {
  url: string | null | undefined;
  allowBlob?: boolean;
  /** Fallback text shown if URL is invalid */
  fallbackText?: string;
  /** CSS class for the wrapper */
  className?: string;
  /** Show as inline warning or block element */
  variant?: 'inline' | 'block';
}

/**
 * Renders either a safe clickable link or a warning badge for unsafe URLs.
 * Validates URLs through toSafeExternalUrl and displays appropriate UI.
 */
export function SafeUrlBadge({
  url,
  allowBlob = false,
  fallbackText = 'Invalid URL',
  className = '',
  variant = 'inline',
}: SafeUrlBadgeProps) {
  const safeUrl = toSafeExternalUrl(url, { allowBlob });

  if (!safeUrl) {
    // Invalid or dangerous URL - show warning badge
    if (variant === 'block') {
      return (
        <div className={`flex items-center gap-2 p-3 rounded-lg bg-red-950/40 border border-red-700/50 ${className}`}>
          <span className="text-red-400 text-sm font-semibold flex items-center gap-2">
            <span aria-hidden="true">⚠️</span>
            {fallbackText}
          </span>
          {url && (
            <span className="text-xs text-red-300/70 font-mono break-all">{url.substring(0, 50)}...</span>
          )}
        </div>
      );
    }

    return (
      <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-950/50 border border-red-700/40 text-xs font-semibold text-red-400 ${className}`}>
        <span aria-hidden="true">⚠️</span>
        <span>{fallbackText}</span>
      </span>
    );
  }

  // Safe URL - show as clickable link
  if (variant === 'block') {
    return (
      <a
        href={safeUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-2 p-3 rounded-lg bg-indigo-950/40 border border-indigo-700/50 text-indigo-400 hover:text-indigo-300 hover:bg-indigo-950/60 transition-colors ${className}`}
        title={safeUrl}
      >
        <span aria-hidden="true">🔗</span>
        <span className="font-mono text-sm truncate">{safeUrl}</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }

  return (
    <a
      href={safeUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 font-medium underline truncate ${className}`}
      title={safeUrl}
    >
      <span className="truncate">{safeUrl}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}

export default SafeUrlBadge;
