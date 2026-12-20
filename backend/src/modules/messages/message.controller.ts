import { Response } from 'express';
import { supabase } from '../../config/supabase.js';
import { logger } from '../../shared/utils/logger.js';
import { sendServerError } from '../../shared/utils/errors.js';
import { createNotification } from '../notifications/notification.service.js';
import { AuthenticatedRequest } from '../../shared/middleware/auth.js';
import { realtimeService } from '../../services/realtime.service.js';
import {
  getProjectParticipants,
  isUserAuthorizedForProject,
} from '../../shared/utils/projectAccess.js';

export {
  getProjectParticipants,
  isUserAuthorizedForProject,
} from '../../shared/utils/projectAccess.js';
export type { ProjectParticipantsInfo } from '../../shared/utils/projectAccess.js';

const MAX_MESSAGE_LENGTH = 10_000;

/**
 * GET /api/projects/:projectId/messages
 * Retrieves chat history for a project. Enforces participant authorization (IDOR protection).
 */
export const getProjectMessages = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const rawProjectId = req.params.projectId;
    const projectId = (Array.isArray(rawProjectId) ? rawProjectId[0] : rawProjectId) as string;

    if (!projectId) {
      return res.status(400).json({ error: 'Project ID is required' });
    }

    const userAddress = req.user?.stellar_address;
    if (!userAddress) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const participantsInfo = await getProjectParticipants(projectId);
    if (!participantsInfo) {
      return res.status(404).json({ error: 'Project not found' });
    }

    if (!isUserAuthorizedForProject(userAddress, req.user?.role, participantsInfo)) {
      logger.warn(`Unauthorized access attempt to project ${projectId} messages by ${userAddress}`);
      return res.status(403).json({
        error: 'Forbidden: You are not an authorized participant (client, freelancer, or arbiter) of this project',
      });
    }

    const requestedLimit = Number(req.query.limit);
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 50, 1), 100);
    const before = typeof req.query.before === 'string' ? req.query.before : undefined;
    let messageQuery = supabase
      .from('messages')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (before) messageQuery = messageQuery.lt('created_at', before);
    const { data: messages, error } = await messageQuery;

    if (error) {
      if (error.message?.includes('does not exist') || error.message?.includes('schema cache')) {
        logger.warn(`Messages table missing, returning empty array for project ${projectId}`);
        return res.json({ messages: [] });
      }
      logger.error(`Error fetching messages for project ${projectId}:`, error);
      return res.status(500).json({ error: 'Failed to fetch project messages' });
    }

    const rows = messages || [];
    return res.json({ messages: rows, nextCursor: rows.length === limit ? rows[rows.length - 1]?.created_at : null });
  } catch (err: any) {
    logger.error('Unexpected error fetching project messages:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * POST /api/projects/:projectId/messages
 * Sends a message in a project. Enforces anti-spoofing and participant-only messaging.
 */
export const sendMessage = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const rawProjectId = req.params.projectId;
    const projectId = (Array.isArray(rawProjectId) ? rawProjectId[0] : rawProjectId) as string;
    const { sender_address, receiver_address, content } = req.body;

    if (!projectId) {
      return res.status(400).json({ error: 'Project ID is required' });
    }

    const userAddress = req.user?.stellar_address;
    if (!userAddress) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Anti-spoofing: sender_address in request body must match authenticated user
    if (sender_address && sender_address.trim().toUpperCase() !== userAddress.toUpperCase()) {
      logger.warn(`Sender address spoofing attempt by ${userAddress} attempting to send as ${sender_address}`);
      return res.status(403).json({ error: 'Forbidden: You cannot send messages on behalf of another user' });
    }

    const effectiveSenderAddress = userAddress.trim();
    const effectiveReceiverAddress = (receiver_address || '').trim();

    if (!effectiveReceiverAddress || !content?.trim()) {
      return res.status(400).json({ error: 'receiver_address and content are required' });
    }
    if (content.trim().length > MAX_MESSAGE_LENGTH) {
      return res.status(413).json({ error: `Message content must be ${MAX_MESSAGE_LENGTH} characters or fewer` });
    }

    if (effectiveSenderAddress.toUpperCase() === effectiveReceiverAddress.toUpperCase()) {
      return res.status(400).json({ error: 'Receiver address cannot be identical to sender address' });
    }

    // Verify project exists and participants
    const participantsInfo = await getProjectParticipants(projectId);
    if (!participantsInfo) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Verify sender is authorized participant
    if (!isUserAuthorizedForProject(effectiveSenderAddress, req.user?.role, participantsInfo)) {
      return res.status(403).json({
        error: 'Forbidden: You are not an authorized participant of this project',
      });
    }

    // Verify receiver is a participant in this project
    const normalizedReceiver = effectiveReceiverAddress.toUpperCase();
    const isReceiverValid =
      participantsInfo.participantAddresses.includes(normalizedReceiver) ||
      req.user?.role === 'arbiter';

    if (!isReceiverValid) {
      return res.status(400).json({
        error: 'Forbidden: Receiver address is not an authorized participant of this project',
      });
    }

    // Insert message into Supabase
    const { data: message, error } = await supabase
      .from('messages')
      .insert([
        {
          project_id: projectId,
          sender_address: effectiveSenderAddress,
          receiver_address: effectiveReceiverAddress,
          content: content.trim(),
        },
      ])
      .select('*')
      .single();

    if (error) {
      return sendServerError(res, 'Failed to send message', error, error.message);
    }

    // Broadcast new message in real time to all connected clients on this project SSE stream
    realtimeService.broadcastToProject(projectId, 'message', message);

    // Trigger notification to receiver (which also pushes to user SSE stream)
    await createNotification({
      recipient_address: effectiveReceiverAddress,
      sender_address: effectiveSenderAddress,
      project_id: projectId,
      type: 'new_message',
      title: 'New Message Received',
      message: `You have a new message: "${content.substring(0, 60)}${content.length > 60 ? '...' : ''}"`,
      link: `/projects/${projectId}`,
    });

    return res.status(201).json({
      message: 'Message sent successfully',
      data: message,
    });
  } catch (err: any) {
    logger.error('Unexpected error sending message:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/projects/:projectId/messages/stream
 * Real-time SSE stream for project chat messages and on-chain ledger events.
 */
export const streamProjectMessages = async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const rawProjectId = req.params.projectId;
    const projectId = (Array.isArray(rawProjectId) ? rawProjectId[0] : rawProjectId) as string;

    if (!projectId) {
      return res.status(400).json({ error: 'Project ID is required' });
    }

    const userAddress = req.user?.stellar_address;
    if (!userAddress) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const participantsInfo = await getProjectParticipants(projectId);
    if (!participantsInfo) {
      return res.status(404).json({ error: 'Project not found' });
    }

    if (!isUserAuthorizedForProject(userAddress, req.user?.role, participantsInfo)) {
      return res.status(403).json({
        error: 'Forbidden: You are not an authorized participant of this project',
      });
    }

    realtimeService.registerProjectStream(projectId, res);
  } catch (err: any) {
    logger.error('Unexpected error in streamProjectMessages:', err);
    return res.status(500).json({ error: 'Failed to establish project realtime stream' });
  }
};
