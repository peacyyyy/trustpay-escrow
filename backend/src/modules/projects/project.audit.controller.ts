import type { NextFunction, Response } from 'express';
import { prisma } from '../../config/prisma.js';
import { readAuditLog } from '../../services/auditLog.service.js';
import type { AuthenticatedRequest } from '../../shared/middleware/auth.js';

export async function getProjectAuditLog(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'private, no-store');
  const id = String(req.params.id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  try {
    const project = await prisma.project.findUnique({
      where: { id },
      select: {
        id: true,
        visibility: true,
        client: { select: { stellarAddress: true } },
        freelancer: { select: { stellarAddress: true } },
        arbiter: { select: { stellarAddress: true } },
      },
    });
    const address = req.user?.stellar_address;
    const isParticipant = !!address && [project?.client, project?.freelancer, project?.arbiter]
      .some((participant) => participant?.stellarAddress === address);
    if (!project || (project.visibility === 'private' && !isParticipant)) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json(await readAuditLog(project.id));
  } catch (error) {
    next(error);
  }
}
