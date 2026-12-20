'use client';

import { celebrateEscrow } from '@/lib/confetti';
import { announcePolite } from '@/components/a11y/LiveAnnouncer';
import { SorobanResourceInspectorModal } from '@/components/SorobanResourceInspectorModal';
import { TransactionSpeedUpModal } from '@/components/TransactionSpeedUpModal';
import { ProjectAuditLog } from '@/components/ProjectAuditLog';
import { CalendarExportButton } from '@/components/CalendarExportButton';
import { ContractSecurityModal } from '@/components/ContractSecurityModal';
import { MutualCancellationModal } from '@/components/MutualCancellationModal';
import { toSafeExternalUrl } from '@/lib/validators';
import { SafeUrlBadge } from '@/components/SafeUrlBadge';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { Milestone, Project } from '@/types';
import { ImageLightboxModal } from '@/components/ImageLightboxModal';
import { DisputeEvidenceAttachments } from '@/components/DisputeEvidenceAttachments';
import { downloadBlob } from '@/lib/share-card';
import { ProjectDetailSkeleton } from '@/components/skeletons';
import { ProjectAuditLog } from '@/components/ProjectAuditLog';
import { EscrowLifecycleGraph } from '@/components/EscrowLifecycleGraph';
import { MilestoneReviewCallModal } from '@/components/MilestoneReviewCallModal';
import { CalendarExportButton } from '@/components/CalendarExportButton';
import { ContractSecurityModal } from '@/components/ContractSecurityModal';
import { MutualCancellationModal } from '@/components/MutualCancellationModal';
import { useWalletStore } from '@/store/walletStore';
import { authFetch } from '@/lib/api';
import { CryptoId } from '@/components/ui/CryptoId';

import { useEscapeKey } from '@/hooks/useEscapeKey';
import { useProjectRealtimeSync, applyOnchainPatch } from '@/hooks/useProjectRealtimeSync';
import { useSorobanPreflightInspector } from '@/hooks/useSorobanPreflightInspector';
import { parseUnitsToStroops } from '@/lib/stroops';
import { useA11yAnnouncer } from '@/components/A11yLiveAnnouncer';
import { MilestoneCertificateButton } from '@/components/MilestoneCertificateButton';
import { SUPPORTED_TOKENS } from '@/config/tokens';
import {
  createProjectOnChain,
  submitMilestoneOnChain,
  approveMilestoneOnChain,
  autoReleaseMilestoneOnChain,
  requestRevisionOnChain,
  raiseDisputeOnChain,
  resolveDisputeOnChain,
  resolveDisputeTimeoutOnChain,
  getStellarExplorerUrl,
  DEFAULT_ESCROW_CONTRACT_ID,
  DEFAULT_ARBITER_ADDRESS,
  TxStage,
} from '@/lib/soroban';
import { useSep07Signer } from '@/hooks/useSep07Signer';
import { DeliverableDiffViewer } from '@/components/DeliverableDiffViewer';
import { SorobanEventStreamDrawer } from '@/components/SorobanEventStreamDrawer';
import { MilestoneGanttChart } from '@/components/MilestoneGanttChart';
import { DeliverableChecksums } from '@/components/FileChecksumBadge';
import {
  GitRepoMilestoneConnector,
  GitDeliverableBadge,
} from '@/components/GitRepoMilestoneConnector';
import {
  RequestRevisionModal,
  type RevisionRequestPayload,
} from '@/components/RequestRevisionModal';
import { ProjectReviewModal } from '@/components/ProjectReviewModal';

