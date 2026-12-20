'use client';

import React, { useState, useEffect, useRef } from 'react';
import NumberRoll from './NumberRoll';
import { toast } from 'sonner';
import { Pagination } from './Pagination';
import { getPagination } from '@/lib/pagination';
import { useRouter } from 'next/navigation';
import { useWalletStore, canSubmitProposal, canRaiseDispute } from '@/store/walletStore';
import { raiseDisputeOnChain } from '@/lib/soroban';
import { authFetch, buildProjectsQuery } from '@/lib/api';
import { AccessibleModal } from '@/components/a11y/AccessibleModal';

import { Milestone, Project, Proposal } from '@/types';
import { ImageLightboxModal } from './ImageLightboxModal';
import { MilestoneSubmitModal } from './MilestoneSubmitModal';
import { ProjectChatModal } from './ProjectChatModal';
import { ProjectCardSkeletonList, ProposalSkeletonList } from '@/components/skeletons';
import { DownloadReceiptButton } from '@/components/DownloadReceiptButton';
import { MilestoneCertificateButton } from '@/components/MilestoneCertificateButton';
import { ShareMilestoneButton } from '@/components/ShareableMilestoneCard';
import { ProjectFilterBar } from '@/components/ProjectFilterBar';
import { CryptoId } from '@/components/ui/CryptoId';
import { usePersistentTab, usePersistentFilter } from '@/hooks/usePersistentTab';
import { triggerCelebrationConfetti } from '@/lib/confetti';
import { ProjectActionsDropdown } from '@/components/ProjectActionsDropdown';
import { ConfirmModal } from '@/components/ConfirmModal';
import { CurrencyConverterWidget } from '@/components/CurrencyConverterWidget';
import {
  CounterOfferSummary,
  ProposalCounterOfferModal,
} from '@/components/ProposalCounterOfferModal';
import type { CounterOffer } from '@/lib/counter-offer';
import { TaxExportModal } from '@/components/TaxExportModal';

