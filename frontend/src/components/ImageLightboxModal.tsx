'use client';

import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { toSafeExternalUrl } from '@/lib/validators';
import { AnnotatedEvidence, EvidenceAnnotationCanvas } from './EvidenceAnnotationCanvas';

export interface ImageLightboxModalProps {
  imageUrl: string | null;
  imageAlt?: string;
  isPdf?: boolean;
  onClose: () => void;
  /**
   * When provided, an "Annotate & Redact" action appears. The sanitized,
   * flattened PNG is handed to this callback; the original is never modified.
   */
  onAnnotatedExport?: (result: AnnotatedEvidence) => void;
}

export function ImageLightboxModal({
  imageUrl,
  imageAlt = 'Evidence Document Attachment',
  isPdf = false,
  onClose,
  onAnnotatedExport,
}: ImageLightboxModalProps) {
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [annotating, setAnnotating] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  useFocusTrap(dialogRef, {
    isOpen: Boolean(imageUrl),
    onClose,
  });

  if (!imageUrl) return null;

  // Validate URL for safety (allow blob for local previews)
  const safeImageUrl = toSafeExternalUrl(imageUrl, { allowBlob: true });
  if (!safeImageUrl) {
    // Unsafe URL - close the modal and don't render it
    onClose();
    return null;
  }

  const isPdfFile = isPdf || safeImageUrl.toLowerCase().endsWith('.pdf');

  const handleZoomIn = () => setZoomLevel((prev) => Math.min(prev + 0.25, 3.5));
  const handleZoomOut = () => setZoomLevel((prev) => Math.max(prev - 0.25, 0.5));
  const handleResetZoom = () => setZoomLevel(1);

  const modalJsx = (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-[9999] bg-black/92 backdrop-blur-md flex flex-col items-center justify-between p-4 sm:p-6 animate-fadeIn focus:outline-none"
    >
      {/* Top Toolbar */}
      <div className="w-full max-w-5xl flex items-center justify-between z-10 pb-2 border-b border-[#27272a]">
        <div className="flex items-center space-x-2">
          <span
            id={titleId}
            className="text-xs font-bold text-white bg-[#232326] px-3 py-1 rounded-lg border border-[#333338]"
          >
            <span aria-hidden="true">{isPdfFile ? '📄 ' : '📷 '}</span>
            {isPdfFile ? 'PDF Evidence' : 'Image Proof'}: {imageAlt}
          </span>
          <span className="text-xs text-[#a1a1aa] font-mono" aria-live="polite">
            {Math.round(zoomLevel * 100)}%
          </span>
        </div>

        {/* Action Controls */}
        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Zoom out"
            className="p-2 bg-[#232326] hover:bg-[#27272a] text-white rounded-xl border border-[#333338] text-xs font-bold transition-all"
            title="Zoom Out (-)"
          >
            <span aria-hidden="true">🔍 -</span>
          </button>
          <button
            type="button"
            onClick={handleResetZoom}
            className="px-3 py-2 bg-[#232326] hover:bg-[#27272a] text-white rounded-xl border border-[#333338] text-xs font-bold transition-all"
            title="Reset Zoom (100%)"
          >
            100%
          </button>
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Zoom in"
            className="p-2 bg-[#232326] hover:bg-[#27272a] text-white rounded-xl border border-[#333338] text-xs font-bold transition-all"
            title="Zoom In (+)"
          >
            <span aria-hidden="true">🔍 +</span>
          </button>
          {onAnnotatedExport && !annotating && !isPdfFile && (
            <button
              type="button"
              onClick={() => setAnnotating(true)}
              className="px-3 py-2 bg-[#232326] hover:bg-[#27272a] text-white rounded-xl border border-[#333338] text-xs font-bold transition-all"
              title="Highlight defects or black out sensitive details"
            >
              <span aria-hidden="true">✏️ </span>Annotate &amp; Redact
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lightbox"
            className="p-2 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/30 rounded-xl text-xs font-bold transition-all ml-2"
            title="Close Lightbox"
          >
            <span aria-hidden="true">✕ </span>Close
          </button>
        </div>
      </div>

      {/* Main Zoomable Media Stage */}
      <div className="flex-1 w-full flex items-center justify-center overflow-auto p-4 relative my-auto">
        {annotating && onAnnotatedExport && !isPdfFile ? (
          <div className="w-full max-w-5xl">
            <EvidenceAnnotationCanvas
              imageSrc={safeImageUrl}
              fileName={imageAlt}
              onExport={(result) => {
                onAnnotatedExport(result);
                setAnnotating(false);
              }}
              onCancel={() => setAnnotating(false)}
            />
          </div>
        ) : isPdfFile ? (
          <div
            style={{ transform: `scale(${zoomLevel})` }}
            className="w-full max-w-4xl h-[75vh] bg-[#18181b] rounded-2xl border border-[#333338] shadow-2xl overflow-hidden transition-transform duration-200"
          >
            <iframe src={safeImageUrl} title={imageAlt} className="w-full h-full border-0" />
          </div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={safeImageUrl}
            alt={imageAlt}
            style={{ transform: `scale(${zoomLevel})` }}
            className="max-h-[78vh] max-w-[90vw] object-contain rounded-2xl shadow-2xl transition-transform duration-200 ease-out border border-[#333338] select-none"
          />
        )}
      </div>

      {/* Footer Helper Text */}
      <div className="z-10 pt-2 text-center text-xs text-[#71717a]">
        Use controls above to inspect, zoom in/out, or close the document preview.
      </div>
    </div>
  );

  return typeof window !== 'undefined' ? createPortal(modalJsx, document.body) : null;
}

export default ImageLightboxModal;
