import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { closeComplaint, type ComplaintWithNames, createComplaint, getComplaints, getMessageAttachments, getMessageById, getUserById } from '../../models';
import { type ClientConnection } from '../connectionManager';
import { canHandleComplaints, isBuiltInUser, readCursor, readReason, requestIdOf, sendError, sendTo } from '../shared/moderation';
import { syncAllModeration } from './moderationSync';

const PER_PAGE = 30;
const MAX_QUOTE = 2000;

/** Nothing in the answers tells the reported member who it was, and they do not hear that there was a complaint. */
const handleReport = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const reason = readReason(payload?.reason);
  if (!reason) return sendError(client, 'Tell the moderators what is wrong');

  let targetId: unknown = payload.user_id;
  let about = {};
  if (payload.message_id !== undefined) {
    const message = typeof payload.message_id === 'string' ? await getMessageById(payload.message_id) : undefined;
    if (!message || !(await getAccess()).can(client.userId, message.channel_id, 'view_channel')) return sendError(client, 'Message not found');
    targetId = message.user_id;
    about = {
      channel_id: message.channel_id,
      message_id: message.id,
      message_content: message.content.slice(0, MAX_QUOTE),
      message_attachments: (await getMessageAttachments([message.id]))[message.id]?.length ?? 0,
      message_created_at: message.created_at
    };
  }
  const target = typeof targetId === 'string' ? await getUserById(targetId) : undefined;
  if (!target) return sendError(client, 'Target user not found');
  if (target.id === client.userId) return sendError(client, 'You cannot report yourself');
  if (isBuiltInUser(target)) return sendError(client, 'System and bot users cannot be reported');

  const result = await createComplaint({ reporter_user_id: client.userId, target_user_id: target.id, reason, ...about });
  if (result === 'open') return sendError(client, 'You already reported this member. The moderators will look at it');
  if (result === 'too_many') return sendError(client, 'You reported too often. Try again later');
  sendTo(client, 'complaint_sent', { user_id: target.id });
  await syncAllModeration();
};

const requireComplaints = async (client: ClientConnection) => {
  const access = await getAccess();
  if (client.userId && canHandleComplaints(access, client.userId)) return access;
  sendError(client, 'Insufficient permissions');
  return null;
};

const handleGetComplaints = async (client: ClientConnection, payload: any) => {
  const access = await requireComplaints(client);
  if (!access) return;
  const rows = await getComplaints(client.userId!, { open: payload?.closed !== true, before: readCursor(payload?.before) }, PER_PAGE + 1);
  sendTo(client, 'complaints_list', {
    request_id: requestIdOf(payload),
    has_more: rows.length > PER_PAGE,
    complaints: rows.slice(0, PER_PAGE).map((row: ComplaintWithNames) => {
      // In a channel that this moderator cannot see, only the complaint about the member is left.
      const visible = !!row.channel_id && access.can(client.userId, row.channel_id, 'read_message_history');
      return {
        id: row.id,
        target: { id: row.target_user_id, name: row.target_name },
        reporter: { id: row.reporter_user_id, name: row.reporter_name },
        reason: row.reason,
        status: row.status,
        handler_name: row.handler_name,
        handled_at: row.handled_at,
        created_at: row.created_at,
        message: visible ? {
          id: row.message_id,
          channel_id: row.channel_id,
          content: row.message_content,
          attachments: row.message_attachments,
          created_at: row.message_created_at,
          exists: row.message_exists === 1
        } : null
      };
    })
  });
};

const handleCloseComplaint = async (client: ClientConnection, payload: any) => {
  if (!await requireComplaints(client)) return;
  const id = readCursor(payload?.complaint_id);
  const [complaint] = id === undefined ? [] : await getComplaints(client.userId!, { open: true, id }, 1);
  const status = payload?.status === 'resolved' || payload?.status === 'dismissed' ? payload.status : null;
  if (!status) return sendError(client, 'Invalid status');
  if (!complaint || !await closeComplaint(complaint.id, status, client.userId!)) return sendError(client, 'Somebody already dealt with this complaint');
  await recordAudit({
    actorId: client.userId!,
    action: status === 'resolved' ? 'complaint.resolve' : 'complaint.dismiss',
    targetType: 'member',
    targetId: complaint.target_user_id,
    targetName: complaint.target_name
  });
  sendTo(client, 'complaint_closed', { complaint_id: complaint.id, status });
  await syncAllModeration();
};

/** Message types this module answers. */
export const complaintHandlers: HandlerMap = {
  report_member: handleReport,
  get_complaints: handleGetComplaints,
  close_complaint: handleCloseComplaint
};
