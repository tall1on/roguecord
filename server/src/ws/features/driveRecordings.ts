import type { HandlerMap } from '../registry';
import path from 'node:path';
import {
  buildTrackRecordingClientUrl,
  buildTrackRecordingS3Key,
  deleteTrackRecording,
  getSafeLocalTrackRecordingPath,
  getTrackRecordingFileExtension,
  MAX_TRACK_RECORDING_SIZE_BYTES,
  normalizeTrackRecordingMimeType,
  TRACK_RECORDING_DURATION_SLACK_MS,
  TRACK_RECORDING_MAX_DURATION_MS
} from '../../storage/trackRecordingStorage';
import {
  abortPendingUpload,
  createPendingUpload,
  finalizePendingUpload,
  getPendingUpload,
  MAX_UPLOAD_CHUNK_SIZE_BYTES
} from '../../uploads';
import { ClientConnection, connectionManager } from '../connectionManager';
import { validDriveId } from '../drive';
import { trackRecordings } from '../driveTrackRecordingsRuntime';
import { driveTracksStore } from '../driveTracks';
import { getPersistedS3Config, getStorageRuntimeConfig } from '../shared/storageConfig';
import { appendUploadChunk } from './uploads';

const handleDriveRecordingBegin = async (
  client: ClientConnection,
  payload: { run_id?: string; mime_type?: string; size_bytes?: number }
) => {
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  const sendError = (message: string, code: string) => {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message, code, ...(runId ? { run_id: runId } : {}) }
    }));
  };
  if (!client.userId) {
    sendError('Authentication required.', 'auth_required');
    return;
  }
  const mimeType = normalizeTrackRecordingMimeType(payload?.mime_type);
  const expectedSize = typeof payload?.size_bytes === 'number' ? payload.size_bytes : Number(payload?.size_bytes);
  if (!validDriveId(runId) || !mimeType || !Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > MAX_TRACK_RECORDING_SIZE_BYTES) {
    sendError('Invalid drive recording metadata', 'invalid_metadata');
    return;
  }

  const run = await driveTracksStore.getRunById(runId);
  if (!run || run.user_id !== client.userId) {
    sendError('Track run not found', 'run_not_found');
    return;
  }

  const extension = getTrackRecordingFileExtension(mimeType);
  if (!extension) {
    sendError('Unsupported drive recording format', 'unsupported_format');
    return;
  }

  const upload = createPendingUpload({
    kind: 'track_recording',
    channelId: run.channel_id,
    userId: client.userId,
    runId,
    originalName: `drive-run-${runId}.${extension}`,
    mimeType,
    expectedSize
  });

  client.ws.send(JSON.stringify({
    type: 'drive_recording_ready',
    payload: {
      upload_id: upload.uploadId,
      run_id: runId,
      chunk_size_bytes: MAX_UPLOAD_CHUNK_SIZE_BYTES,
      max_file_size_bytes: MAX_TRACK_RECORDING_SIZE_BYTES
    }
  }));
};

const handleDriveRecordingChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string }
) => appendUploadChunk(client, payload, 'drive_recording_chunk_ack', 'track_recording');

const handleDriveRecordingAbort = async (client: ClientConnection, payload: { upload_id?: string }) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  if (!uploadId) return;
  const pending = getPendingUpload(uploadId);
  if (!pending || pending.userId !== client.userId || pending.kind !== 'track_recording') return;
  abortPendingUpload(uploadId);
  client.ws.send(JSON.stringify({ type: 'drive_recording_aborted', payload: { upload_id: uploadId } }));
};

