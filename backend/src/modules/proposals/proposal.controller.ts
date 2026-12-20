import { Request, Response } from 'express';
import { supabase } from '../../config/supabase.js';
import { logger } from '../../shared/utils/logger.js';
import {
  counterOfferSchema,
  fromStroops,
  proposalSchema,
  sumStroops,
  updateProposalStatusSchema,
  validateMilestoneBudgetSum,
} from '../../shared/utils/validators.js';
import { notificationQueue } from '../notifications/notificationQueue.service.js';
import { buildProjectLink, dispatchNotification, createNotification } from '../notifications/notification.service.js';
import { AuthenticatedRequest } from '../../shared/middleware/auth.js';
import { auditDenied, sameAddress } from '../../shared/utils/projectAccess.js';
import { normalizeStellarAddress } from '../../shared/utils/validators.js';

export const createProposal = async (req: Request, res: Response): Promise<any> => {
  try {
    const validationResult = proposalSchema.safeParse(req.body);
    if (!validationResult.success) {
      const errorMessages = validationResult.error.issues
        .map(i => `${i.path.join('.') || 'field'}: ${i.message}`)
        .join(' | ');
      logger.warn(`Proposal creation validation failed: ${errorMessages}`);
      return res.status(400).json({ error: `Validation failed: ${errorMessages}` });
    }

    const { project_id, freelancer_address, cover_note, portfolio_url } = validationResult.data;

    const { data: existing } = await supabase
      .from('proposals')
      .select('id')
      .eq('project_id', project_id)
      .eq('freelancer_address', freelancer_address)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({ error: 'You have already submitted an application for this project' });
    }

    const { data: proposal, error } = await supabase
      .from('proposals')
      .insert([
        {
          project_id,
          freelancer_address,
          cover_note,
          portfolio_url: portfolioUrlCleaner(portfolio_url),
          status: 'pending',
        },
      ])
      .select('*')
      .single();

    if (error) {
      logger.error('Error inserting proposal in Supabase:', error);
      return res.status(500).json({ error: 'Failed to submit proposal' });
    }

    logger.info(`Proposal ${proposal.id} created successfully for project ${project_id}`);

    notificationQueue.enqueue('proposal-received', async () => {
      const { data: project, error } = await supabase
        .from('projects')
        .select('title, client_id, users(stellar_address)')
        .eq('id', project_id)
        .single();
      if (error) throw error;

      const clientAddress = (project as any)?.users?.stellar_address;
      const projectTitle = project?.title || 'your project';

      if (clientAddress) {
        const shortFreelancer = `${freelancer_address.substring(0, 6)}...${freelancer_address.substring(freelancer_address.length - 4)}`;
        await dispatchNotification({
          recipient_address: clientAddress,
          sender_address: freelancer_address,
          project_id: project_id,
          type: 'proposal_received',
          title: 'New Proposal Received',
          message: `Freelancer ${shortFreelancer} submitted a proposal for '${projectTitle}'.`,
          link: buildProjectLink(project_id),
        });
      }
    });

    return res.status(201).json({ proposal });
  } catch (err: any) {
    logger.error('Unexpected error creating proposal:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getProposalsByProject = async (req: Request, res: Response): Promise<any> => {
  try {
    const { projectId } = req.params;
    if (!projectId) {
      return res.status(400).json({ error: 'Project ID parameter is required' });
    }

    const { data: proposals, error } = await supabase
      .from('proposals')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false });

    if (error) {
      logger.error(`Error fetching proposals for project ${projectId}:`, error);
      return res.status(500).json({ error: 'Failed to fetch proposals' });
    }

    return res.json({ proposals: proposals || [] });
  } catch (err: any) {
    logger.error('Unexpected error fetching proposals by project:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const getProposalsByFreelancer = async (req: Request, res: Response): Promise<any> => {
  try {
    const rawAddress = req.params.address;
    if (!rawAddress) {
      return res.status(400).json({ error: 'Freelancer address parameter is required' });
    }
    const address = normalizeStellarAddress(rawAddress);
    if (!address) {
      return res.status(400).json({ error: 'Invalid Stellar G... freelancer address' });
    }

    const { data: proposals, error } = await supabase
      .from('proposals')
      .select('*, projects(title, budget, status)')
      .eq('freelancer_address', address)
      .order('created_at', { ascending: false });

    if (error) {
      logger.error(`Error fetching proposals for freelancer ${address}:`, error);
      return res.status(500).json({ error: 'Failed to fetch proposals' });
    }

    return res.json({ proposals: proposals || [] });
  } catch (err: any) {
    logger.error('Unexpected error fetching proposals by freelancer:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateProposalStatus = async (req: Request, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: 'Proposal ID is required' });
    }

    const validationResult = updateProposalStatusSchema.safeParse(req.body);
    if (!validationResult.success) {
      return res.status(400).json({ error: 'Invalid status value. Must be accepted, denied, or pending' });
    }

    const { status, project_id_onchain } = validationResult.data;

    const { data: updated, error } = await supabase
      .from('proposals')
      .update({ status })
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      logger.error(`Error updating proposal ${id} status:`, error);
      return res.status(500).json({ error: 'Failed to update proposal status' });
    }

    if (status === 'accepted' && updated?.project_id) {
      const { error: deleteError } = await supabase
        .from('proposals')
        .delete()
        .eq('project_id', updated.project_id)
        .neq('id', id);

      if (deleteError) {
        logger.error(`Error deleting other proposals for project ${updated.project_id}:`, deleteError);
      } else {
        logger.info(`Deleted all other proposals for project ${updated.project_id} after proposal ${id} was accepted`);
      }

      if (updated.freelancer_address) {
        const { data: userData } = await supabase
          .from('users')
          .select('id')
          .eq('stellar_address', updated.freelancer_address)
          .maybeSingle();

        let freelancerUserId = userData?.id;

        if (!freelancerUserId) {
          const { data: newUser } = await supabase
            .from('users')
            .insert([{ stellar_address: updated.freelancer_address, role: 'freelancer' }])
            .select('id')
            .single();
          freelancerUserId = newUser?.id;
        }

        if (freelancerUserId) {
          const projectUpdatePayload: Record<string, any> = {
            freelancer_id: freelancerUserId,
            status: 'in_progress',
          };
          if (project_id_onchain !== undefined) {
            projectUpdatePayload.project_id_onchain = project_id_onchain;
          }

          await supabase
            .from('projects')
            .update(projectUpdatePayload)
            .eq('id', updated.project_id);
        }
      }
    }

    logger.info(`Proposal ${id} status updated to ${status}`);

    if (updated?.freelancer_address && updated?.project_id) {
      notificationQueue.enqueue('proposal-status', async () => {
        const { data: project, error } = await supabase
          .from('projects')
          .select('title')
          .eq('id', updated.project_id)
          .single();
        if (error) throw error;

        const projectTitle = project?.title || 'the project';
        const isAccepted = status === 'accepted';

        await dispatchNotification({
          recipient_address: updated.freelancer_address,
          project_id: updated.project_id,
          type: isAccepted ? 'proposal_accepted' : 'proposal_denied',
          title: isAccepted ? 'Proposal Accepted! 🎉' : 'Proposal Status Update',
          message: isAccepted
            ? `Your proposal for '${projectTitle}' was accepted! You are now assigned to this project.`
            : `Your proposal for '${projectTitle}' was not selected.`,
          link: buildProjectLink(updated.project_id),
        });
      });
    }

    return res.json({ proposal: updated });
  } catch (err: any) {
    logger.error('Unexpected error updating proposal status:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

type NegotiationParty = 'client' | 'freelancer';

interface StoredCounterOffer {
  proposed_by: NegotiationParty;
  proposed_by_address?: string;
  milestones: Array<{ milestone_index: number; title?: string; amount: number; due_date?: string }>;
  total: number;
  note?: string;
  created_at?: string;
}

interface MilestonePlan {
  updates: Array<{ id: string; payload: Record<string, any> }>;
  inserts: Array<Record<string, any>>;
  deleteIds: string[];
}

/**
 * Reconciles accepted counter-offer terms against the project's draft milestones by
 * milestone_index: matching indices are updated, new indices inserted, and dropped indices
 * removed. Only still-pending milestones may be changed; anything in flight is a conflict.
 */
function planMilestoneReconciliation(
  projectId: string,
  existing: Array<{ id: string; milestone_index: number; status: string }>,
  terms: StoredCounterOffer['milestones']
): { plan?: MilestonePlan; conflict?: string } {
  const byIndex = new Map(existing.map((m) => [m.milestone_index, m]));
  const termIndices = new Set(terms.map((t) => t.milestone_index));
  const plan: MilestonePlan = { updates: [], inserts: [], deleteIds: [] };

  for (const term of [...terms].sort((a, b) => a.milestone_index - b.milestone_index)) {
    const current = byIndex.get(term.milestone_index);
    if (current) {
      if (current.status !== 'pending') {
        return { conflict: `Milestone #${term.milestone_index + 1} is already '${current.status}' and its terms cannot be renegotiated` };
      }
      const payload: Record<string, any> = { amount: term.amount };
      if (term.title) payload.title = term.title;
      if (term.due_date) payload.due_date = term.due_date;
      plan.updates.push({ id: current.id, payload });
    } else {
      plan.inserts.push({
        project_id: projectId,
        milestone_index: term.milestone_index,
        title: term.title || `Milestone ${term.milestone_index + 1}`,
        description: '',
        amount: term.amount,
        due_date: term.due_date || null,
        deliverable_type: 'Deliverable',
        revision_limit: 0,
        status: 'pending',
      });
    }
  }

  for (const m of existing) {
    if (!termIndices.has(m.milestone_index)) {
      if (m.status !== 'pending') {
        return { conflict: `Milestone #${m.milestone_index + 1} is already '${m.status}' and cannot be removed by a counter-offer` };
      }
      plan.deleteIds.push(m.id);
    }
  }

  return { plan };
}

/**
 * Two-way proposal counter-offer negotiation (#150, hardened in #345).
 *
 * `counter` stores revised terms and notifies the other party, `accept` locks
 * the agreed terms into the project/milestones, and `decline` leaves the
 * original proposal untouched.
 *
 * Security invariants:
 * - The actor is always `req.user.stellar_address`; `actor_address` in the body is ignored.
 * - Only the project client and the proposal's freelancer may negotiate.
 * - `accept` / `decline` must come from the party opposite the counter-offer's author.
 * - Once the escrow is locked on-chain (`project_id_onchain` set), terms are frozen.
 */
export const counterOfferProposal = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const id = String(req.params.id || '');
    if (!id) {
      return res.status(400).json({ error: 'Proposal ID is required' });
    }

    const actor = req.user?.stellar_address;
    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const validation = counterOfferSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: validation.error.issues,
      });
    }

    const { action, milestones, note } = validation.data;

    const { data: proposal, error: fetchError } = await supabase
      .from('proposals')
      .select('*, projects:project_id(id, title, budget, client_id, freelancer_id, project_id_onchain)')
      .eq('id', id)
      .single();

    if (fetchError || !proposal) {
      return res.status(404).json({ error: 'Proposal not found' });
    }

    const project = proposal.projects as
      | {
          id: string;
          title: string;
          budget: number;
          client_id: string | null;
          freelancer_id: string | null;
          project_id_onchain: string | number | null;
        }
      | null;

    if (!project) {
      return res.status(404).json({ error: 'Project for this proposal not found' });
    }

    let clientAddress: string | null = null;
    let assignedFreelancerAddress: string | null = null;
    const userIds = [project.client_id, project.freelancer_id].filter(Boolean);
    if (userIds.length > 0) {
      const { data: users } = await supabase
        .from('users')
        .select('id, stellar_address')
        .in('id', userIds);
      const addressById = Object.fromEntries(
        (users || []).map((user: any) => [user.id, user.stellar_address])
      );
      clientAddress = project.client_id ? addressById[project.client_id] || null : null;
      assignedFreelancerAddress = project.freelancer_id ? addressById[project.freelancer_id] || null : null;
    }
    const freelancerAddress: string | null = proposal.freelancer_address || null;

    let actorRole: NegotiationParty;
    if (sameAddress(actor, clientAddress)) {
      actorRole = 'client';
    } else if (sameAddress(actor, freelancerAddress)) {
      actorRole = 'freelancer';
    } else {
      auditDenied({ action: `proposal.counter_offer.${action}`, actor, resource: 'proposal', resourceId: id, reason: 'caller is neither the project client nor the proposal freelancer' });
      return res.status(403).json({
        error: 'Forbidden: only the project client or the proposing freelancer may negotiate this proposal',
      });
    }

    const projectTitle = project.title || 'the project';
    const escrowLocked = project.project_id_onchain !== null && project.project_id_onchain !== undefined;
    const counterparty = actorRole === 'client' ? freelancerAddress : clientAddress;

    if (proposal.status === 'accepted' || proposal.negotiation_status === 'accepted') {
      return res.status(409).json({ error: 'This proposal has already been accepted; terms are final' });
    }
    if (assignedFreelancerAddress && !sameAddress(assignedFreelancerAddress, freelancerAddress)) {
      return res.status(409).json({ error: 'The project is already assigned to another freelancer' });
    }

    if (action === 'counter') {
      if (escrowLocked) {
        return res.status(409).json({ error: 'Escrow is already funded on-chain; terms can no longer be renegotiated' });
      }
      if (!milestones || milestones.length === 0) {
        return res.status(400).json({ error: 'Counter-offer milestones are required' });
      }

      const counterOffer: StoredCounterOffer = {
        proposed_by: actorRole,
        proposed_by_address: actor,
        milestones,
        total: fromStroops(sumStroops(milestones)),
        note: note?.trim() || undefined,
        created_at: new Date().toISOString(),
      };

      const { data: updated, error: updateError } = await supabase
        .from('proposals')
        .update({ counter_offer: counterOffer, negotiation_status: 'countered' })
        .eq('id', id)
        .select('*')
        .single();

      if (updateError) {
        logger.error(`Error saving counter-offer for proposal ${id}:`, updateError);
        return res.status(500).json({ error: 'Failed to save counter-offer' });
      }

      if (counterparty) {
        await createNotification({
          recipient_address: counterparty,
          sender_address: actor,
          project_id: proposal.project_id,
          type: 'counter_offer_received',
          title: 'Counter-Offer Received 🤝',
          message: `New terms were proposed for '${projectTitle}': ${counterOffer.total} total. Review and accept, decline, or re-counter.`,
          link: buildProjectLink(proposal.project_id),
        }).catch((notifyErr) => logger.error('Counter-offer notification failed:', notifyErr));
      }

      return res.json({ proposal: updated, message: 'Counter-offer sent' });
    }

    // accept / decline both answer an outstanding counter-offer authored by the other party.
    const existingCounterOffer = proposal.counter_offer as StoredCounterOffer | null;
    if (!existingCounterOffer || proposal.negotiation_status !== 'countered') {
      return res.status(400).json({ error: `There is no pending counter-offer to ${action}` });
    }
    if (existingCounterOffer.proposed_by === actorRole) {
      auditDenied({ action: `proposal.counter_offer.${action}`, actor, resource: 'proposal', resourceId: id, reason: 'attempted to answer own counter-offer' });
      return res.status(403).json({
        error: `Forbidden: you cannot ${action} your own counter-offer; the other party must respond`,
      });
    }

    if (action === 'accept') {
      if (escrowLocked) {
        return res.status(409).json({ error: 'Escrow is already funded on-chain; project budget and milestones are locked' });
      }

      const offerMilestones = existingCounterOffer.milestones || [];
      if (offerMilestones.length === 0) {
        return res.status(400).json({ error: 'Counter-offer has no milestones to lock' });
      }
      const offerSumCheck = validateMilestoneBudgetSum(existingCounterOffer.total, offerMilestones);
      if (!offerSumCheck.valid) {
        return res.status(400).json({ error: offerSumCheck.error });
      }

      const { data: existingMilestones, error: msError } = await supabase
        .from('milestones')
        .select('id, milestone_index, status')
        .eq('project_id', project.id);
      if (msError) {
        logger.error(`Error loading milestones for project ${project.id}:`, msError);
        return res.status(500).json({ error: 'Failed to load project milestones' });
      }

      const { plan, conflict } = planMilestoneReconciliation(
        project.id,
        existingMilestones || [],
        existingCounterOffer.milestones || []
      );
      if (conflict || !plan) {
        return res.status(409).json({ error: conflict });
      }

      // Conditional on still being 'countered' so a double-submit cannot apply terms twice.
      const { data: updated, error: updateError } = await supabase
        .from('proposals')
        .update({
          status: 'accepted',
          negotiation_status: 'accepted',
          counter_offer: null,
        })
        .eq('id', id)
        .eq('negotiation_status', 'countered')
        .select('*')
        .maybeSingle();

      if (updateError) {
        logger.error(`Error accepting counter-offer for proposal ${id}:`, updateError);
        return res.status(500).json({ error: 'Failed to accept counter-offer' });
      }
      if (!updated) {
        return res.status(409).json({ error: 'Counter-offer was already answered' });
      }

      let freelancerUserId = project.freelancer_id;
      if (!freelancerUserId && freelancerAddress) {
        const { data: existingUser } = await supabase
          .from('users')
          .select('id')
          .eq('stellar_address', freelancerAddress)
          .maybeSingle();
        freelancerUserId = existingUser?.id || null;
        if (!freelancerUserId) {
          const { data: newUser } = await supabase
            .from('users')
            .insert([{ stellar_address: freelancerAddress, role: 'freelancer' }])
            .select('id')
            .single();
          freelancerUserId = newUser?.id || null;
        }
      }

      const projectUpdate: Record<string, any> = {
        budget: existingCounterOffer.total,
        status: 'in_progress',
      };
      if (freelancerUserId) projectUpdate.freelancer_id = freelancerUserId;

      // Re-check the escrow lock atomically in the write itself.
      await supabase
        .from('projects')
        .update(projectUpdate)
        .eq('id', project.id)
        .is('project_id_onchain', null);

      if (plan.deleteIds.length > 0) {
        await supabase.from('milestones').delete().in('id', plan.deleteIds).eq('status', 'pending');
      }
      await Promise.all(
        plan.updates.map(({ id: milestoneId, payload }) =>
          supabase.from('milestones').update(payload).eq('id', milestoneId).eq('status', 'pending')
        )
      );
      if (plan.inserts.length > 0) {
        await supabase.from('milestones').insert(plan.inserts);
      }

      if (counterparty) {
        await createNotification({
          recipient_address: counterparty,
          sender_address: actor,
          project_id: proposal.project_id,
          type: 'counter_offer_accepted',
          title: 'Counter-Offer Accepted 🎉',
          message: `The revised terms for '${projectTitle}' were accepted and locked into the project.`,
          link: buildProjectLink(proposal.project_id),
        }).catch((notifyErr) => logger.error('Counter-offer acceptance notification failed:', notifyErr));
      }

      return res.json({ proposal: updated, message: 'Counter-offer accepted' });
    }

    // decline
    const { data: updated, error: declineError } = await supabase
      .from('proposals')
      .update({ negotiation_status: 'declined' })
      .eq('id', id)
      .eq('negotiation_status', 'countered')
      .select('*')
      .maybeSingle();

    if (declineError) {
      logger.error(`Error declining counter-offer for proposal ${id}:`, declineError);
      return res.status(500).json({ error: 'Failed to decline counter-offer' });
    }
    if (!updated) {
      return res.status(409).json({ error: 'Counter-offer was already answered' });
    }

    if (counterparty) {
      await createNotification({
        recipient_address: counterparty,
        sender_address: actor,
        project_id: proposal.project_id,
        type: 'counter_offer_declined',
        title: 'Counter-Offer Declined',
        message: `The revised terms for '${projectTitle}' were declined. The original proposal remains active.`,
        link: buildProjectLink(proposal.project_id),
      }).catch((notifyErr) => logger.error('Counter-offer decline notification failed:', notifyErr));
    }

    return res.json({ proposal: updated, message: 'Counter-offer declined' });
  } catch (err: any) {
    logger.error('Unexpected error negotiating counter-offer:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

function portfolioUrlCleaner(url?: string): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  return trimmed.length > 0 ? trimmed : null;
}