export default function ProjectDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params.id as string;

  const { address, activeRole } = useWalletStore();
  const { announce } = useA11yAnnouncer();

  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name?: string } | null>(null);

  // Active Transaction State for on-chain feedback
  const [txState, setTxState] = useState<{
    isOpen: boolean;
    stage: TxStage;
    message: string;
    txHash?: string;
    error?: string;
  }>({
    isOpen: false,
    stage: 'preparing',
    message: '',
  });

  // Modal states for milestone actions
  const [activeDeliverableModal, setActiveDeliverableModal] = useState<Milestone | null>(null);
  const [deliverableUrl, setDeliverableUrl] = useState('');
  const [deliverableHash, setDeliverableHash] = useState('');
  const [deliverableNotes, setDeliverableNotes] = useState('');

  const [activeRevisionModal, setActiveRevisionModal] = useState<Milestone | null>(null);

  const [activeApproveModal, setActiveApproveModal] = useState<Milestone | null>(null);
  const [activeDisputeModal, setActiveDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');

  const [activeResolveModal, setActiveResolveModal] = useState(false);
  const [resolveClientAmount, setResolveClientAmount] = useState<number | ''>('');
  const [resolveFreelancerAmount, setResolveFreelancerAmount] = useState<number | ''>('');

  // Drag-and-drop reorder state for milestone cards (#314)
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  // Subscribe to the media query instead of calling setState synchronously in an effect.
  const reduceMotion = useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      mq.addEventListener?.('change', onChange);
      return () => mq.removeEventListener?.('change', onChange);
    },
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => false
  );

  // Render-safe clock for the 7-day timelock check (Date.now() must not run during render).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewContext, setReviewContext] = useState<{
    revieweeAddress: string;
    revieweeRole: 'client' | 'freelancer';
    reviewerRole: 'client' | 'freelancer';
  } | null>(null);

  const [stalledTransaction, setStalledTransaction] = useState<{
    id: string;
    innerTxXdr: string;
    description: string;
    submittedAt: string;
    projectId?: string;
  } | null>(null);

  const [showFundEscrowModal, setShowFundEscrowModal] = useState(false);
  const [fundFreelancerAddress, setFundFreelancerAddress] = useState('');
  const [showDeliverableDiff, setShowDeliverableDiff] = useState(false);

  const { signWithSep07, sep07Modal } = useSep07Signer();

  // Announce async blockchain state changes to screen readers (#309)
  useEffect(() => {
    if (!txState.isOpen || !txState.message) return;
    announce(
      `Escrow transaction ${txState.stage}: ${txState.message}`,
      txState.stage === 'error' ? 'assertive' : 'polite'
    );
  }, [txState.isOpen, txState.stage, txState.message, txState.error, announce]);

  const [showSecurityModal, setShowSecurityModal] = useState(false);
  const [showMutualCancelModal, setShowMutualCancelModal] = useState(false);
  const [showReviewCall, setShowReviewCall] = useState(false);

  useEffect(() => {
    if (!txState.isOpen) return;
    const statusText = txState.error || txState.message;
    if (statusText) {
      announcePolite(statusText);
    }
  }, [txState.isOpen, txState.stage, txState.message, txState.error]);

  // Escape mirrors each modal's own Cancel button.
  useEscapeKey(() => {
    setActiveDeliverableModal(null);
    setDeliverableHash('');
    setDeliverableUrl('');
    setDeliverableNotes('');
  }, Boolean(activeDeliverableModal));
  useEscapeKey(() => setActiveRevisionModal(null), Boolean(activeRevisionModal));
  useEscapeKey(() => setActiveApproveModal(null), Boolean(activeApproveModal));
  useEscapeKey(() => setShowFundEscrowModal(false), showFundEscrowModal);
  useEscapeKey(() => setActiveDisputeModal(false), activeDisputeModal);
  useEscapeKey(() => setActiveResolveModal(false), activeResolveModal);
  // The overlay stays on the stack while a transaction runs, so Escape cannot close the modal under it.
  useEscapeKey(() => {
    if (txState.stage === 'success' || txState.stage === 'error') {
      setTxState((prev) => ({ ...prev, isOpen: false }));
    }
  }, txState.isOpen);

  const computeDeliverableHash = async (input: string): Promise<string> => {
    const trimmed = input.trim();
    if (trimmed) {
      if (
        trimmed.startsWith('Qm') ||
        trimmed.startsWith('bafy') ||
        (trimmed.length === 64 && /^[0-9a-fA-F]+$/.test(trimmed))
      ) {
        return trimmed;
      }
    }
    const dataToHash = trimmed || `deliverable-${Date.now()}`;
    if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
      const encoder = new TextEncoder();
      const data = encoder.encode(dataToHash);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return 'sha256-' + Date.now().toString(16);
  };

  const fetchProject = async () => {
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await authFetch(`${apiUrl}/api/projects/${projectId}`);
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to fetch project details');
      }

      setProject(data.project);
      if (data.project?.freelancer_address) {
        setFundFreelancerAddress(data.project.freelancer_address);
      }
    } catch (err: any) {
      toast.error(err.message || 'Could not load project');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!projectId) return;
    fetchProject();
  }, [projectId]);

  // Shared pre-flight simulation: every on-chain action below is gated on the user proceeding
  const { inspectorTransaction, runPreflightInspection, handleInspectorClose, handleInspectorProceed } =
    useSorobanPreflightInspector();

  // Patch live on-chain updates into state in place (no skeleton flicker / full refetch)
  useProjectRealtimeSync(projectId, (payload) => {
    setProject((prev) => (prev ? applyOnchainPatch(prev, payload) : prev));
  });

  // Prompt for review when project is completed (#312)
  useEffect(() => {
    if (!project || project.status !== 'completed' || !address) return;

    const isClientUser = Boolean(
      address &&
      ((project.client_address && address.toUpperCase() === project.client_address.toUpperCase()) ||
        activeRole === 'client')
    );
    const isFreelancerUser = Boolean(
      address &&
      ((project.freelancer_address &&
        address.toUpperCase() === project.freelancer_address.toUpperCase()) ||
        activeRole === 'freelancer')
    );

    // Check if user has already reviewed (would need API call in real implementation)
    // For now, show prompt if user is a participant and project is completed
    if (isClientUser || isFreelancerUser) {
      const reviewedKey = `reviewed-${projectId}-${address}`;
      const hasReviewed = window.localStorage.getItem(reviewedKey);

      if (!hasReviewed) {
        // Small delay to let UI settle
        const timer = setTimeout(() => {
          if (isClientUser) {
            setReviewContext({
              revieweeAddress: project.freelancer_address || '',
              revieweeRole: 'freelancer',
              reviewerRole: 'client',
            });
          } else if (isFreelancerUser) {
            setReviewContext({
              revieweeAddress: project.client_address || '',
              revieweeRole: 'client',
              reviewerRole: 'freelancer',
            });
          }
          setShowReviewModal(true);
        }, 1500);
        return () => clearTimeout(timer);
      }
    }
  }, [project, address, activeRole, projectId]);

  if (loading) {
    return <ProjectDetailSkeleton />;
  }

  if (!project) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex flex-col items-center justify-center p-6 text-center">
        <div className="w-16 h-16 bg-red-500/10 text-red-400 rounded-2xl flex items-center justify-center mb-4 border border-red-500/20">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
            className="w-8 h-8"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"
            />
          </svg>
        </div>
        <h1 className="text-2xl font-bold mb-2">Project Not Found</h1>
        <p className="text-slate-400 max-w-md mb-6">
          We couldn&apos;t find details for project ID{' '}
          <code className="text-indigo-400">{projectId}</code>.
        </p>
        <Button
          onClick={() => router.push('/')}
          className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl"
        >
          Return Home
        </Button>
      </div>
    );
  }

  const isClient = Boolean(
    address &&
    ((project.client_address && address.toUpperCase() === project.client_address.toUpperCase()) ||
      activeRole === 'client')
  );

  const isFreelancer = Boolean(
    address &&
    ((project.freelancer_address &&
      address.toUpperCase() === project.freelancer_address.toUpperCase()) ||
      activeRole === 'freelancer')
  );

  const isArbiter = Boolean(
    address &&
    ((project.arbiter_address && address.toUpperCase() === project.arbiter_address.toUpperCase()) ||
      address.toUpperCase() === DEFAULT_ARBITER_ADDRESS.toUpperCase())
  );

  const hasOnChainEscrow = Boolean(
    project.project_id_onchain !== undefined && project.project_id_onchain !== null
  );
  const editableMilestones = Boolean(project?.status === 'draft' && isClient);

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, index: number) => {
    if (!editableMilestones) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', index.toString());
    setDraggedIndex(index);
    e.currentTarget.style.opacity = reduceMotion ? '1' : '0.4';
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, index: number) => {
    if (!editableMilestones || draggedIndex === null || draggedIndex === index) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOverIndex(null);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>, targetIndex: number) => {
    if (!editableMilestones || draggedIndex === null || draggedIndex === targetIndex) return;
    e.preventDefault();
    const fromIndex = draggedIndex;
    setDraggedIndex(null);
    setDragOverIndex(null);

    const milestones = [...(project?.milestones || [])].sort(
      (a, b) => a.milestone_index - b.milestone_index
    );
    const [removed] = milestones.splice(fromIndex, 1);
    milestones.splice(targetIndex, 0, removed);
    const reordered = milestones.map((m, i) => ({ ...m, milestone_index: i }));
    setProject((prev) => (prev ? { ...prev, milestones: reordered } : prev));

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await Promise.all(
        reordered.map((m, i) =>
          authFetch(`${apiUrl}/api/milestones/${m.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ milestone_index: i }),
          })
        )
      );
      toast.success('Milestone order updated');
    } catch (err: any) {
      toast.error(`Failed to persist order: ${err.message || err}`);
      await fetchProject();
    }
  };

  const handleDragEnd = (e: React.DragEvent<HTMLDivElement>) => {
    e.currentTarget.style.opacity = '1';
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const tokenSymbol = project.token || 'USDC';
  const canStartReviewCall = Boolean(project.client_address && project.freelancer_address);

  // 1. Client Action: Fund Escrow on Soroban
  const handleFundEscrowOnChain = async () => {
    if (!address) {
      toast.error('Please connect your client wallet first.');
      return;
    }
    const freelancerToUse = fundFreelancerAddress.trim() || project.freelancer_address;
    if (!freelancerToUse) {
      toast.error('Please specify a designated freelancer address to lock escrow for.');
      return;
    }

    const milestoneAmounts =
      project.milestones && project.milestones.length > 0
        ? project.milestones.map((m) => Number(m.amount))
        : [Number(project.budget) || 100];

    const tokenConfig = SUPPORTED_TOKENS[tokenSymbol] || SUPPORTED_TOKENS.USDC;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: 'Preparing on-chain milestone escrow initialization...',
    });

    try {
      const res = await createProjectOnChain({
        clientAddress: address,
        freelancerAddress: freelancerToUse,
        tokenAddress: project.token_address || tokenConfig.issuerOrContractAddress,
        milestoneAmounts,
        yieldEnabled: Boolean(project.yield_enabled),
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      celebrateEscrow();
      const onChainId = res.onChainProjectId ? Number(res.onChainProjectId) : 1;
      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: `Escrow project #${onChainId} created on Stellar!`,
      }));

      // Update backend metadata
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'in_progress',
          freelancer_address: freelancerToUse,
          contract_id: DEFAULT_ESCROW_CONTRACT_ID,
          project_id_onchain: onChainId,
        }),
      });

      toast.success('Funds successfully locked into Soroban smart contract!');
      setShowFundEscrowModal(false);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Escrow funding failed: ${err.message || err}`);
    }
  };

  // 2. Freelancer Action: Submit Deliverable on-chain
  const handleSubmitDeliverable = async () => {
    if (!activeDeliverableModal) return;
    if (!address) {
      toast.error('Please connect your freelancer wallet first.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;

    // Determine cryptographic deliverable hash (IPFS CID or SHA-256)
    const sourceForHash =
      deliverableHash.trim() ||
      deliverableUrl.trim() ||
      deliverableNotes.trim() ||
      `milestone-${activeDeliverableModal.id}-${Date.now()}`;
    const finalHash = await computeDeliverableHash(sourceForHash);

    const submitFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'submit_milestone',
      args: [
        nativeToScVal(BigInt(onChainId), { type: 'u64' }),
        nativeToScVal(Number(activeDeliverableModal.milestone_index), { type: 'u32' }),
        nativeToScVal(finalHash, { type: 'string' }),
      ],
      description: `Submit deliverable for milestone #${activeDeliverableModal.milestone_index + 1}`,
    });
    if (!submitFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: `Submitting deliverable (hash: ${finalHash.slice(0, 12)}...) for milestone #${activeDeliverableModal.milestone_index + 1}...`,
    });

    try {
      const res = await submitMilestoneOnChain({
        freelancerAddress: address,
        projectIdOnChain: onChainId,
        milestoneIndex: activeDeliverableModal.milestone_index,
        deliverableHash: finalHash,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: 'Milestone deliverable submitted on Stellar ledger!',
      }));

      // Update backend milestone status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/milestones/${activeDeliverableModal.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'submitted',
          actor_address: address,
          deliverable_hash: finalHash,
          deliverable_url: deliverableUrl,
          deliverable_notes: deliverableNotes,
        }),
      });

      toast.success(
        'Deliverable submitted on-chain with cryptographic hash! Timelock countdown activated.'
      );
      setActiveDeliverableModal(null);
      setDeliverableUrl('');
      setDeliverableHash('');
      setDeliverableNotes('');
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Milestone submission failed: ${err.message || err}`);
    }
  };

  // 2b. Client Action: Request Milestone Revision on-chain
  const handleRequestRevision = async (payload: RevisionRequestPayload) => {
    if (!activeRevisionModal) return;
    if (!address) {
      toast.error('Please connect your client wallet first.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;

    const revisionFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'request_revision',
      args: [
        nativeToScVal(BigInt(onChainId), { type: 'u64' }),
        nativeToScVal(Number(activeRevisionModal.milestone_index), { type: 'u32' }),
      ],
      description: `Request revision for milestone #${activeRevisionModal.milestone_index + 1}`,
    });
    if (!revisionFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: `Requesting revision on-chain for milestone #${activeRevisionModal.milestone_index + 1}...`,
    });

    try {
      const res = await requestRevisionOnChain({
        clientAddress: address,
        projectIdOnChain: onChainId,
        milestoneIndex: activeRevisionModal.milestone_index,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: 'Milestone revision requested on Stellar ledger! Timelock reset.',
      }));

      // Update backend milestone status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/milestones/${activeRevisionModal.id}/request-revision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision_note: payload.formattedNote,
          revision_checklist: payload.checklist,
          revision_attachments: payload.attachments.map((attachment) => ({
            name: attachment.name,
            size: attachment.size,
            type: attachment.type,
            url: attachment.url,
          })),
          actor_address: address,
        }),
      });

      toast.success(
        'Revision requested on-chain! Timelock paused while freelancer works on updates.'
      );
      setActiveRevisionModal(null);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Revision request failed: ${err.message || err}`);
    }
  };

  // Drag-to-reschedule on draft timelines (#154). Draft dates are local until
  // the escrow is funded, so the updated project state stays on this page.
  const handleRescheduleMilestone = (milestone: Milestone, startDate: string, dueDate: string) => {
    setProject((prev) =>
      prev
        ? {
            ...prev,
            milestones: (prev.milestones || []).map((item) =>
              item.id === milestone.id
                ? { ...item, start_date: startDate, due_date: dueDate }
                : item
            ),
          }
        : prev
    );
    toast.success(
      `${milestone.title} moved to ${new Date(startDate).toLocaleDateString()} – ${new Date(dueDate).toLocaleDateString()}`
    );
  };

  const celebrateFinalRelease = (released: Milestone) => {
    const milestones = project?.milestones ?? [];
    if (
      milestones.some((milestone) => milestone.id === released.id) &&
      milestones.every(
        (milestone) => milestone.id === released.id || milestone.status === 'approved'
      )
    ) {
      celebrateEscrow();
    }
  };

  // 3. Client Action: Approve Milestone & Release on-chain funds
  const handleApproveMilestone = async () => {
    if (!activeApproveModal) return;
    if (!address) {
      toast.error('Please connect your client wallet first.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;

    const approveFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'approve_milestone',
      args: [
        nativeToScVal(BigInt(onChainId), { type: 'u64' }),
        nativeToScVal(Number(activeApproveModal.milestone_index), { type: 'u32' }),
        xdr.ScVal.scvVoid(),
      ],
      description: `Approve milestone #${activeApproveModal.milestone_index + 1}`,
    });
    if (!approveFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: `Releasing ${activeApproveModal.amount} ${tokenSymbol} to freelancer...`,
    });

    try {
      const res = await approveMilestoneOnChain({
        clientAddress: address,
        projectIdOnChain: onChainId,
        milestoneIndex: activeApproveModal.milestone_index,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });
      celebrateFinalRelease(activeApproveModal);

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: `Milestone #${activeApproveModal.milestone_index + 1} funds released on-chain!`,
      }));

      // Update backend milestone status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/milestones/${activeApproveModal.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'approved',
          actor_address: address,
        }),
      });

      toast.success(`Milestone approved! ${activeApproveModal.amount} ${tokenSymbol} transferred.`);
      setActiveApproveModal(null);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Milestone approval failed: ${err.message || err}`);
    }
  };

  // 3b. Self-Executing Timelock Action: Auto-Release Milestone after 7 days
  const handleAutoReleaseMilestone = async (milestone: Milestone) => {
    if (!address) {
      toast.error('Please connect your wallet first.');
      return;
    }

    const onChainId = project?.project_id_onchain ?? 1;

    const autoReleaseFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'auto_release_milestone',
      args: [
        nativeToScVal(BigInt(onChainId), { type: 'u64' }),
        nativeToScVal(milestone.milestone_index, { type: 'u32' }),
        xdr.ScVal.scvVoid(),
      ],
      description: `Auto-release milestone #${milestone.milestone_index + 1}`,
    });
    if (!autoReleaseFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: `Executing on-chain timelock auto-release for milestone #${milestone.milestone_index + 1}...`,
    });

    try {
      const res = await autoReleaseMilestoneOnChain({
        callerAddress: address,
        projectIdOnChain: onChainId,
        milestoneIndex: milestone.milestone_index,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });
      celebrateFinalRelease(milestone);

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: `Milestone #${milestone.milestone_index + 1} funds released via on-chain timelock!`,
      }));

      // Update backend milestone status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/milestones/${milestone.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'approved',
          actor_address: address,
        }),
      });

      toast.success(
        `Milestone auto-released on-chain! ${milestone.amount} ${tokenSymbol} transferred.`
      );
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Auto-release failed: ${err.message || err}`);
    }
  };

  // 4. Client or Freelancer Action: Raise Dispute on-chain
  const handleRaiseDispute = async () => {
    if (!address) {
      toast.error('Please connect your wallet first.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;

    const disputeFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'raise_dispute',
      args: [Address.fromString(address).toScVal(), nativeToScVal(BigInt(onChainId), { type: 'u64' })],
      description: 'Raise a dispute and freeze escrowed funds',
    });
    if (!disputeFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: 'Raising formal dispute on-chain to freeze funds for arbiter review...',
    });

    try {
      const res = await raiseDisputeOnChain({
        callerAddress: address,
        projectIdOnChain: onChainId,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: 'Dispute recorded on Stellar! Arbiter notified.',
      }));

      // Update backend project status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'disputed',
        }),
      });

      toast.warning(
        'Dispute raised! Project funds frozen in smart contract for arbiter arbitration.'
      );
      setActiveDisputeModal(false);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Failed to raise dispute: ${err.message || err}`);
    }
  };

  // 5. Arbiter Action: Resolve Dispute Ruling
  const handleResolveDispute = async () => {
    if (!address) {
      toast.error('Please connect the arbiter wallet first.');
      return;
    }

    const cAmt = Number(resolveClientAmount) || 0;
    const fAmt = Number(resolveFreelancerAmount) || 0;
    const total = cAmt + fAmt;

    if (total <= 0) {
      toast.error('Please enter non-zero settlement amounts.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;

    const resolveFootprint = await runPreflightInspection({
      contractAddress: DEFAULT_ESCROW_CONTRACT_ID,
      functionName: 'resolve_dispute',
      args: [
        nativeToScVal(BigInt(onChainId), { type: 'u64' }),
        nativeToScVal(parseUnitsToStroops(String(cAmt)), { type: 'i128' }),
        nativeToScVal(parseUnitsToStroops(String(fAmt)), { type: 'i128' }),
        xdr.ScVal.scvVoid(),
      ],
      description: `Resolve dispute (${cAmt} to client / ${fAmt} to freelancer)`,
    });
    if (!resolveFootprint) return;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: `Executing dispute split (${cAmt} to Client / ${fAmt} to Freelancer)...`,
    });

    try {
      const res = await resolveDisputeOnChain({
        arbiterAddress: address,
        projectIdOnChain: onChainId,
        clientAmount: cAmt,
        freelancerAmount: fAmt,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: 'Dispute settlement executed and disbursed on Stellar!',
      }));

      // Update backend project status
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'completed',
        }),
      });

      toast.success('Dispute resolved! Funds disbursed to parties according to ruling.');
      setActiveResolveModal(false);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, stage: 'error', error: err.message || String(err) }));
      toast.error(`Dispute resolution failed: ${err.message || err}`);
    }
  };

  // 5b. Arbiter Action: Resolve Dispute via SEP-0007 mobile wallet QR signing
  const handleResolveDisputeSep07 = async () => {
    if (!address) {
      toast.error('Please connect the arbiter wallet first.');
      return;
    }

    const cAmt = Number(resolveClientAmount) || 0;
    const fAmt = Number(resolveFreelancerAmount) || 0;
    if (cAmt + fAmt <= 0) {
      toast.error('Please enter non-zero settlement amounts.');
      return;
    }

    const onChainId = project.project_id_onchain ?? 1;
    const args: xdr.ScVal[] = [
      nativeToScVal(BigInt(onChainId), { type: 'u64' }),
      nativeToScVal(BigInt(Math.round(cAmt * 10_000_000)), { type: 'i128' }),
      nativeToScVal(BigInt(Math.round(fAmt * 10_000_000)), { type: 'i128' }),
      xdr.ScVal.scvVoid(),
    ];

    setTxState({
      isOpen: true,
      stage: 'signing',
      message: 'Preparing SEP-0007 QR code for mobile wallet signing…',
    });

    try {
      const res = await signWithSep07({
        callerAddress: address,
        functionName: 'resolve_dispute',
        args,
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: 'Dispute settlement signed via mobile wallet and broadcast on Stellar!',
      }));

      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      });

      toast.success('Dispute resolved via mobile wallet!');
      setActiveResolveModal(false);
      await fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({ ...prev, isOpen: false }));
      toast.error(`Mobile signing failed: ${err?.message || err}`);
    }
  };

  const handleDisputeTimeout = async (split5050: boolean) => {
    if (!address) {
      toast.error('Please connect your wallet first.');
      return;
    }
    if (!project) return;
    const onChainId = project.project_id_onchain ?? 1;

    setTxState({
      isOpen: true,
      stage: 'preparing',
      message: split5050
        ? 'Claiming 14-day inactivity timeout refund (50/50 split)...'
        : 'Claiming 14-day inactivity timeout refund (100% Client refund)...',
    });

    try {
      const res = await resolveDisputeTimeoutOnChain({
        callerAddress: address,
        projectIdOnChain: onChainId,
        split5050,
        onStatusUpdate: (stage, message) => {
          setTxState((prev) => ({ ...prev, stage, message }));
        },
      });

      setTxState((prev) => ({
        ...prev,
        stage: 'success',
        txHash: res.txHash,
        message: '14-Day inactivity refund executed successfully on Stellar!',
      }));

      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      });

      toast.success('Dispute timeout refund finalized on-chain!');
      fetchProject();
    } catch (err: any) {
      setTxState((prev) => ({
        ...prev,
        stage: 'error',
        error: err.message || 'Dispute timeout resolution failed',
      }));
      toast.error(err.message || 'Timeout claim failed');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-indigo-500 selection:text-white pb-24">
      {/* Top Banner Gradient */}
      <div className="h-64 bg-gradient-to-r from-indigo-900 via-slate-900 to-purple-950 relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-indigo-500/20 via-transparent to-transparent"></div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 -mt-44 relative z-10">
        {/* Navigation / Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <button
            onClick={() => router.back()}
            className="flex items-center gap-2 text-sm text-slate-300 hover:text-white bg-slate-900/80 backdrop-blur-md px-4 py-2 rounded-xl border border-slate-800 transition-colors"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
              className="w-4 h-4"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"
              />
            </svg>
            Back to Projects
          </button>

          <div className="flex items-center gap-2.5 flex-wrap">
            {hasOnChainEscrow ? (
              <a
                href={getStellarExplorerUrl(DEFAULT_ESCROW_CONTRACT_ID, 'contract')}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 flex items-center gap-1.5 hover:bg-emerald-500/20 transition-all"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <span>Soroban Escrow #{project.project_id_onchain?.toString()}</span>
                <span className="text-[10px] text-emerald-300">↗</span>
              </a>
            ) : (
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                <span>Off-Chain Draft</span>
              </span>
            )}

            <span
              className={`px-3 py-1 rounded-full text-xs font-semibold uppercase tracking-wider border ${
                project.status === 'draft'
                  ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                  : project.status === 'in_progress'
                    ? 'bg-blue-500/10 text-blue-400 border-blue-500/30'
                    : project.status === 'completed'
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-red-500/10 text-red-400 border-red-500/30'
              }`}
            >
              {project.status.replace('_', ' ')}
            </span>

            <CalendarExportButton project={project} />

            <button
              onClick={() => setShowSecurityModal(true)}
              className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-800/80 text-slate-300 border border-slate-700 hover:bg-slate-700/80 hover:text-white transition-all flex items-center gap-1.5"
              title="Inspect deployed contract WASM hash & security checklist"
            >
              <span>🔒</span>
              <span>Contract Security</span>
            </button>

            <button
              onClick={() => setShowReviewCall(true)}
              className="px-3 py-1 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/20 transition-all flex items-center gap-1.5"
              title={
                canStartReviewCall
                  ? 'Start an encrypted WebRTC audio and screen-share review session'
                  : 'Both a client and freelancer wallet must be assigned before a live review can start'
              }
            >
              <span>🎧</span>
              <span>Live Review Call</span>
            </button>

            {(isClient || isFreelancer) && project.status === 'in_progress' && (
              <button
                onClick={() => setShowMutualCancelModal(true)}
                className="px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition-all flex items-center gap-1.5"
                title="Negotiate a mutual refund split without arbitration"
              >
                <span>🤝</span>
                <span>Mutual Cancellation</span>
              </button>
            )}
          </div>
        </div>

        {/* Project Header Card */}
        <div className="bg-slate-900/80 backdrop-blur-xl border border-slate-800 rounded-3xl p-8 shadow-2xl mb-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-6 border-b border-slate-800">
            <div>
              <div className="flex items-center gap-3 mb-2">
                <span className="text-xs font-semibold px-2.5 py-1 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-lg">
                  {project.category || 'General'}
                </span>
                <span className="text-xs text-slate-400 uppercase tracking-widest">
                  {project.visibility} Escrow
                </span>
              </div>
              <h1 className="text-3xl font-extrabold text-white tracking-tight">{project.title}</h1>
            </div>

            <div className="bg-slate-800/60 border border-slate-700/50 p-4 rounded-2xl flex items-center gap-6 min-w-[220px] justify-between">
              <div>
                <span className="text-xs text-slate-400 font-medium block">
                  Total Locked Escrow
                </span>
                <span className="text-2xl font-black text-indigo-400">
                  {project.budget} {tokenSymbol}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-6">
            <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-2">
              Project Overview
            </h3>
            <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">
              {project.description}
            </p>
          </div>

          {/* Participant Wallets Strip */}
          <div className="mt-6 pt-6 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-950/60 p-3 rounded-xl border border-slate-800">
              <span className="text-slate-400 block mb-0.5">👤 Client Wallet</span>
              {project.client_address ? (
                <CryptoId
                  value={project.client_address}
                  head={8}
                  tail={6}
                  className="text-slate-200 truncate block"
                />
              ) : (
                <span className="text-slate-200 truncate block">Unassigned</span>
              )}
            </div>

            <div className="bg-slate-950/60 p-3 rounded-xl border border-slate-800">
              <span className="text-slate-400 block mb-0.5">🛠️ Freelancer Wallet</span>
              {project.freelancer_address ? (
                <CryptoId
                  value={project.freelancer_address}
                  head={8}
                  tail={6}
                  className="text-slate-200 truncate block"
                />
              ) : (
                <span className="text-slate-200 truncate block">Pending Assignment</span>
              )}
            </div>

            <div className="bg-slate-950/60 p-3 rounded-xl border border-slate-800">
              <span className="text-slate-400 block mb-0.5">⚖️ Designated Arbiter</span>
              <CryptoId
                value={project.arbiter_address || DEFAULT_ARBITER_ADDRESS}
                head={8}
                tail={6}
                className="text-slate-200 truncate block"
              />
            </div>
          </div>

          <ProjectAuditLog project={project} />

          {/* On-Chain Deposit Callout if project has not been locked on-chain yet */}
          {!hasOnChainEscrow && isClient && (
            <div className="mt-6 p-4 rounded-2xl bg-indigo-950/40 border border-indigo-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>🛡️</span> Escrow Not Yet Funded on Stellar
                </h4>
                <p className="text-xs text-indigo-300/80 mt-0.5">
                  Deposit and lock total funds ({project.budget} {tokenSymbol}) directly into the
                  Soroban smart contract to guarantee trustless settlement.
                </p>
              </div>
              <Button
                onClick={() => setShowFundEscrowModal(true)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold px-4 py-2 shrink-0 shadow-lg shadow-indigo-600/30"
              >
                Deposit & Lock Funds
              </Button>
            </div>
          )}

          {/* Dispute Alert Bar if project is Disputed */}
          {project.status === 'disputed' && (
            <div className="mt-6 p-5 rounded-2xl bg-red-950/50 border border-red-500/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h4 className="text-sm font-bold text-red-300 flex items-center gap-2">
                  <span>🚨</span> Project Funds Frozen in Dispute Arbitration (2-of-3 Arbiter
                  Threshold)
                </h4>
                <p className="text-xs text-red-200/80 mt-1">
                  Remaining escrow funds require consensus from approved arbiters. If arbiters
                  remain inactive for 14 days, participants can claim a self-executing timeout
                  refund.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isArbiter && (
                  <Button
                    onClick={() => setActiveResolveModal(true)}
                    className="bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold px-4 py-2 shadow-lg"
                  >
                    Submit Dispute Ruling
                  </Button>
                )}
                {(isClient || isFreelancer) && (
                  <Button
                    onClick={() => handleDisputeTimeout(true)}
                    className="bg-amber-600/80 hover:bg-amber-500 text-white rounded-xl text-xs font-bold px-3 py-2 border border-amber-400/30 shadow-lg"
                    title="If arbiters have been inactive for > 14 days, execute a 50/50 mutual split"
                  >
                    ⏰ Claim 14-Day Timeout Refund (50/50)
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Attached Files Section */}
          {((project.attachments && project.attachments.length > 0) ||
            (project.files && project.files.length > 0)) && (
            <div className="mt-6 pt-6 border-t border-slate-800">
              <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-2">
                <svg
                  className="w-4 h-4 text-indigo-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"
                  />
                </svg>
                Project Files & Attachments
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                {(project.files || project.attachments || []).map((file: any, fIdx: number) => {
                  const fileUrl =
                    typeof file === 'string'
                      ? file
                      : file.file_url || file.url || file.file_name || file.name;
                  const fileName =
                    typeof file === 'string' ? file : file.file_name || file.name || 'Attachment';
                  const isImage =
                    typeof fileUrl === 'string' &&
                    (fileUrl.match(/\.(jpg|jpeg|png|gif|webp|svg)$/i) ||
                      fileUrl.startsWith('data:image'));

                  if (isImage) {
                    return (
                      <div
                        key={fIdx}
                        onClick={() => setLightboxImage({ url: fileUrl, name: fileName })}
                        className="relative group/img cursor-pointer overflow-hidden rounded-xl border border-slate-800 hover:border-indigo-500 transition-all shadow-md bg-slate-900"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={fileUrl}
                          alt={fileName}
                          className="w-20 h-20 object-cover transform group-hover/img:scale-110 transition-transform duration-200"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover/img:opacity-100 flex items-center justify-center text-white text-xs font-bold transition-opacity">
                          🔍 View
                        </div>
                      </div>
                    );
                  }

                  return (
                    <a
                      key={fIdx}
                      href={fileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs bg-slate-900 hover:bg-slate-800 text-slate-200 px-3.5 py-2.5 rounded-xl border border-slate-800 font-mono flex items-center gap-2 transition-colors"
                    >
                      <span>📄</span>
                      <span className="truncate max-w-[200px]">{fileName}</span>
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Escrow Lifecycle Visual State Machine (#303) */}
        <div className="mb-8">
          <EscrowLifecycleGraph project={project} />
        </div>

        {/* Milestones Section */}
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold text-white tracking-tight flex items-center gap-3">
              Milestones & Releases
              <span className="text-xs bg-indigo-500/20 text-indigo-300 font-semibold px-2.5 py-0.5 rounded-full border border-indigo-500/30">
                {project.milestones?.length || 0}
              </span>
            </h2>

            {project.status !== 'completed' && project.status !== 'disputed' && (
              <Button
                onClick={() => setActiveDisputeModal(true)}
                variant="outline"
                className="border-red-500/30 text-red-400 hover:bg-red-500/10 hover:text-red-300 rounded-xl text-xs"
              >
                ⚖️ Raise Dispute
              </Button>
            )}
          </div>

          {/* Active Timelock Countdown Banners for Submitted Milestones */}
          {project.milestones
            ?.filter((m) => m.status === 'submitted')
            .map((submittedM) => (
              <TimelockCountdownBanner
                key={`timelock-${submittedM.id}`}
                milestone={submittedM}
                project={project}
                onApprove={(m) => setActiveApproveModal(m)}
                onRequestRevision={(m) => {
                  setActiveRevisionModal(m);
                }}
              />
            ))}

          {!project.milestones || project.milestones.length === 0 ? (
            <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-10 text-center flex flex-col items-center justify-center">
              <p className="text-slate-300 font-medium">No milestones created for this project.</p>
            </div>
          ) : (
            <div className="grid gap-4 relative">
              {project.milestones
                .sort((a, b) => a.milestone_index - b.milestone_index)
                .map((m, idx) => (
                  <React.Fragment key={m.id || idx}>
                    {/* Drop indicator line above card when dragging over */}
                    {editableMilestones &&
                      dragOverIndex === idx &&
                      draggedIndex !== null &&
                      draggedIndex !== idx && (
                        <div
                          className="absolute left-0 right-0 h-2 -top-1 pointer-events-none"
                          style={{ zIndex: 50 }}
                          aria-hidden="true"
                        >
                          <div
                            className="h-full w-full rounded-t-xl"
                            style={{
                              background:
                                'linear-gradient(90deg, transparent, #3b82f6, transparent)',
                              boxShadow: '0 0 12px 2px #3b82f6, 0 0 24px 4px #3b82f640',
                              opacity: reduceMotion ? 1 : 0.9,
                              transform: reduceMotion ? 'none' : 'scaleY(1.5)',
                              transition: reduceMotion
                                ? 'none'
                                : 'transform 120ms ease-out, opacity 120ms ease-out',
                            }}
                          />
                        </div>
                      )}
                    {/* Milestone card with drag-and-drop */}
                    <div
                      key={m.id || idx}
                      draggable={editableMilestones}
                      onDragStart={(e) => handleDragStart(e, idx)}
                      onDragOver={(e) => handleDragOver(e, idx)}
                      onDragLeave={handleDragLeave}
                      onDrop={(e) => handleDrop(e, idx)}
                      onDragEnd={handleDragEnd}
                      className={`bg-slate-900/80 border border-slate-800 rounded-2xl p-6 hover:border-slate-700 transition-all shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative ${
                        editableMilestones && draggedIndex === idx && !reduceMotion
                          ? 'scale-[1.02] shadow-[0_0_24px_#3b82f680] ring-1 ring-blue-500/40 z-10'
                          : ''
                      }`}
                      style={{
                        transition:
                          editableMilestones && !reduceMotion
                            ? 'transform 150ms ease-out, box-shadow 150ms ease-out, border-color 150ms ease-out'
                            : 'none',
                        opacity:
                          editableMilestones &&
                          draggedIndex !== null &&
                          draggedIndex !== idx &&
                          !reduceMotion
                            ? 0.6
                            : 1,
                      }}
                    >
                      <div className="space-y-2 flex-1">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="w-7 h-7 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 text-xs font-bold flex items-center justify-center">
                            #{idx + 1}
                          </span>
                          <h3 className="text-lg font-bold text-white">{m.title}</h3>

                          <span
                            className={`text-[11px] font-semibold px-2.5 py-0.5 rounded border uppercase tracking-wider ${
                              m.status === 'approved'
                                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                : m.status === 'submitted'
                                  ? 'bg-blue-500/10 text-blue-400 border-blue-500/20'
                                  : m.status === 'in_revision'
                                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                    : m.status === 'disputed'
                                      ? 'bg-red-500/10 text-red-400 border-red-500/20'
                                      : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {m.status === 'in_revision' ? 'In Revision' : m.status}
                          </span>

                          {m.status === 'submitted' && (
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/30 flex items-center gap-1">
                              <span>⏳</span>
                              <span>Review Period Active (7-Day Auto-Release)</span>
                            </span>
                          )}

                          {m.status === 'in_revision' && (
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                              <span>🔄</span>
                              <span>Revision In Progress (Timelock Paused)</span>
                            </span>
                          )}

                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                            {m.revisions_remaining ?? m.revision_limit ?? 2} revisions remaining
                          </span>
                        </div>

                        {m.description && (
                          <p className="text-sm text-slate-400 pl-10">{m.description}</p>
                        )}

                        {m.deliverable_hash && (
                          <div className="pl-10 pt-1 text-xs text-indigo-300 flex items-center gap-2 flex-wrap">
                            <span className="text-slate-500 font-medium">Deliverable Hash:</span>
                            <CryptoId
                              value={m.deliverable_hash}
                              prefix="🔒 "
                              title={m.deliverable_hash}
                              className="bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800 truncate max-w-sm"
                            />
                          </div>
                        )}

                        {m.deliverable_url && (
                          <div className="pl-10 pt-1 flex flex-wrap items-center gap-2">
                            <div className="text-xs text-indigo-400 flex items-center gap-2">
                              <span className="text-slate-500 font-medium">Deliverable Link:</span>
                              {toSafeExternalUrl(m.deliverable_url) ? (
                                <a
                                  href={toSafeExternalUrl(m.deliverable_url) || '#'}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="underline hover:text-indigo-300 truncate max-w-xs font-mono text-[11px]"
                                >
                                  {m.deliverable_url}
                                </a>
                              ) : (
                                <span className="text-red-400 text-[11px] font-semibold flex items-center gap-1">
                                  <span aria-hidden="true">⚠️</span>
                                  Invalid URL
                                </span>
                              )}
                            </div>
                            {toSafeExternalUrl(m.deliverable_url) && (
                              <GitDeliverableBadge
                                url={m.deliverable_url}
                                commitHash={m.deliverable_hash}
                              />
                            )}
                          </div>
                        )}

                        {m.deliverable_notes && (
                          <div className="pl-10 pt-1">
                            <DeliverableChecksums notes={m.deliverable_notes} />
                          </div>
                        )}

                        {m.revision_note && m.status === 'in_revision' && (
                          <div className="pl-10 pt-2 text-xs text-amber-300/90 bg-amber-950/30 p-3 rounded-xl border border-amber-500/30">
                            <strong className="text-amber-400 block mb-0.5 flex items-center gap-1">
                              <span>📝</span> Revision Feedback:
                            </strong>
                            <span>{m.revision_note}</span>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-4 pl-10 pt-1 text-xs text-slate-500 font-medium">
                          {m.deliverable_type && (
                            <span>
                              Deliverable:{' '}
                              <strong className="text-slate-300">{m.deliverable_type}</strong>
                            </span>
                          )}
                          {m.due_date && (
                            <span>
                              Due:{' '}
                              <strong className="text-slate-300">
                                {new Date(m.due_date).toLocaleDateString()}
                              </strong>
                            </span>
                          )}
                          {m.submitted_at && (
                            <span>
                              Submitted:{' '}
                              <strong className="text-slate-300">
                                {new Date(m.submitted_at).toLocaleDateString()}
                              </strong>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Right side: Amount & Action Buttons */}
                      <div className="flex flex-row lg:flex-col items-center lg:items-end justify-between lg:justify-center border-t lg:border-t-0 lg:border-l border-slate-800 pt-4 lg:pt-0 lg:pl-6 gap-3 shrink-0">
                        <div className="text-left lg:text-right">
                          <span className="text-xs text-slate-500 font-medium block">
                            Milestone Amount
                          </span>
                          <span className="text-xl font-bold text-indigo-400">
                            {m.amount} {tokenSymbol}
                          </span>
                        </div>

                        {/* On-Chain Action Controls */}
                        <div className="flex items-center gap-2 flex-wrap justify-end">
                          {/* Freelancer Submit / Resubmit Button */}
                          {(m.status === 'pending' || m.status === 'in_revision') && (
                            <Button
                              onClick={() => setActiveDeliverableModal(m)}
                              className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold px-4 py-2"
                            >
                              {m.status === 'in_revision'
                                ? 'Submit Revised Work 🚀'
                                : 'Submit Work 🚀'}
                            </Button>
                          )}

                          {/* Client Review & Approval Controls */}
                          {m.status === 'submitted' && (
                            <div className="flex items-center gap-2 flex-wrap justify-end">
                              <Button
                                onClick={() => setActiveApproveModal(m)}
                                className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold px-4 py-2 shadow-lg shadow-emerald-600/20"
                              >
                                Approve & Release 💰
                              </Button>

                              {(m.revisions_remaining ?? m.revision_limit ?? 2) > 0 ? (
                                <Button
                                  onClick={() => setActiveRevisionModal(m)}
                                  variant="outline"
                                  className="border-amber-500/40 text-amber-400 hover:bg-amber-500/10 rounded-xl text-xs font-semibold px-3 py-2"
                                >
                                  Request Revision 🔄
                                </Button>
                              ) : (
                                <span className="text-[11px] text-slate-500 italic px-2">
                                  0 revisions left
                                </span>
                              )}

                              {(() => {
                                const isTimelockExpired = m.submitted_at
                                  ? nowMs >=
                                    new Date(m.submitted_at).getTime() + 7 * 24 * 60 * 60 * 1000
                                  : m.auto_release_at
                                    ? nowMs >= new Date(m.auto_release_at).getTime()
                                    : false;
                                return isTimelockExpired ? (
                                  <Button
                                    onClick={() => handleAutoReleaseMilestone(m)}
                                    className="bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-semibold px-3 py-2 shadow-lg shadow-amber-600/20"
                                    title="7-day review timelock expired: anyone can trigger self-executing release on-chain"
                                  >
                                    ⚡ Claim Timelock Release
                                  </Button>
                                ) : null;
                              })()}
                            </div>
                          )}

                          {m.status === 'approved' && (
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <span className="text-xs font-bold text-emerald-400 bg-emerald-500/10 px-3 py-1.5 rounded-xl border border-emerald-500/20 flex items-center gap-1.5">
                                <span>✓</span> Released On-Chain
                              </span>
                              <MilestoneCertificateButton
                                project={project}
                                milestone={m}
                                txHash={project.tx_hash}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </React.Fragment>
                ))}
            </div>
          )}
        </div>
      </div>

      {/* MODAL 1: Freelancer Submit Deliverable Modal */}
      {activeDeliverableModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-5 shadow-2xl">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-indigo-400">
                Milestone #{activeDeliverableModal.milestone_index + 1} Deliverable
              </span>
              <h3 className="text-xl font-bold text-white mt-1">{activeDeliverableModal.title}</h3>
              <p className="text-xs text-slate-400 mt-1">
                Submitting this deliverable invokes{' '}
                <code className="text-indigo-300">submit_milestone</code> on the Soroban smart
                contract, starting the 7-day client review timelock.
              </p>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1.5 flex justify-between items-center">
                  <span>Cryptographic Deliverable Hash (IPFS CID or SHA-256)</span>
                  <button
                    type="button"
                    onClick={async () => {
                      const h = await computeDeliverableHash(
                        deliverableUrl ||
                          deliverableNotes ||
                          `milestone-${activeDeliverableModal.id}`
                      );
                      setDeliverableHash(h);
                    }}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 underline font-normal"
                  >
                    Auto-calculate SHA-256
                  </button>
                </label>
                <input
                  type="text"
                  value={deliverableHash}
                  onChange={(e) => setDeliverableHash(e.target.value)}
                  placeholder="bafybeic... or sha256 hex (auto-generated if left blank)"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 font-mono tracking-tight text-xs focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <GitRepoMilestoneConnector
                  initialUrl={deliverableUrl}
                  onConnectorChange={({ url, metadata, isValid }) => {
                    setDeliverableUrl(url);
                    if (isValid && metadata) {
                      setDeliverableHash(metadata.latestCommitHash);
                    }
                  }}
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Submission Notes & Completion Summary
                </label>
                <textarea
                  rows={3}
                  value={deliverableNotes}
                  onChange={(e) => setDeliverableNotes(e.target.value)}
                  placeholder="Summarize the delivered components, tests passed, and verification steps..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {(activeDeliverableModal.deliverable_notes || deliverableNotes) && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowDeliverableDiff((v) => !v)}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 underline font-semibold"
                  >
                    {showDeliverableDiff
                      ? 'Hide revision diff'
                      : 'Compare with previous submission'}
                  </button>
                  {showDeliverableDiff && (
                    <div className="mt-2">
                      <DeliverableDiffViewer
                        previousText={activeDeliverableModal.deliverable_notes || ''}
                        currentText={deliverableNotes}
                        previousLabel="Previous deliverable"
                        currentLabel="New submission"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <Button
                variant="outline"
                onClick={() => {
                  setActiveDeliverableModal(null);
                  setDeliverableHash('');
                  setDeliverableUrl('');
                  setDeliverableNotes('');
                  setShowDeliverableDiff(false);
                }}
                className="border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSubmitDeliverable}
                className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold px-5"
              >
                Sign & Submit via Freighter ↗
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1b: Client Request Revision Modal (#153) */}
      <RequestRevisionModal
        key={activeRevisionModal?.id || 'closed-revision'}
        isOpen={Boolean(activeRevisionModal)}
        milestone={activeRevisionModal}
        tokenSymbol={tokenSymbol}
        isSubmitting={txState.isOpen}
        onClose={() => setActiveRevisionModal(null)}
        onSubmit={handleRequestRevision}
      />

      {/* MODAL 2: Client Approve Milestone Modal */}
      {activeApproveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-5 shadow-2xl">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                Release Milestone Payment
              </span>
              <h3 className="text-xl font-bold text-white mt-1">{activeApproveModal.title}</h3>
              <p className="text-xs text-slate-400 mt-1">
                Approving this milestone will execute{' '}
                <code className="text-emerald-300">approve_milestone</code> on Stellar, immediately
                releasing locked tokens to the freelancer wallet.
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between text-slate-300">
                <span>Release Amount:</span>
                <span className="font-bold text-emerald-400 text-sm">
                  {activeApproveModal.amount} {tokenSymbol}
                </span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Recipient Freelancer:</span>
                {project.freelancer_address ? (
                  <CryptoId
                    value={project.freelancer_address}
                    head={8}
                    tail={6}
                    className="text-slate-400"
                  />
                ) : (
                  <span className="text-slate-400">Designated Freelancer</span>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <Button
                variant="outline"
                onClick={() => setActiveApproveModal(null)}
                className="border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleApproveMilestone}
                className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold px-5"
              >
                Confirm On-Chain Release ↗
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: Fund Escrow on Soroban Modal */}
      {showFundEscrowModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-5 shadow-2xl">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-indigo-400">
                Soroban Smart Contract Funding
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Lock Escrow Deposit</h3>
              <p className="text-xs text-slate-400 mt-1">
                Deposit {project.budget} {tokenSymbol} into the TrustPay Soroban escrow contract on
                Stellar Testnet.
              </p>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Designated Freelancer Stellar Address (G...)
                </label>
                <input
                  type="text"
                  value={fundFreelancerAddress}
                  onChange={(e) => setFundFreelancerAddress(e.target.value)}
                  placeholder="G..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 font-mono tracking-tight text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5 text-slate-400">
                <div className="flex justify-between">
                  <span>Contract Target:</span>
                  <CryptoId
                    value={DEFAULT_ESCROW_CONTRACT_ID}
                    title={DEFAULT_ESCROW_CONTRACT_ID}
                    className="text-indigo-300 truncate max-w-[200px]"
                  />
                </div>
                <div className="flex justify-between">
                  <span>Total Escrow Deposit:</span>
                  <span className="font-bold text-white">
                    {project.budget} {tokenSymbol}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Milestones Count:</span>
                  <span className="text-slate-300">{project.milestones?.length || 1}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <Button
                variant="outline"
                onClick={() => setShowFundEscrowModal(false)}
                className="border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleFundEscrowOnChain}
                className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold px-5"
              >
                Sign & Lock Escrow ↗
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: Raise Dispute Modal */}
      {activeDisputeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-red-500/30 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-5 shadow-2xl">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-red-400">
                Formal Arbitration Request
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Initiate Dispute on Stellar</h3>
              <p className="text-xs text-slate-400 mt-1">
                Calling <code className="text-red-300">raise_dispute</code> transitions the smart
                contract to Disputed, freezing unreleased funds until the arbiter rules.
              </p>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Reason for Dispute
                </label>
                <textarea
                  rows={3}
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="Detail the failure to deliver agreed specifications, missed deadlines, or communication breakdown..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 focus:outline-none focus:border-red-500"
                />
              </div>
              <DisputeEvidenceAttachments />
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <Button
                variant="outline"
                onClick={() => setActiveDisputeModal(false)}
                className="border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleRaiseDispute}
                className="bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold px-5"
              >
                Sign & Raise Dispute ↗
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 5: Arbiter Resolve Dispute Modal */}
      {activeResolveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-lg w-full space-y-5 shadow-2xl">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                Arbiter Settlement Verdict
              </span>
              <h3 className="text-xl font-bold text-white mt-1">Resolve Escrow Allocation</h3>
              <p className="text-xs text-slate-400 mt-1">
                Enter the settlement amounts. Total allocation cannot exceed the project budget (
                {project.budget} {tokenSymbol}).
              </p>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Client Refund Amount ({tokenSymbol})
                </label>
                <input
                  type="number"
                  value={resolveClientAmount}
                  onChange={(e) =>
                    setResolveClientAmount(e.target.value === '' ? '' : Number(e.target.value))
                  }
                  placeholder="Amount refunded to client"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Freelancer Payout Amount ({tokenSymbol})
                </label>
                <input
                  type="number"
                  value={resolveFreelancerAmount}
                  onChange={(e) =>
                    setResolveFreelancerAmount(e.target.value === '' ? '' : Number(e.target.value))
                  }
                  placeholder="Amount paid to freelancer"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
              <Button
                variant="outline"
                onClick={() => setActiveResolveModal(false)}
                className="border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleResolveDispute}
                className="bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold px-5"
              >
                Execute Ruling on Stellar ↗
              </Button>
              <Button
                onClick={handleResolveDisputeSep07}
                variant="outline"
                className="border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/10 rounded-xl text-xs font-bold px-5"
                title="Sign with a mobile wallet via SEP-0007 QR code — no browser extension needed"
              >
                Sign via Mobile QR
              </Button>
            </div>
          </div>
        </div>
      )}

      {sep07Modal}
      {project.contract_id && <SorobanEventStreamDrawer contractId={project.contract_id} />}

      {/* TRANSACTION PROGRESS OVERLAY MODAL */}
      {txState.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
            {txState.stage === 'error' ? (
              <div className="w-14 h-14 bg-red-500/10 text-red-400 border border-red-500/20 rounded-2xl flex items-center justify-center mx-auto text-2xl">
                ✕
              </div>
            ) : txState.stage === 'success' ? (
              <div className="w-14 h-14 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 rounded-2xl flex items-center justify-center mx-auto text-2xl">
                ✓
              </div>
            ) : (
              <div className="w-14 h-14 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-2xl flex items-center justify-center mx-auto">
                <div className="w-6 h-6 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin"></div>
              </div>
            )}

            <h3 className="text-lg font-bold text-white capitalize">
              {txState.stage === 'simulating' && 'Simulating Contract Call...'}
              {txState.stage === 'signing' && 'Awaiting Wallet Signature...'}
              {txState.stage === 'submitting' && 'Broadcasting to Stellar...'}
              {txState.stage === 'polling' && 'Confirming on Ledger...'}
              {txState.stage === 'success' && 'Transaction Confirmed!'}
              {txState.stage === 'error' && 'Transaction Error'}
              {txState.stage === 'preparing' && 'Preparing Transaction...'}
            </h3>

            <p className="text-xs text-slate-400 leading-relaxed max-w-xs mx-auto">
              {txState.error || txState.message}
            </p>

            {txState.txHash && (
              <a
                href={getStellarExplorerUrl(txState.txHash, 'tx')}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-indigo-400 hover:text-indigo-300 underline block pt-1"
              >
                View on Stellar.Expert (<CryptoId value={txState.txHash} head={8} tail={0} />) ↗
              </a>
            )}

            {(txState.stage === 'success' || txState.stage === 'error') && (
              <Button
                onClick={() => setTxState((prev) => ({ ...prev, isOpen: false }))}
                className="mt-2 w-full bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs py-2"
              >
                Close
              </Button>
            )}

            {txState.stage === 'polling' && txState.txHash && (
              <Button
                variant="outline"
                onClick={() => {
                  // In a real implementation, we'd retrieve the innerTxXdr from storage
                  // For now, we'll use a placeholder that would be replaced with actual XDR
                  const stalledTx = {
                    id: `speedup-${txState.txHash}`,
                    innerTxXdr: txState.txHash || '', // Placeholder - actual implementation would store XDR
                    description: 'Pending Transaction',
                    submittedAt: new Date(Date.now() - 20000).toISOString(),
                    projectId: projectId,
                  };
                  setStalledTransaction(stalledTx);
                }}
                className="mt-2 w-full border-rose-500/30 text-rose-400 hover:bg-rose-500/10 rounded-xl text-xs py-2"
              >
                ⚡ Speed Up Transaction
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Encrypted P2P Milestone Review Call (#304) */}
      <MilestoneReviewCallModal
        isOpen={showReviewCall}
        onClose={() => setShowReviewCall(false)}
        project={project}
        localAddress={address}
      />

      {lightboxImage && (
        <ImageLightboxModal
          imageUrl={lightboxImage.url}
          imageAlt={lightboxImage.name}
          onClose={() => setLightboxImage(null)}
          onAnnotatedExport={({ blob, filename }) => {
            downloadBlob(blob, filename);
            toast.success('Sanitized copy downloaded');
          }}
        />
      )}

      {/* Contract Transparency & Security Inspector */}
      <ContractSecurityModal
        isOpen={showSecurityModal}
        onClose={() => setShowSecurityModal(false)}
        contractId={project.contract_id || DEFAULT_ESCROW_CONTRACT_ID}
      />

      {/* Mutual Cancellation & Refund Split Negotiation */}
      <MutualCancellationModal
        isOpen={showMutualCancelModal}
        onClose={() => setShowMutualCancelModal(false)}
        project={project}
        onUpdated={fetchProject}
      />

      <SorobanResourceInspectorModal
        transaction={inspectorTransaction}
        onClose={handleInspectorClose}
        onProceed={handleInspectorProceed}
      />

      <TransactionSpeedUpModal
        stalledTx={stalledTransaction}
        onClose={() => setStalledTransaction(null)}
        onSuccess={(newTxHash) => {
          setStalledTransaction(null);
          setTxState((prev) => ({ ...prev, stage: 'success', txHash: newTxHash }));
        }}
      />

      {/* Project Review Modal (#312) */}
      <ProjectReviewModal
        isOpen={showReviewModal}
        onClose={() => {
          setShowReviewModal(false);
          setReviewContext(null);
        }}
        projectId={projectId}
        projectTitle={project?.title || ''}
        revieweeAddress={reviewContext?.revieweeAddress || ''}
        revieweeRole={reviewContext?.revieweeRole || 'freelancer'}
        reviewerRole={reviewContext?.reviewerRole || 'client'}
        onSubmit={async (review) => {
          const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
          const res = await authFetch(`${apiUrl}/api/projects/${projectId}/reviews`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(review),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => null);
            throw new Error(body?.error || 'Failed to submit review');
          }
          setShowReviewModal(false);
          setReviewContext(null);
          toast.success('Review submitted successfully!');
          void fetchProject();
        }}
      />
    </div>
  );
}