const handleDriveRecordingComplete = async (
  client: ClientConnection,
  payload: { upload_id?: string; duration_ms?: number }
) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  const pending = uploadId ? getPendingUpload(uploadId) : null;
  if (!pending || pending.kind !== 'track_recording' || pending.userId !== client.userId || !pending.runId) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: {
        message: 'Recording upload session not found',
        code: 'upload_session_not_found',
        ...(uploadId ? { upload_id: uploadId } : {})
      }
    }));
    return;
  }

  const rawDuration = typeof payload?.duration_ms === 'number' ? payload.duration_ms : Number(payload?.duration_ms);
  const durationMs = Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.min(Math.round(rawDuration), TRACK_RECORDING_MAX_DURATION_MS + TRACK_RECORDING_DURATION_SLACK_MS)
    : null;
  if (durationMs === null) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Invalid recording duration', code: 'invalid_duration', run_id: pending.runId, upload_id: uploadId }
    }));
    return;
  }

  try {
    const run = await driveTracksStore.getRunById(pending.runId);
    if (!run || run.user_id !== client.userId) throw new Error('Track run not found');
    // Retried uploads overwrite the previous clip for the run; remember it for cleanup.
    const previousRecording = await driveTracksStore.getRunRecording(pending.runId).catch(() => null);

    const storageRuntime = await getStorageRuntimeConfig();
    const mimeType = pending.mimeType || 'video/webm';
    const finalized = storageRuntime.storageType === 's3' && storageRuntime.s3Config
      ? await finalizePendingUpload(uploadId, {
          storageType: 's3',
          s3Config: storageRuntime.s3Config,
          s3KeyOverride: buildTrackRecordingS3Key(storageRuntime.s3Config.prefix, pending.runId, pending.storageName)
        })
      : await finalizePendingUpload(uploadId, {
          storageType: 'data_dir',
          localTargetPath: getSafeLocalTrackRecordingPath(pending.runId, pending.storageName)
        });

    const saved = await driveTracksStore.setRunRecording(pending.runId, {
      storage_provider: finalized.storageProvider,
      storage_key: finalized.storageKey,
      storage_name: finalized.storageName,
      mime_type: mimeType,
      size_bytes: pending.expectedSize,
      duration_ms: durationMs
    });
    if (!saved) {
      // The run was deleted while the clip was uploading; do not leave an orphaned file behind.
      await deleteTrackRecording({
        runId: pending.runId,
        storageProvider: finalized.storageProvider,
        storageKey: finalized.storageKey,
        storageName: finalized.storageName,
        persistedS3Config: storageRuntime.s3Config ?? null
      });
      throw new Error('Track run no longer exists');
    }
    trackRecordings.complete(pending.runId);

    if (previousRecording
      && !(previousRecording.storage_provider === finalized.storageProvider && previousRecording.storage_name === finalized.storageName)) {
      await deleteTrackRecording({
        runId: pending.runId,
        storageProvider: previousRecording.storage_provider,
        storageKey: previousRecording.storage_key,
        storageName: previousRecording.storage_name,
        persistedS3Config: storageRuntime.s3Config ?? null
      }).catch(() => { /* the new clip is already saved; a stale file is non-fatal */ });
    }

    connectionManager.broadcastToAuthenticated({
      type: 'drive_track_recording_ready',
      payload: { channel_id: run.channel_id, track_id: run.track_id, run_id: pending.runId }
    });
    client.ws.send(JSON.stringify({ type: 'drive_recording_saved', payload: { run_id: pending.runId } }));
  } catch (error) {
    try { abortPendingUpload(uploadId); } catch { /* ignore */ }
    const message = error instanceof Error ? error.message : 'Failed to save the recording';
    // A missing run means the clip can never be attached; any other failure can be retried.
    const code = message === 'Track run not found' || message === 'Track run no longer exists' ? 'run_not_found' : 'save_failed';
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message, code, run_id: pending.runId, upload_id: uploadId }
    }));
  }
};

const handleDriveRecordingUrl = async (client: ClientConnection, payload: { run_id?: string; request_id?: string }) => {
  const requestId = typeof payload?.request_id === 'string' ? payload.request_id : null;
  const replyError = (message: string) => {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId } }));
  };
  if (!client.userId) {
    replyError('Authentication required.');
    return;
  }
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  if (!validDriveId(runId)) {
    replyError('Run identifier is required.');
    return;
  }

  const recording = await driveTracksStore.getRunRecording(runId);
  if (!recording) {
    replyError('No recording is available for this run.');
    return;
  }

  const extension = path.extname(recording.storage_name) || '.webm';
  const url = await buildTrackRecordingClientUrl({
    runId,
    storageProvider: recording.storage_provider,
    storageKey: recording.storage_key,
    storageName: recording.storage_name,
    mimeType: recording.mime_type,
    persistedS3Config: await getPersistedS3Config(),
    download: true
  });
  if (!url) {
    replyError('Recording is not available right now.');
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'drive_recording_url',
    payload: {
      request_id: requestId,
      run_id: runId,
      url,
      file_name: `drive-run-${runId}${extension}`,
      mime_type: recording.mime_type
    }
  }));
};

const handleDriveRecordingStatus = async (client: ClientConnection, payload: { run_id?: string; request_id?: string }) => {
  const requestId = typeof payload?.request_id === 'string' ? payload.request_id : null;
  const replyError = (message: string) => {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId } }));
  };
  if (!client.userId) {
    replyError('Authentication required.');
    return;
  }
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  if (!validDriveId(runId)) {
    replyError('Run identifier is required.');
    return;
  }

  // Used by the client's durable upload queue so a retried clip is not uploaded twice.
  const recording = await driveTracksStore.getRunRecording(runId).catch(() => null);
  client.ws.send(JSON.stringify({
    type: 'drive_recording_status',
    payload: { request_id: requestId, run_id: runId, has_recording: Boolean(recording) }
  }));
};

/** Message types this module answers. */
export const driveRecordingHandlers: HandlerMap = {
  drive_recording_begin: handleDriveRecordingBegin,
  drive_recording_chunk: handleDriveRecordingChunk,
  drive_recording_complete: handleDriveRecordingComplete,
  drive_recording_abort: handleDriveRecordingAbort,
  drive_recording_url: handleDriveRecordingUrl,
  drive_recording_status: handleDriveRecordingStatus
};
