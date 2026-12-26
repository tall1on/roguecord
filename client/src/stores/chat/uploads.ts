import { ref } from 'vue';
import { buildRawJsonMessage } from '../../utils/uploadWorkerClient';
import type { SocketWait } from './socketWait';
import type { PendingMessageUploadProgress } from './types';

const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return window.btoa(binary);
};

type UploadsContext = SocketWait & {
  isSocketOpen: () => boolean;
  send: (type: string, payload?: any) => boolean;
  sendRaw: (raw: string) => boolean;
};

/** Files on their way to the server in chunks. */
export const useUploads = ({ isSocketOpen, send, sendRaw, waitForSocketMessage, failSocketWait }: UploadsContext) => {
  const pendingMessageUploadProgress = ref<PendingMessageUploadProgress[] | null>(null);

  const setPendingMessageUploadProgress = (progress: PendingMessageUploadProgress[] | null) => {
    pendingMessageUploadProgress.value = progress;
  };

  const clearPendingMessageUploadProgress = () => {
    pendingMessageUploadProgress.value = null;
  };

  // Small enough that a slow connection can still answer pings and confirm chunks in time.
  const MAX_UPLOAD_CHUNK_SIZE_BYTES = 1024 * 1024;

  const UPLOAD_ACK_TIMEOUT_MS = 120_000;

  const normalizeUploadChunkSize = (sizeBytes: number) => {
    const boundedSize = Math.min(sizeBytes > 0 ? sizeBytes : MAX_UPLOAD_CHUNK_SIZE_BYTES, MAX_UPLOAD_CHUNK_SIZE_BYTES);
    return Math.max(3, Math.floor(boundedSize / 3) * 3);
  };

  const uploadChunkSizeBytes = normalizeUploadChunkSize(MAX_UPLOAD_CHUNK_SIZE_BYTES);

  const readBlobAsArrayBuffer = (blob: Blob) => {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (!(reader.result instanceof ArrayBuffer)) {
          reject(new Error('Failed to read file chunk'));
          return;
        }
        resolve(reader.result);
      };
      reader.onerror = () => reject(new Error('Failed to read file chunk'));
      reader.readAsArrayBuffer(blob);
    });
  };

  const buildUploadChunkRawMessage = async (
    messageType: 'upload_file_chunk' | 'drive_recording_chunk',
    uploadId: string,
    offset: number,
    blob: Blob
  ) => {
    try {
      return await buildRawJsonMessage({
        type: messageType,
        payload: { upload_id: uploadId, offset },
        blob,
        field: 'data_base64'
      });
    } catch {
      const arrayBuffer = await readBlobAsArrayBuffer(blob);
      const dataBase64 = arrayBufferToBase64(arrayBuffer);
      return JSON.stringify({
        type: messageType,
        payload: { upload_id: uploadId, offset, data_base64: dataBase64 }
      });
    }
  };

  type UploadedFile = { uploadId: string; multiple: boolean };

  // An error belongs to an upload if it names it. Older servers never do, so there any error counts.
  const isUploadError = (message: any, upload: UploadedFile) => message?.type === 'error'
    && (message.payload?.upload_id === upload.uploadId || (!upload.multiple && !message.payload?.upload_id));

  const uploadFileOverWebSocket = async (input: {
    kind: 'message_attachment' | 'folder_file';
    channelId: string;
    file: File;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
  }): Promise<UploadedFile> => {
    if (!isSocketOpen()) {
      throw new Error('WebSocket not connected');
    }

    const makeUploadError = (payload: any, fallback: string) => {
      const failure = new Error(typeof payload?.message === 'string' ? payload.message : fallback) as Error & { code?: string };
      if (typeof payload?.code === 'string') failure.code = payload.code;
      return failure;
    };

    const readyPromise = waitForSocketMessage((message) => {
      if (message?.type === 'file_upload_ready' && message?.payload?.channel_id === input.channelId) {
        return message.payload as { upload_id: string; chunk_size_bytes?: number; multiple?: boolean };
      }
      if (message?.type === 'error') {
        throw makeUploadError(message?.payload, 'Upload initialization failed');
      }
      return null;
    });

    if (!send('begin_file_upload', {
      kind: input.kind,
      channel_id: input.channelId,
      file_name: input.file.name,
      mime_type: input.file.type || 'application/octet-stream',
      size_bytes: input.file.size
    })) {
      return await failSocketWait(readyPromise, new Error('WebSocket not connected'));
    }

    const ready = await readyPromise;
    const uploadId = ready.upload_id;
    const upload: UploadedFile = { uploadId, multiple: ready.multiple === true };
    const chunkSize = typeof ready.chunk_size_bytes === 'number' && ready.chunk_size_bytes > 0
      ? normalizeUploadChunkSize(ready.chunk_size_bytes)
      : uploadChunkSizeBytes;

    let offset = 0;
    while (offset < input.file.size) {
      if (!isSocketOpen()) {
        throw new Error('WebSocket not connected');
      }
      const end = Math.min(offset + chunkSize, input.file.size);
      const rawMessage = await buildUploadChunkRawMessage(
        'upload_file_chunk',
        uploadId,
        offset,
        input.file.slice(offset, end)
      );
      if (!isSocketOpen()) {
        throw new Error('WebSocket not connected');
      }

      const ackPromise = waitForSocketMessage((message) => {
        if (message?.type === 'file_upload_chunk_ack' && message?.payload?.upload_id === uploadId) {
          return message.payload as { received_bytes: number };
        }
        if (isUploadError(message, upload)) {
          throw makeUploadError(message?.payload, 'Upload chunk failed');
        }
        return null;
      }, UPLOAD_ACK_TIMEOUT_MS);

      if (!sendRaw(rawMessage)) {
        return await failSocketWait(ackPromise, new Error('WebSocket not connected'));
      }

      const ack = await ackPromise;
      offset = ack.received_bytes;
      input.onProgress?.(offset, input.file.size);
    }

    return upload;
  };

  const completeUploads = async (uploads: UploadedFile[], content?: string, replyToMessageId?: string | null) => {
    const upload = uploads[0]!;
    // Copying large files to S3 can take the server a while.
    const completed = upload.multiple ? waitForSocketMessage((message) => {
      if (isUploadError(message, upload)) throw new Error(message.payload?.message || 'Upload failed');
      return message?.type === 'file_upload_completed' && message.payload?.upload_id === upload.uploadId ? true : null;
    }, 10 * 60_000) : null;
    const sent = send('complete_file_upload', {
      upload_id: upload.uploadId,
      ...(uploads.length > 1 ? { upload_ids: uploads.map(({ uploadId }) => uploadId) } : {}),
      content,
      reply_to_message_id: replyToMessageId || null
    });
    if (sent) return void await completed;
    const error = new Error('WebSocket not connected');
    if (completed) await failSocketWait(completed, error);
    throw error;
  };

  const uploadTrackRecording = async (input: {
    runId: string;
    file: Blob;
    mimeType: string;
    durationMs: number;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
  }) => {
    if (!isSocketOpen()) {
      throw new Error('Connect to the guild before uploading the recording');
    }

    // Recording errors are matched by their run/upload id so an unrelated socket error cannot
    // abort an in-flight upload, and the server's code is preserved for retry decisions.
    const makeRecordingError = (payload: any, fallback: string) => {
      const failure = new Error(typeof payload?.message === 'string' ? payload.message : fallback) as Error & { code?: string };
      if (typeof payload?.code === 'string') failure.code = payload.code;
      return failure;
    };

    const readyPromise = waitForSocketMessage((message) => {
      if (message?.type === 'drive_recording_ready' && message?.payload?.run_id === input.runId) {
        return message.payload as { upload_id: string; chunk_size_bytes?: number };
      }
      if (message?.type === 'error' && message?.payload?.run_id === input.runId) {
        throw makeRecordingError(message.payload, 'Recording upload initialization failed');
      }
      return null;
    });

    if (!send('drive_recording_begin', {
      run_id: input.runId,
      mime_type: input.mimeType || 'video/webm',
      size_bytes: input.file.size
    })) {
      return await failSocketWait(readyPromise, new Error('WebSocket not connected'));
    }

    const ready = await readyPromise;
    const uploadId = ready.upload_id;
    const chunkSize = typeof ready.chunk_size_bytes === 'number' && ready.chunk_size_bytes > 0
      ? normalizeUploadChunkSize(ready.chunk_size_bytes)
      : uploadChunkSizeBytes;

    let offset = 0;
    while (offset < input.file.size) {
      if (!isSocketOpen()) {
        throw new Error('WebSocket not connected');
      }
      const end = Math.min(offset + chunkSize, input.file.size);
      const rawMessage = await buildUploadChunkRawMessage(
        'drive_recording_chunk',
        uploadId,
        offset,
        input.file.slice(offset, end)
      );
      if (!isSocketOpen()) {
        throw new Error('WebSocket not connected');
      }

      const ackPromise = waitForSocketMessage((message) => {
        if (message?.type === 'drive_recording_chunk_ack' && message?.payload?.upload_id === uploadId) {
          return message.payload as { received_bytes: number };
        }
        if (message?.type === 'error' && message?.payload?.upload_id === uploadId) {
          throw makeRecordingError(message.payload, 'Recording upload chunk failed');
        }
        return null;
      }, UPLOAD_ACK_TIMEOUT_MS);

      if (!sendRaw(rawMessage)) {
        return await failSocketWait(ackPromise, new Error('WebSocket not connected'));
      }

      const ack = await ackPromise;
      offset = ack.received_bytes;
      input.onProgress?.(offset, input.file.size);
    }

    const savedPromise = waitForSocketMessage((message) => {
      if (message?.type === 'drive_recording_saved' && message?.payload?.run_id === input.runId) {
        return message.payload as { run_id: string };
      }
      if (message?.type === 'error'
        && (message?.payload?.upload_id === uploadId || message?.payload?.run_id === input.runId)) {
        throw makeRecordingError(message.payload, 'Recording upload failed');
      }
      return null;
    }, UPLOAD_ACK_TIMEOUT_MS);

    if (!send('drive_recording_complete', { upload_id: uploadId, duration_ms: input.durationMs })) {
      return await failSocketWait(savedPromise, new Error('WebSocket not connected'));
    }
    await savedPromise;
  };

  /**
   * Uploads files that belong together and gives them to `use`. If anything fails, the server forgets them. Older
   * servers can only attach one file to a message, those are given to `useSingle` one by one.
   */
  const uploadTogether = async <T>(
    channel_id: string, files: File[], use: (uploads: UploadedFile[]) => Promise<T>, useSingle: (upload: UploadedFile, index: number) => Promise<void>
  ): Promise<T | undefined> => {
    const progress = files.map((file) => ({ fileName: file.name, loadedBytes: 0, totalBytes: file.size }));
    setPendingMessageUploadProgress(progress);
    const uploads: UploadedFile[] = [];
    try {
      for (const [index, file] of files.entries()) {
        const upload = await uploadFileOverWebSocket({
          kind: 'message_attachment',
          channelId: channel_id,
          file,
          onProgress: (loadedBytes) => {
            progress[index]!.loadedBytes = loadedBytes;
            setPendingMessageUploadProgress(progress.map((entry) => ({ ...entry })));
          }
        });
        if (upload.multiple) uploads.push(upload);
        else await useSingle(upload, index);
      }
      return uploads.length ? await use(uploads) : undefined;
    } catch (error) {
      for (const { uploadId } of uploads) send('abort_file_upload', { upload_id: uploadId });
      throw error;
    } finally {
      clearPendingMessageUploadProgress();
    }
  };

  const sendMessageWithAttachments = async (channel_id: string, content: string, files: File[], reply_to_message_id?: string | null) => {
    await uploadTogether(channel_id, files, (uploads) => completeUploads(uploads, content, reply_to_message_id),
      (upload, index) => completeUploads([upload], index ? '' : content, index ? null : reply_to_message_id));
  };

  /** For something else than `complete_file_upload` that takes the ids of the uploads. */
  const uploadMessageFiles = async <T>(channel_id: string, files: File[], use: (uploadIds: string[]) => Promise<T>): Promise<T> =>
    (await uploadTogether(channel_id, files, (uploads) => use(uploads.map(({ uploadId }) => uploadId)), async () => { throw new Error('This server is too old for that'); }))!;

  return {
    pendingMessageUploadProgress,
    clearPendingMessageUploadProgress,
    uploadFileOverWebSocket,
    completeUploads,
    uploadTrackRecording,
    sendMessageWithAttachments,
    uploadMessageFiles
  };
};
