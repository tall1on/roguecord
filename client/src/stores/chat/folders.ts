import { ref, type Ref } from 'vue';
import { decodeBase64ToArrayBuffer } from '../../utils/uploadWorkerClient';
import type { FolderChannelFile, MessageHandlers } from './types';
import type { useUploads } from './uploads';

const decodeBase64ToBytes = async (base64: string) => {
  try {
    return new Uint8Array(await decodeBase64ToArrayBuffer(base64));
  } catch {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
};

const BLOCKED_FOLDER_UPLOAD_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx',
  'html', 'htm', 'php', 'phtml',
  'exe', 'dll', 'so', 'com', 'scr', 'msi',
  'py', 'pyw', 'python',
  'sh', 'bash', 'zsh',
  'bat', 'cmd',
  'ps1', 'psm1',
  'vbs', 'vbe', 'wsf', 'wsh',
  'jar', 'appimage'
]);

const getBlockedFolderUploadExtension = (fileName: string) => {
  const extension = fileName.split('.').pop()?.trim().toLowerCase() || '';
  if (!extension) {
    return null;
  }
  return BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension) ? extension : null;
};

type FoldersContext = Pick<ReturnType<typeof useUploads>, 'uploadFileOverWebSocket' | 'completeUploads'> & {
  lastError: Ref<string | null>;
  send: (type: string, payload?: any) => boolean;
};

/** The files in folder channels. */
export const useFolders = ({ lastError, send, uploadFileOverWebSocket, completeUploads }: FoldersContext) => {
  const folderFiles = ref<Record<string, FolderChannelFile[]>>({});

  const requestFolderFiles = (channel_id: string) => {
    send('folder_list_files', { channel_id });
  };

  const uploadFolderFile = async (channel_id: string, file: File) => {
    const blockedExtension = getBlockedFolderUploadExtension(file.name);
    if (blockedExtension) {
      throw new Error(`Upload blocked: .${blockedExtension} files are not allowed in folder channels.`);
    }
    await completeUploads([await uploadFileOverWebSocket({ kind: 'folder_file', channelId: channel_id, file })]);
  };

  const downloadFolderFile = (channel_id: string, file_id: string) => {
    send('folder_download_file', { channel_id, file_id });
  };

  const deleteFolderFile = (channel_id: string, file_id: string) => {
    if (!channel_id || !file_id) {
      lastError.value = 'Channel ID and file ID are required';
      return;
    }

    send('folder_delete_file', { channel_id, file_id });
  };

  const handlers: MessageHandlers = {
    folder_files_list: (payload: any) => {
      const channelId = payload.channel_id as string;
      if (!channelId) return;
      folderFiles.value[channelId] = Array.isArray(payload.files) ? payload.files : [];
    },
    folder_file_uploaded: (payload: any) => {
      const channelId = payload.channel_id as string;
      const file = payload.file as FolderChannelFile | undefined;
      if (!channelId || !file?.id) return;
      const existing = folderFiles.value[channelId] || [];
      if (existing.some((f) => f.id === file.id)) {
        return;
      }
      folderFiles.value[channelId] = [file, ...existing];
    },
    folder_file_deleted: (payload: any) => {
      const channelId = payload.channel_id as string;
      const fileId = payload.file_id as string;
      if (!channelId || !fileId) return;

      const existing = folderFiles.value[channelId] || [];
      folderFiles.value[channelId] = existing.filter((file) => file.id !== fileId);
    },
    folder_file_download: async (payload: any) => {
      const file = payload.file as { original_name?: string; mime_type?: string | null } | undefined;
      const dataBase64 = payload.data_base64 as string | undefined;
      if (!file?.original_name || !dataBase64) return;

      const bytes = await decodeBase64ToBytes(dataBase64);
      const blob = new Blob([bytes], { type: file.mime_type || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.original_name;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    }
  };

  return { folderFiles, requestFolderFiles, uploadFolderFile, downloadFolderFile, deleteFolderFile, handlers };
};