export function FreelancerDashboard() {
  const router = useRouter();
  const { address, activeRole } = useWalletStore();
  const [activeTab, setActiveTab] = usePersistentTab<'explore' | 'proposals' | 'jobs'>({
    key: 'freelancer_active_tab',
    defaultTab: 'explore',
    allowedTabs: ['explore', 'proposals', 'jobs'] as const,
    walletAddress: address,
  });
  const [loading, setLoading] = useState(true);
  const [showTaxExport, setShowTaxExport] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name?: string } | null>(null);

  // Dispute confirmation (ConfirmModal)
  const [disputeTarget, setDisputeTarget] = useState<Project | null>(null);

  const getDisputeBlockReason = (proj: Project): string | undefined => {
    if (proj.project_id_onchain === undefined || proj.project_id_onchain === null) {
      return 'No on-chain escrow to dispute yet';
    }
    if (proj.status === 'disputed') return 'A dispute is already open';
    if (proj.status === 'completed') return 'Completed projects cannot be disputed';
    if (!canRaiseDispute(proj, address)) return 'Only the client or assigned freelancer can raise a dispute';
    return undefined;
  };

  const handleConfirmDispute = async () => {
    if (!disputeTarget) return;
    if (!address) {
      toast.error('Please connect your wallet first.');
      return;
    }
    try {
      await raiseDisputeOnChain({
        callerAddress: address,
        projectIdOnChain: disputeTarget.project_id_onchain as number | string | bigint,
      });
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      await authFetch(`${apiUrl}/api/projects/${disputeTarget.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'disputed' }),
      });
      toast.warning('Dispute raised! Funds are frozen until an arbiter rules.');
      setDisputeTarget(null);
      fetchBackendProjects();
    } catch (err: any) {
      toast.error(`Dispute failed: ${err?.message || err}`);
    }
  };

  // Counter-offer renegotiation (#150)
  const [reCounterTarget, setReCounterTarget] = useState<Proposal | null>(null);
  const [counterOfferSubmitting, setCounterOfferSubmitting] = useState(false);

  // Chat Modal State
  const [chatModalState, setChatModalState] = useState<{
    isOpen: boolean;
    projectId: string;
    projectTitle: string;
    senderAddress: string;
    receiverAddress: string;
    recipientRoleLabel: string;
  }>({
    isOpen: false,
    projectId: '',
    projectTitle: '',
    senderAddress: '',
    receiverAddress: '',
    recipientRoleLabel: 'Client',
  });

  // Selected project for proposal modal
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [proposalWalletAddress, setProposalWalletAddress] = useState('');
  const [proposalCoverNote, setProposalCoverNote] = useState('');
  const [proposalPortfolioUrl, setProposalPortfolioUrl] = useState('');
  const [isSubmittingProposal, setIsSubmittingProposal] = useState(false);

  // Selected project for Project Details Modal
  const [viewingProjectDetails, setViewingProjectDetails] = useState<Project | null>(null);

  // Milestone submission modal state
  const [submittingMilestone, setSubmittingMilestone] = useState<{ project: Project; milestone: Milestone } | null>(null);

  // Search and Category filters (persisted in sessionStorage)
  const [searchQuery, setSearchQuery] = usePersistentFilter<string>('freelancer_search', '', address);
  const [selectedCategory, setSelectedCategory] = usePersistentFilter<string>('freelancer_category', 'All', address);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const listRef = useRef<HTMLDivElement>(null);
  const projectRequest = useRef(0);
  const projectAbort = useRef<AbortController | null>(null);
  const [totalProjects, setTotalProjects] = useState(0);

  // Debounce text search by 250ms before it is sent to the server
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);
  useEffect(() => () => projectAbort.current?.abort(), []);

  // Open Apply Modal and pre-fill wallet address
  const handleOpenApplyModal = (proj: Project) => {
    const check = canSubmitProposal(proj, address, activeRole);
    if (!check.allowed) {
      toast.error(check.reason || 'You cannot apply to your own escrow');
      return;
    }
    setSelectedProject(proj);
    setProposalWalletAddress(address || '');
    setProposalCoverNote('');
    setProposalPortfolioUrl('');
  };

  // Opens the rich deliverable submission modal for an accepted proposal
  const handleOpenSubmitModal = (prop: Proposal) => {
    const targetProject = projects.find((p) => p.id === prop.project_id);
    const project: Project = targetProject || {
      id: prop.project_id,
      title: prop.project_title || 'Freelance Project',
      description: '',
      category: 'General',
      budget: prop.budget,
      status: 'in_progress',
      token: 'USDC',
    };
    const milestone: Milestone = (project.milestones || []).find(
      (m) => m.status === 'pending' || m.status === 'in_revision' || m.status === 'submitted'
    ) || {
      id: `${prop.id}-milestone-0`,
      project_id: prop.project_id,
      milestone_index: 0,
      title: 'Project Deliverable',
      description: 'Final deliverable for this engagement',
      amount: prop.budget,
      status: 'pending',
    };
    setSubmittingMilestone({ project, milestone });
  };

  // Helper to render action button or status badge for a project
  const renderProjectActionBadge = (proj: Project, isModal = false) => {
    const clientAddr = proj.client_address || (proj as any).client?.stellar_address || (proj as any).client;
    const isOwnProject = Boolean(clientAddr && address && clientAddr.toLowerCase() === address.toLowerCase());
    if (isOwnProject) {
      return (
        <span
          data-testid="own-project-badge"
          className={
            isModal
              ? "px-5 py-2.5 bg-[#27272a] text-[#a1a1aa] border border-[#3f3f46] text-xs font-semibold rounded-xl flex items-center gap-1.5 shadow-md cursor-not-allowed"
              : "px-3.5 py-1.5 bg-[#27272a] text-[#a1a1aa] border border-[#3f3f46] text-xs font-semibold rounded-xl flex items-center gap-1 cursor-not-allowed"
          }
        >
          <span>Owner (Client)</span>
        </span>
      );
    }
    const existingProposal = proposals.find((p) => p.project_id === proj.id) ||
      (proj.applicants || []).find((a: any) => a.stellar_address === address || a.freelancer_address === address) ||
      (proj.proposals || []).find((p: any) => p.freelancer_address === address || p.stellar_address === address);

    if (existingProposal) {
      if (existingProposal.status === 'accepted' || existingProposal.status === 'granted') {
        const clientAddr = proj.client_address || (proj as any).client?.stellar_address || '';
        return (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (isModal) setViewingProjectDetails(null);
                setChatModalState({
                  isOpen: true,
                  projectId: proj.id,
                  projectTitle: proj.title,
                  senderAddress: address || '',
                  receiverAddress: clientAddr,
                  recipientRoleLabel: 'Client',
                });
              }}
              className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-md transition-all active:scale-95 flex items-center gap-1.5"
            >
              <span>💬 Chat with Client</span>
            </button>
            {proj.milestones?.some((milestone) => milestone.status === 'approved') && (
              <MilestoneCertificateButton
                project={proj}
                milestone={proj.milestones?.find((milestone) => milestone.status === 'approved')}
                txHash={proj.tx_hash}
              />
            )}
            <DownloadReceiptButton project={proj} />
            <ShareMilestoneButton project={proj} />
            <span className={isModal 
              ? "px-5 py-2.5 bg-[#052e16] text-[#22c55e] border border-[#14532d] text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md"
              : "px-3.5 py-1.5 bg-[#052e16] text-[#22c55e] border border-[#14532d] text-xs font-bold rounded-xl flex items-center gap-1"
            }>
              <span>Application Accepted ✓</span>
            </span>
          </div>
        );
      }
      if (existingProposal.status === 'pending') {
        return (
          <span className={isModal 
            ? "px-5 py-2.5 bg-[#451a03] text-[#f97316] border border-[#78350f] text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md"
            : "px-3.5 py-1.5 bg-[#451a03] text-[#f97316] border border-[#78350f] text-xs font-bold rounded-xl flex items-center gap-1"
          }>
            <span>Applied (Pending Review)</span>
          </span>
        );
      }
      if (existingProposal.status === 'denied' || existingProposal.status === 'rejected') {
        return (
          <span className={isModal 
            ? "px-5 py-2.5 bg-[#450a0a] text-[#f87171] border border-[#7f1d1d] text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md"
            : "px-3.5 py-1.5 bg-[#450a0a] text-[#f87171] border border-[#7f1d1d] text-xs font-bold rounded-xl flex items-center gap-1"
          }>
            <span>Application Denied ✕</span>
          </span>
        );
      }
    }

    // Check if project is assigned to someone else
    const isAssigned = proj.status === 'in_progress' || 
      (proj.status as string) === 'in progress' || 
      proj.status === 'completed' || 
      Boolean((proj as any).freelancer_id) || 
      (proj.applicants || []).some((a: any) => a.status === 'accepted' || a.status === 'granted' || a.granted) ||
      (proj.proposals || []).some((p: any) => p.status === 'accepted' || p.status === 'granted');

    if (isAssigned) {
      return (
        <span className={isModal 
          ? "px-5 py-2.5 bg-[#1e1b4b] text-[#818cf8] border border-[#3730a3] text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md"
          : "px-3.5 py-1.5 bg-[#1e1b4b] text-[#818cf8] border border-[#3730a3] text-xs font-bold rounded-xl flex items-center gap-1"
        }>
          <span>Assigned to Freelancer ✓</span>
        </span>
      );
    }

    // Unassigned open project
    if (isModal) {
      return (
        <button
          type="button"
          onClick={() => {
            setViewingProjectDetails(null);
            handleOpenApplyModal(proj);
          }}
          className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg transition-all active:scale-95 flex items-center gap-1.5"
        >
          <span>Apply for this Project</span>
          <span>↗</span>
        </button>
      );
    }

    return (
      <button
        onClick={() => handleOpenApplyModal(proj)}
        className="px-3.5 py-1.5 sm:px-4 sm:py-2 text-xs font-bold rounded-xl border bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-500 shadow-md active:scale-95 transition-all flex items-center gap-1"
      >
        <span>Apply Now</span>
        <span>↗</span>
      </button>
    );
  };

  // Fetch real projects from backend
  const fetchBackendProjects = async (pageToFetch = currentPage, size = pageSize) => {
    const requestId = ++projectRequest.current;
    // Cancel any superseded in-flight request so a slow older response cannot overwrite newer results
    projectAbort.current?.abort();
    const controller = new AbortController();
    projectAbort.current = controller;
    setLoading(true);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const query = buildProjectsQuery(pageToFetch, size, { q: debouncedSearch, category: selectedCategory });
      const res = await fetch(`${apiUrl}/api/projects?${query}`, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (requestId !== projectRequest.current) return;
        const nextPage = getPagination(data.pagination?.totalProjects ?? 0, pageToFetch, size).page;
        if (data.pagination && nextPage !== pageToFetch) {
          await fetchBackendProjects(nextPage, size);
          return;
        }
        if (data.projects && Array.isArray(data.projects)) {
          const mapped: Project[] = data.projects.map((p: any) => ({
            id: p.id,
            title: p.title,
            description: p.description,
            category: p.category || 'Development',
            budget: Number(p.budget) || 0,
            token: p.token || 'USDC',
            token_address: p.token_address || undefined,
            deadline: p.deadline || '',
            client_address: p.client_id || 'GAUBK...NLSGV',
            status: p.status || 'open',
            files: p.files || [],
            attachments: p.attachments || [],
            yield_enabled: p.yield_enabled || false,
            estimated_yield: Number(p.estimated_yield) || 0,
            milestones: (p.milestones || []).map((m: any, idx: number) => ({
              id: m.id || String(m.milestone_index ?? idx),
              milestone_index: m.milestone_index ?? idx,
              title: m.title || `Milestone ${idx + 1}`,
              description: m.description || '',
              amount: Number(m.amount) || 0,
              status: m.status || 'pending',
              due_date: m.due_date || '',
              revision_limit: m.revision_limit ?? 0,
              deliverable_type: m.deliverable_type || ''
            }))
          }));

          setProjects(mapped);
        }
        if (data.pagination) {
          setCurrentPage(data.pagination.page);
          setPageSize(size);
          setTotalProjects(data.pagination.totalProjects);
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (requestId === projectRequest.current) toast.error('Could not load projects from backend');
    } finally {
      if (requestId === projectRequest.current) setLoading(false);
    }
  };

  // Fetch freelancer's submitted proposals from backend API
  const fetchMyProposals = async () => {
    if (!address) return;
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await fetch(`${apiUrl}/api/proposals/freelancer/${address}`);
      if (res.ok) {
        const data = await res.json();
        if (data.proposals && Array.isArray(data.proposals)) {
          const mapped: Proposal[] = data.proposals.map((p: any) => ({
            id: p.id,
            project_id: p.project_id,
            project_title: p.projects?.title || 'Escrow Project',
            stellar_address: p.freelancer_address,
            cover_note: p.cover_note,
            portfolio_url: p.portfolio_url || undefined,
            pitch: p.cover_note,
            budget: Number(p.projects?.budget) || 0,
            status: p.status || 'pending',
            created_at: new Date(p.created_at || Date.now()).toISOString().split('T')[0],
            counter_offer: p.counter_offer || null,
            negotiation_status: p.negotiation_status || 'none',
          }));
          setProposals(mapped);
        }
      }
    } catch (err) {
      // Graceful fallback
    }
  };

  // Any filter change refetches from page 1
  useEffect(() => {
    fetchBackendProjects(1);
  }, [address, debouncedSearch, selectedCategory]);

  useEffect(() => {
    fetchMyProposals();
  }, [address]);

  const handleSubmitCounterOffer = async (offer: CounterOffer) => {
    if (!reCounterTarget) return;
    if (!address) throw new Error('Please connect your freelancer wallet first');

    setCounterOfferSubmitting(true);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await authFetch(
        `${apiUrl}/api/proposals/${reCounterTarget.id}/counter-offer`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'counter',
            milestones: offer.milestones,
            note: offer.note,
            actor_address: address,
          }),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to send counter-offer');
      }
      await fetchMyProposals();
      setReCounterTarget(null);
    } finally {
      setCounterOfferSubmitting(false);
    }
  };

  const handleRespondToCounterOffer = async (
    action: 'accept' | 'decline',
    prop: Proposal
  ) => {
    if (!address) {
      toast.error('Please connect your freelancer wallet first');
      return;
    }

    setCounterOfferSubmitting(true);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await authFetch(`${apiUrl}/api/proposals/${prop.id}/counter-offer`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, actor_address: address }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Failed to ${action} counter-offer`);
      }
      toast.success(
        action === 'accept'
          ? 'Counter-offer accepted — agreed terms are locked into the project.'
          : 'Counter-offer declined. The original proposal remains active.'
      );
      await fetchMyProposals();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update the counter-offer');
    } finally {
      setCounterOfferSubmitting(false);
    }
  };

  // Projects are already filtered server-side via query params
  const filteredProjects = projects;

  // Handle Proposal Submission via Backend API
  const handleSubmitProposal = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!proposalWalletAddress.trim()) {
      toast.error('Please enter your Stellar wallet address');
      return;
    }

    if (!proposalCoverNote.trim()) {
      toast.error('Please enter your cover note');
      return;
    }

    if (!selectedProject) return;

    const check = canSubmitProposal(selectedProject, address, activeRole);
    if (!check.allowed) {
      toast.error(check.reason || 'You cannot apply to your own escrow');
      return;
    }

    setIsSubmittingProposal(true);

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await authFetch(`${apiUrl}/api/proposals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project_id: selectedProject.id,
          freelancer_address: proposalWalletAddress.trim(),
          cover_note: proposalCoverNote.trim(),
          portfolio_url: proposalPortfolioUrl.trim() || undefined,
        }),
      });

      const data = await res.json();

      if (res.ok && data.proposal) {
        const p = data.proposal;
        const newProp: Proposal = {
          id: p.id,
          project_id: selectedProject.id,
          project_title: selectedProject.title,
          stellar_address: p.freelancer_address,
          cover_note: p.cover_note,
          portfolio_url: p.portfolio_url || undefined,
          pitch: p.cover_note,
          budget: selectedProject.budget,
          status: p.status || 'pending',
          created_at: new Date(p.created_at || Date.now()).toISOString().split('T')[0],
        };

        setProposals((prev) => [newProp, ...prev]);

        toast.success('Application submitted successfully!');
        triggerCelebrationConfetti();
        setSelectedProject(null);
        setProposalCoverNote('');
        setProposalPortfolioUrl('');
        setActiveTab('proposals');
        fetchBackendProjects();
      } else {
        toast.error(data.error || 'Failed to submit application');
      }
    } catch (err) {
      toast.error('Could not connect to backend server');
    } finally {
      setIsSubmittingProposal(false);
    }
  };

  return (
    <div className="w-full min-h-screen bg-[#121212] text-[#f4f4f5] font-sans p-3 sm:p-6 md:p-10 transition-colors duration-200">
      <div className="max-w-4xl mx-auto space-y-5 sm:space-y-6">
        
        {/* Navigation Bar / Mode Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 sm:pb-4 border-b border-[#27272a]">
          <div className="flex items-center space-x-2 text-xs sm:text-base font-medium text-[#a1a1aa]">
            <span className="inline-flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-[#1e1b4b] text-[#818cf8]">
              <svg className="w-3.5 h-3.5 sm:w-4 sm:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
            </span>
            <span className="text-[#818cf8] font-bold">Freelancer</span>
            <span>—</span>
            <span className="text-white capitalize">
              {activeTab === 'explore' && 'explore projects'}
              {activeTab === 'proposals' && 'my proposals'}
              {activeTab === 'jobs' && 'active jobs'}
            </span>
          </div>

          <div className="flex items-center gap-2">
          <CurrencyConverterWidget portfolioItems={projects.map((p) => ({ amount: p.budget || 0, token: p.token || 'USDC' }))} />
          <button
            onClick={() => setShowTaxExport(true)}
            className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#18181b] border border-[#27272a] text-[#e4e4e7] hover:bg-[#27272a] transition-all"
            title="Export annual crypto income summary (CSV / PDF)"
          >
            🧾 Tax Export
          </button>
          <div className="flex items-center space-x-1 bg-[#18181b] p-1 rounded-xl border border-[#27272a]">
            <button
              onClick={() => setActiveTab('explore')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'explore'
                  ? 'bg-[#27272a] text-white shadow-sm'
                  : 'text-[#a1a1aa] hover:text-white hover:bg-[#27272a]/50'
              }`}
            >
              Explore Projects
            </button>
            <button
              onClick={() => setActiveTab('proposals')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeTab === 'proposals'
                  ? 'bg-[#27272a] text-white shadow-sm'
                  : 'text-[#a1a1aa] hover:text-white hover:bg-[#27272a]/50'
              }`}
            >
              My Proposals (<NumberRoll value={proposals.length} />)
            </button>
          </div>
          </div>
        </div>

        {/* VIEW 1: EXPLORE PROJECTS */}
        {activeTab === 'explore' && (
          <div ref={listRef} className="scroll-mt-6 bg-[#18181b] border border-[#27272a] rounded-2xl p-4 sm:p-6 md:p-8 shadow-2xl space-y-5 sm:space-y-6">
            
            {/* Dashboard Statistic Cards with Smooth NumberRoll Counter */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-[#121214] border border-[#27272a] rounded-xl p-4">
                <div className="text-xs text-[#a1a1aa] font-medium">Total Volume</div>
                <div className="text-xl sm:text-2xl font-black text-white mt-1">
                  <NumberRoll
                    value={projects.reduce((sum, p) => sum + (Number(p.budget) || 0), 0)}
                    prefix="$"
                    decimals={0}
                  />
                </div>
              </div>
              <div className="bg-[#121214] border border-[#27272a] rounded-xl p-4">
                <div className="text-xs text-[#a1a1aa] font-medium">Active Escrows</div>
                <div className="text-xl sm:text-2xl font-black text-indigo-400 mt-1">
                  <NumberRoll value={projects.length} />
                </div>
              </div>
              <div className="bg-[#121214] border border-[#27272a] rounded-xl p-4">
                <div className="text-xs text-[#a1a1aa] font-medium">Submitted Proposals</div>
                <div className="text-xl sm:text-2xl font-black text-emerald-400 mt-1">
                  <NumberRoll value={proposals.length} />
                </div>
              </div>
            </div>

            {/* Multi-Currency Portfolio Tracker (#307) */}
            <CurrencyConverterWidget />
            {/* Header & Filter Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <div>
                <h2 className="text-lg sm:text-xl md:text-2xl font-bold tracking-tight text-white flex items-center gap-1.5">
                  <span>Available Projects</span>
                  <span className="text-xs font-normal text-[#a1a1aa]">(<NumberRoll value={filteredProjects.length} />)</span>
                </h2>
                <p className="text-[11px] sm:text-xs md:text-sm text-[#a1a1aa] mt-0.5">
                  Apply for open escrows and submit your milestones.
                </p>
              </div>

              {/* Search & Category Filter */}
              <ProjectFilterBar
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                selectedCategory={selectedCategory}
                onCategoryChange={setSelectedCategory}
              />
            </div>

            {/* Project List */}
            {loading ? (
              <ProjectCardSkeletonList count={3} variant="freelancer" />
            ) : filteredProjects.length === 0 ? (
              <div className="text-center py-12 bg-[#1c1c20]/50 border border-[#27272a] rounded-xl">
                <p className="text-[#a1a1aa] text-sm">No open projects found matching criteria.</p>
              </div>
            ) : (
              <div className="space-y-3.5 sm:space-y-4">
                {filteredProjects.map((proj) => (
                  <div
                    key={proj.id}
                    onClick={() => setViewingProjectDetails(proj)}
                    className="group bg-[#1c1c20]/90 border border-[#27272a] hover:border-indigo-500/50 hover:bg-[#1e1e24] rounded-2xl p-4 sm:p-5 md:p-6 space-y-3.5 transition-all duration-200 cursor-pointer shadow-lg hover:shadow-indigo-500/5 relative"
                  >
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                          <span className="text-[9px] sm:text-[10px] font-bold px-2 py-0.5 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-md uppercase tracking-wider">
                            {proj.category}
                          </span>
                          {proj.deadline && (
                            <span className="text-[10px] sm:text-xs text-[#71717a]">
                              Deadline: {new Date(proj.deadline).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                            </span>
                          )}
                          <span className="text-[10px] text-indigo-400 opacity-0 group-hover:opacity-100 transition-opacity font-medium hidden sm:inline-block">
                            • Click to view details
                          </span>
                        </div>
                        <h3 className="text-sm sm:text-base md:text-lg font-bold text-white group-hover:text-indigo-300 transition-colors leading-snug">
                          {proj.title}
                        </h3>
                      </div>

                      {/* Right Action Block */}
                      <div className="flex items-center justify-between sm:justify-end gap-2.5 pt-1 sm:pt-0" onClick={(e) => e.stopPropagation()}>
                        <span className="text-xs sm:text-sm md:text-base font-extrabold text-[#22c55e] bg-[#052e16]/60 px-2.5 py-1 rounded-xl border border-[#14532d]/80">
                          {proj.budget} {proj.token || 'USDC'}
                        </span>
                        {renderProjectActionBadge(proj, false)}
                        <ProjectActionsDropdown
                          project={proj}
                          onView={() => setViewingProjectDetails(proj)}
                          onDispute={() => setDisputeTarget(proj)}
                          disputeDisabledReason={getDisputeBlockReason(proj)}
                        />
                      </div>
                    </div>

                    {/* Short Description */}
                    <p className="text-xs sm:text-sm text-[#a1a1aa] line-clamp-2 leading-relaxed">
                      {proj.description}
                    </p>

                    {/* Milestones list preview */}
                    {proj.milestones && proj.milestones.length > 0 && (
                      <div className="pt-3 border-t border-[#27272a]/60 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold text-[#71717a]">Milestones ({proj.milestones.length}):</span>
                        {proj.milestones.map((m, idx) => (
                          <span
                            key={m.id || idx}
                            className="text-[11px] bg-[#232326] text-[#e4e4e7] px-2.5 py-0.5 rounded-md border border-[#333338]"
                          >
                            {idx + 1}. {m.title} ({m.amount} {proj.token || 'USDC'})
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Files & Image Attachments */}
                    {((proj.attachments && proj.attachments.length > 0) || (proj.files && proj.files.length > 0)) && (
                      <div className="pt-3 border-t border-[#27272a]/60 space-y-2">
                        <span className="text-[11px] font-semibold text-[#71717a] block">Project Files & Attachments:</span>
                        <div className="flex flex-wrap items-center gap-2">
                          {(proj.files || proj.attachments || []).map((file: any, fIdx: number) => {
                            const fileUrl = typeof file === 'string' ? file : (file.file_url || file.file_name);
                            const fileName = typeof file === 'string' ? file : (file.file_name || 'File Attachment');
                            const isImage = typeof fileUrl === 'string' && (fileUrl.match(/\.(jpg|jpeg|png|gif|webp|svg)$/i) || fileUrl.startsWith('data:image'));

                            if (isImage) {
                              return (
                                <div
                                  key={fIdx}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setLightboxImage({ url: fileUrl, name: fileName });
                                  }}
                                  className="relative group/img cursor-pointer overflow-hidden rounded-xl border border-[#333338] hover:border-indigo-500 transition-all shadow-md"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={fileUrl}
                                    alt={fileName}
                                    className="w-14 h-14 object-cover transform group-hover/img:scale-110 transition-transform duration-200"
                                  />
                                  <div className="absolute inset-0 bg-black/50 opacity-0 group-hover/img:opacity-100 flex items-center justify-center text-white text-[10px] font-bold transition-opacity">
                                    🔍 Zoom
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <a
                                key={fIdx}
                                href={fileUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-[#232326] hover:bg-[#27272a] text-[#e4e4e7] text-xs rounded-xl border border-[#333338] transition-colors"
                              >
                                <span>📄</span>
                                <span className="truncate max-w-[140px]">{fileName}</span>
                              </a>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <Pagination
              totalItems={totalProjects}
              page={currentPage}
              pageSize={pageSize}
              itemLabel="projects"
              disabled={loading}
              scrollTarget={listRef}
              onPageChange={(page) => void fetchBackendProjects(page)}
              onPageSizeChange={(size) => void fetchBackendProjects(1, size)}
            />
          </div>
        )}

        {/* VIEW 2: MY PROPOSALS */}
        {activeTab === 'proposals' && (
          <div className="bg-[#18181b] border border-[#27272a] rounded-2xl p-6 sm:p-8 shadow-2xl space-y-6">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
              My Submitted Proposals
            </h2>

            {loading ? (
              <ProposalSkeletonList count={3} />
            ) : proposals.length === 0 ? (
              <div className="text-center py-12 bg-[#1c1c20]/40 rounded-xl border border-[#27272a]">
                <p className="text-sm text-[#a1a1aa]">You haven&apos;t submitted any proposals yet.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {proposals.map((prop) => (
                  <div
                    key={prop.id}
                    className="bg-[#1c1c20]/80 border border-[#27272a] rounded-xl p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                  >
                    <div className="space-y-2 max-w-xl">
                      <div className="flex items-center space-x-2">
                        <h3 className="text-base font-bold text-white">
                          {prop.project_title}
                        </h3>
                        <span className="text-xs text-[#71717a]">({prop.budget} {projects.find(p => p.id === prop.project_id)?.token || 'USDC'})</span>
                      </div>

                      {prop.stellar_address && (
                        <div className="text-xs text-[#a1a1aa] flex items-center space-x-1.5">
                          <span className="text-[#71717a]">Wallet:</span>
                          <CryptoId
                            value={prop.stellar_address}
                            className="text-[#e4e4e7] bg-[#232326] px-2 py-0.5 rounded border border-[#333338] break-all"
                          />
                        </div>
                      )}

                      <p className="text-xs sm:text-sm text-[#a1a1aa] leading-relaxed">
                        <span className="font-semibold text-[#e4e4e7] block mb-0.5">Cover Note:</span>
                        &quot;{prop.cover_note || prop.pitch}&quot;
                      </p>

                      {prop.portfolio_url && (
                        <div className="text-xs pt-0.5">
                          <span className="text-[#71717a] mr-1.5">Portfolio:</span>
                          <a
                            href={prop.portfolio_url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-indigo-400 hover:underline font-medium inline-flex items-center gap-1"
                          >
                            <span>{prop.portfolio_url}</span>
                            <span>↗</span>
                          </a>
                        </div>
                      )}

                      {prop.counter_offer && prop.negotiation_status === 'countered' && (
                        <CounterOfferSummary
                          offer={prop.counter_offer}
                          originalBudget={prop.budget}
                          tokenSymbol={projects.find((p) => p.id === prop.project_id)?.token || 'USDC'}
                          isSubmitting={counterOfferSubmitting}
                          onAccept={() => handleRespondToCounterOffer('accept', prop)}
                          onDecline={() => handleRespondToCounterOffer('decline', prop)}
                          onRecounter={() => setReCounterTarget(prop)}
                        />
                      )}
                    </div>

                    <div className="flex items-center space-x-3 self-start sm:self-start">
                      <span className="text-xs text-[#71717a]">{prop.created_at}</span>
                      {prop.status === 'pending' && (
                        <span className="px-3 py-1 bg-[#451a03] text-[#f97316] border border-[#78350f] text-xs font-semibold rounded-full">
                          Pending Review
                        </span>
                      )}
                      {(prop.status === 'granted' || prop.status === 'accepted') && (
                        <div className="flex items-center space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              const targetProj = projects.find((p) => p.id === prop.project_id);
                              const clientAddr = targetProj?.client_address || (targetProj as any)?.client?.stellar_address || '';
                              setChatModalState({
                                isOpen: true,
                                projectId: prop.project_id,
                                projectTitle: prop.project_title || targetProj?.title || 'Contract Chat',
                                senderAddress: address || '',
                                receiverAddress: clientAddr,
                                recipientRoleLabel: 'Client',
                              });
                            }}
                            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-md transition-all active:scale-95 flex items-center gap-1.5"
                          >
                            <span>💬 Chat with Client</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenSubmitModal(prop)}
                            className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-md transition-all active:scale-95"
                          >
                            Submit Deliverable
                          </button>
                          <DownloadReceiptButton
                            project={projects.find((p) => p.id === prop.project_id) || {
                              id: prop.project_id,
                              title: prop.project_title || 'Freelance Project',
                              description: '',
                              category: 'General',
                              budget: prop.budget,
                              status: 'in_progress',
                              token: 'USDC',
                            }}
                            proposal={prop}
                          />
                          <span className="px-3 py-1 bg-[#052e16] text-[#22c55e] border border-[#14532d] text-xs font-semibold rounded-full">
                            Granted ✓
                          </span>
                        </div>
                      )}
                      {(prop.status === 'denied' || prop.status === 'rejected') && (
                        <span className="px-3 py-1 bg-[#450a0a] text-[#f87171] border border-[#7f1d1d] text-xs font-semibold rounded-full flex items-center gap-1">
                          <span>Denied</span>
                          <span>✕</span>
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      </div>

      {/* Counter-offer renegotiation modal (#150) */}
      <ProposalCounterOfferModal
        key={reCounterTarget?.id || 'closed-counter-offer'}
        isOpen={Boolean(reCounterTarget)}
        author="freelancer"
        proposal={
          reCounterTarget
            ? {
                id: reCounterTarget.id,
                project_title: reCounterTarget.project_title,
                freelancer_address: reCounterTarget.stellar_address,
                budget: reCounterTarget.budget,
                counter_offer: reCounterTarget.counter_offer,
              }
            : null
        }
        originalMilestones={((reCounterTarget
          ? projects.find((project) => project.id === reCounterTarget.project_id)?.milestones
          : []) || []).map((milestone) => ({
          milestone_index: milestone.milestone_index,
          title: milestone.title,
          amount: milestone.amount,
          due_date: milestone.due_date,
        }))}
        tokenSymbol={
          projects.find((project) => project.id === reCounterTarget?.project_id)?.token || 'USDC'
        }
        isSubmitting={counterOfferSubmitting}
        onClose={() => setReCounterTarget(null)}
        onSubmit={handleSubmitCounterOffer}
      />

      {/* Project Details Modal */}
      <AccessibleModal
        isOpen={Boolean(viewingProjectDetails)}
        onClose={() => setViewingProjectDetails(null)}
        ariaLabel={viewingProjectDetails ? `Project details: ${viewingProjectDetails.title}` : 'Project details'}
        backdropClassName="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
        dialogClassName="bg-[#18181b] border border-[#27272a] rounded-2xl max-w-2xl w-full p-4 sm:p-6 md:p-8 space-y-4 sm:space-y-6 shadow-2xl max-h-[90vh] overflow-y-auto custom-scrollbar"
      >
        {viewingProjectDetails && (
          <>
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-3 sm:pb-4 border-b border-[#27272a] gap-3">
              <div>
                <div className="flex items-center space-x-2 mb-1.5">
                  <span className="text-[9px] sm:text-[10px] font-bold px-2.5 py-0.5 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-md uppercase tracking-wider">
                    {viewingProjectDetails.category}
                  </span>
                  {viewingProjectDetails.status && (
                    <span className="text-[9px] sm:text-[10px] font-bold px-2 py-0.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 rounded-md uppercase">
                      {viewingProjectDetails.status}
                    </span>
                  )}
                </div>
                <h2 className="text-base sm:text-xl md:text-2xl font-extrabold text-white tracking-tight leading-snug">
                  {viewingProjectDetails.title}
                </h2>
                {viewingProjectDetails.deadline && (
                  <p className="text-[10px] sm:text-xs text-[#71717a] mt-1">
                    📅 Deadline: {new Date(viewingProjectDetails.deadline).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                  </p>
                )}
              </div>
              
              <div className="flex flex-col items-end gap-2">
                <span className="text-xs sm:text-base md:text-xl font-extrabold text-[#22c55e] bg-[#052e16] px-2.5 py-1 sm:px-3.5 sm:py-1 rounded-xl border border-[#14532d]">
                  {viewingProjectDetails.budget} {viewingProjectDetails.token || 'USDC'}
                </span>
                <button
                  type="button"
                  onClick={() => setViewingProjectDetails(null)}
                  aria-label="Close project details"
                  className="text-[#a1a1aa] hover:text-white transition-colors text-base sm:text-lg"
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </div>
            </div>

            {/* Description */}
            <div className="space-y-1.5">
              <h3 className="text-[10px] sm:text-xs font-bold text-[#e4e4e7] uppercase tracking-wider">
                Project Description
              </h3>
              <p className="text-xs sm:text-sm text-[#a1a1aa] leading-relaxed whitespace-pre-line bg-[#1c1c20] p-3 sm:p-4 rounded-xl border border-[#27272a]">
                {viewingProjectDetails.description}
              </p>
            </div>

            {/* Milestones Breakdown */}
            <div className="space-y-2.5 sm:space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[10px] sm:text-xs font-bold text-[#e4e4e7] uppercase tracking-wider">
                  Milestones Breakdown ({viewingProjectDetails.milestones?.length || 0})
                </h3>
                <span className="text-[10px] sm:text-xs font-medium text-indigo-400">
                  Escrow Protected
                </span>
              </div>

              {(!viewingProjectDetails.milestones || viewingProjectDetails.milestones.length === 0) ? (
                <p className="text-xs text-[#71717a] italic bg-[#1c1c20] p-3 rounded-xl border border-[#27272a]">
                  No milestones specified for this project.
                </p>
              ) : (
                <div className="space-y-2 sm:space-y-2.5">
                  {viewingProjectDetails.milestones.map((m, idx) => (
                    <div
                      key={m.id || idx}
                      className="bg-[#1c1c20] border border-[#27272a] rounded-xl p-3 sm:p-4 space-y-1.5 hover:border-[#3f3f46] transition-all"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-indigo-600/20 border border-indigo-500/30 text-indigo-400 font-bold text-[10px] sm:text-xs flex items-center justify-center">
                            {idx + 1}
                          </span>
                          <h4 className="text-xs sm:text-sm font-bold text-white">{m.title}</h4>
                        </div>
                        <span className="text-[10px] sm:text-xs font-bold text-[#22c55e] bg-[#22c55e]/10 px-2 py-0.5 sm:px-2.5 sm:py-0.5 rounded-lg border border-[#22c55e]/20">
                          {m.amount} {viewingProjectDetails.token || 'USDC'}
                        </span>
                      </div>

                      {m.description && (
                        <p className="text-[11px] sm:text-xs text-[#a1a1aa] pl-7 sm:pl-8 leading-normal">{m.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 sm:gap-3 pt-0.5 pl-7 sm:pl-8 text-[10px] sm:text-[11px] text-[#71717a]">
                        {m.due_date && (
                          <span>📅 Due: {new Date(m.due_date).toLocaleDateString()}</span>
                        )}
                        {m.deliverable_type && (
                          <span className="bg-[#232326] px-1.5 py-0.5 rounded text-[#e4e4e7] border border-[#333338]">
                            📦 {m.deliverable_type}
                          </span>
                        )}
                        {m.revision_limit !== undefined && (
                          <span>🔄 Revisions: {m.revision_limit}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Files & Image Attachments */}
            {((viewingProjectDetails.attachments && viewingProjectDetails.attachments.length > 0) ||
              (viewingProjectDetails.files && viewingProjectDetails.files.length > 0)) && (
              <div className="space-y-2 pt-2 border-t border-[#27272a]">
                <h3 className="text-xs font-bold text-[#e4e4e7] uppercase tracking-wider">
                  Project Files & Attachments
                </h3>
                <div className="flex flex-wrap items-center gap-3">
                  {(viewingProjectDetails.files || viewingProjectDetails.attachments || []).map((file: any, fIdx: number) => {
                    const fileUrl = typeof file === 'string' ? file : (file.file_url || file.file_name);
                    const fileName = typeof file === 'string' ? file : (file.file_name || 'File Attachment');
                    const isImage = typeof fileUrl === 'string' && (fileUrl.match(/\.(jpg|jpeg|png|gif|webp|svg)$/i) || fileUrl.startsWith('data:image'));

                    if (isImage) {
                      return (
                        <div
                          key={fIdx}
                          onClick={() => setLightboxImage({ url: fileUrl, name: fileName })}
                          className="relative group/img cursor-pointer overflow-hidden rounded-xl border border-[#333338] hover:border-indigo-500 transition-all shadow-md"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={fileUrl}
                            alt={fileName}
                            className="w-20 h-20 object-cover transform group-hover/img:scale-110 transition-transform duration-200"
                          />
                          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover/img:opacity-100 flex items-center justify-center text-white text-[10px] font-bold transition-opacity">
                            🔍 Zoom
                          </div>
                        </div>
                      );
                    }

                    return (
                      <a
                        key={fIdx}
                        href={fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center space-x-2 px-3.5 py-2 bg-[#232326] hover:bg-[#27272a] text-[#e4e4e7] text-xs rounded-xl border border-[#333338] transition-colors"
                      >
                        <span>📄</span>
                        <span className="truncate max-w-[160px]">{fileName}</span>
                        <span className="text-[#71717a]">↗</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Modal Footer Actions */}
            <div className="flex items-center justify-end space-x-3 pt-4 border-t border-[#27272a]">
              <button
                type="button"
                onClick={() => setViewingProjectDetails(null)}
                className="px-4 py-2.5 bg-[#232326] hover:bg-[#27272a] text-[#a1a1aa] hover:text-white text-xs font-semibold rounded-xl border border-[#333338] transition-colors"
              >
                Close
              </button>
              {renderProjectActionBadge(viewingProjectDetails, true)}
            </div>
          </>
        )}
      </AccessibleModal>

      {/* Application Submission Modal */}
      <AccessibleModal
        isOpen={Boolean(selectedProject)}
        onClose={() => setSelectedProject(null)}
        ariaLabel={selectedProject ? `Apply for ${selectedProject.title}` : 'Apply for project'}
        backdropClassName="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
        dialogClassName="bg-[#18181b] border border-[#27272a] rounded-2xl max-w-lg w-full p-6 space-y-5 shadow-2xl"
      >
        {selectedProject && (
          <>
            <div className="flex items-center justify-between pb-3 border-b border-[#27272a]">
              <div>
                <h3 className="text-lg font-bold text-white">Apply for Project</h3>
                <p className="text-xs text-[#a1a1aa] mt-0.5">{selectedProject.title} ({selectedProject.budget} {selectedProject.token || 'USDC'})</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProject(null)}
                aria-label="Close application modal"
                className="text-[#a1a1aa] hover:text-white transition-colors"
              >
                <span aria-hidden="true">✕</span>
              </button>
            </div>

            <form onSubmit={handleSubmitProposal} className="space-y-4">
              {/* 1. Your Stellar Wallet Address */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#e4e4e7]">
                  Your Stellar Wallet Address <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={proposalWalletAddress}
                  onChange={(e) => setProposalWalletAddress(e.target.value)}
                  placeholder="e.g. GAUBK... (Your Stellar Public Key)"
                  disabled
                  readOnly
                  className="w-full px-3.5 py-2.5 bg-[#1c1c20] border border-[#27272a] rounded-xl text-[#a1a1aa] font-mono tracking-tight text-xs cursor-not-allowed opacity-80 focus:outline-none"
                  required
                />
                {address && (
                  <p className="text-[11px] text-emerald-400 flex items-center gap-1">
                    ✓ Connected Stellar address (Locked)
                  </p>
                )}
              </div>

              {/* 2. Cover Note */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#e4e4e7]">
                  Cover Note <span className="text-red-400">*</span>
                </label>
                <textarea
                  rows={4}
                  value={proposalCoverNote}
                  onChange={(e) => setProposalCoverNote(e.target.value)}
                  placeholder="Explain why you are the best fit for this project, relevant experience, and your proposed timeline..."
                  className="w-full px-3.5 py-2.5 bg-[#232326] border border-[#333338] rounded-xl text-white text-sm placeholder-[#71717a] focus:outline-none focus:border-indigo-500 resize-none"
                  required
                />
              </div>

              {/* 3. Portfolio Link (Optional but recommended) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-[#e4e4e7]">
                    Portfolio Link
                  </label>
                  <span className="text-[10px] text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20 font-medium">
                    Optional but recommended
                  </span>
                </div>
                <input
                  type="url"
                  value={proposalPortfolioUrl}
                  onChange={(e) => setProposalPortfolioUrl(e.target.value)}
                  placeholder="https://github.com/username or https://myportfolio.com"
                  className="w-full px-3.5 py-2.5 bg-[#232326] border border-[#333338] rounded-xl text-white text-sm placeholder-[#71717a] focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* 4. Submit Application Button */}
              <div className="flex justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedProject(null)}
                  className="px-4 py-2 bg-transparent text-[#a1a1aa] hover:text-white text-xs font-semibold rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingProposal}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-md transition-all active:scale-95 disabled:opacity-50"
                >
                  {isSubmittingProposal ? 'Submitting...' : 'Submit Application ↗'}
                </button>
              </div>
            </form>
          </>
        )}
      </AccessibleModal>

      {/* Image Lightbox Modal */}
      <ImageLightboxModal
        imageUrl={lightboxImage?.url || null}
        imageAlt={lightboxImage?.name}
        onClose={() => setLightboxImage(null)}
      />

      {/* Project Direct Chat Modal */}
      <ProjectChatModal
        isOpen={chatModalState.isOpen}
        onClose={() => setChatModalState((prev) => ({ ...prev, isOpen: false }))}
        projectId={chatModalState.projectId}
        projectTitle={chatModalState.projectTitle}
        senderAddress={chatModalState.senderAddress}
        receiverAddress={chatModalState.receiverAddress}
        recipientRoleLabel={chatModalState.recipientRoleLabel}
      />

      {/* Annual tax / 1099 crypto income export (#161) */}
      <TaxExportModal
        isOpen={showTaxExport}
        onClose={() => setShowTaxExport(false)}
        freelancerAddress={address}
      />

      {/* Rich Milestone Deliverable Submission Modal */}
      {submittingMilestone && (
        <MilestoneSubmitModal
          isOpen={Boolean(submittingMilestone)}
          onClose={() => setSubmittingMilestone(null)}
          project={submittingMilestone.project}
          milestone={submittingMilestone.milestone}
          onSubmitted={() => {
            setSubmittingMilestone(null);
            fetchBackendProjects();
            fetchMyProposals();
          }}
        />
      )}
    </div>
  );
}
