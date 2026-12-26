import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {WebSocketServer} from 'ws';
import dotenv from 'dotenv';
import {clientAddress} from './clientAddress';
import {databaseReady, dataDir} from './db';
import {handlePictureRequest} from './http/pictures';
import {handleMcpRequest} from './http/mcp';
import {handleTagRequest} from './http/tag';
import {handleWebhookRequest} from './http/webhooks';
import {createWorker, logMediasoupNetworkConfig} from './mediasoup';
import {getClientIceConfig} from './turn';
import {probeTurnServerConfig} from './turnProbe';
import {connectionManager} from './ws/connectionManager';
import {handleMessage, handleClientDisconnect} from './ws/handlers';
import {startEvents} from './ws/features/events';
import {startPolls} from './ws/features/polls';
import {startAfkCheck} from './ws/features/voiceActivity';
import {startAutoArchive} from './ws/features/threads';
import {startTemporaryChannels} from './ws/features/voiceChannels';
import {startInboxFiles} from './ws/inboxFiles';
import { setAdminKeyEnabled } from './admin';
import { startRssPolling } from './rssPolling';
import { getServer, getServerStorageSettings, getUsersWithLegacyDataUrlAvatars, hasAdminUser, updateUserProfile } from './models';
import { hasValidFileSignature } from './storage/fileSignature';
import { serveExpression } from './storage/expressionFiles';
import type { S3StorageConfig } from './storage/s3Storage';
import { getFileStreamFromS3 } from './storage/s3Storage';
import { parseUserAvatarDataUrl, storeUserAvatar } from './storage/userAvatarStorage';
import { getSafeLocalTrackRecordingPath } from './storage/trackRecordingStorage';

dotenv.config();

const PORT = process.env.PORT ? ~~process.env.PORT : 1337;
const HOST = process.env.LISTEN_IP || '0.0.0.0';
const MAX_HEARTBEAT_INTERVAL_MS = 2147483647;
const WS_HEARTBEAT_INTERVAL_MS = (() => {
    const rawValue = process.env.WS_HEARTBEAT_INTERVAL_MS;
    if (rawValue == null || rawValue === '') return 30000;
    if (/^\d+$/.test(rawValue)) {
        const parsedValue = Number.parseInt(rawValue, 10);
        if (parsedValue > 0 && parsedValue <= MAX_HEARTBEAT_INTERVAL_MS) return parsedValue;
    }
    if (typeof console.warn === 'function') {
        console.warn(`[WS] Invalid positive integer in WS_HEARTBEAT_INTERVAL_MS: ${rawValue}. Using fallback 30000.`);
    }
    return 30000;
})();
const serverIconsRootDir = path.resolve(dataDir, 'server-icons');
const userAvatarsRootDir = path.resolve(dataDir, 'user-avatars');
const driverAvatarsRootDir = path.resolve(dataDir, 'driver-avatars');
const filesRootDir = path.resolve(dataDir, 'files');
const emojiAssetsRootDir = path.resolve(process.cwd(), 'client', 'public', 'svg');
const DEFAULT_FILE_CACHE_CONTROL = 'public, max-age=300';
const EMOJI_CACHE_CONTROL = 'public, max-age=31536000, immutable';

// Members upload these files: opened directly, SVG and HTML could otherwise run scripts on this address.
const protectContent = (contentType: string): Record<string, string> => /svg|html|xml/i.test(contentType)
    ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" } : {};

const streamS3File = async (req: http.IncomingMessage, res: http.ServerResponse, key: string, config: S3StorageConfig, fallbackContentType: string | null = null) => {
    const rangeHeader = req.headers.range?.trim() || null;
    const normalizedRange = rangeHeader && /^bytes=(\d*)-(\d*)$/i.test(rangeHeader) ? rangeHeader : null;
    const response = await getFileStreamFromS3({
        config,
        key,
        range: normalizedRange
    });

    const contentType = getFileContentType(key, response.contentType || fallbackContentType);
    const isPartial = Boolean(normalizedRange && response.contentRange);
    const headers: Record<string, string | number> = {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=300',
        'Accept-Ranges': response.acceptRanges || MEDIA_RANGE_HEADER
    };

    if (response.contentLength !== null) {
        headers['Content-Length'] = response.contentLength;
    }
    if (response.contentRange) {
        headers['Content-Range'] = response.contentRange;
    }

    res.writeHead(isPartial ? 206 : 200, { ...headers, ...protectContent(contentType) });
    await pipeline(response.body, res);
};

const getIconContentType = (filePath: string) => {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.png':
            return 'image/png';
        case '.jpg':
        case '.jpeg':
            return 'image/jpeg';
        case '.webp':
            return 'image/webp';
        case '.gif':
            return 'image/gif';
        default:
            return 'application/octet-stream';
    }
};

const getFileContentType = (filePath: string, fallback: string | null = null) => {
    if (fallback && fallback.trim()) {
        return fallback;
    }

    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.png':
            return 'image/png';
        case '.jpg':
        case '.jpeg':
            return 'image/jpeg';
        case '.webp':
            return 'image/webp';
        case '.gif':
            return 'image/gif';
        case '.svg':
            return 'image/svg+xml';
        case '.txt':
            return 'text/plain; charset=utf-8';
        case '.pdf':
            return 'application/pdf';
        case '.json':
            return 'application/json; charset=utf-8';
        case '.webm':
            return 'video/webm';
        case '.mp4':
        case '.m4v':
            return 'video/mp4';
        case '.mkv':
            return 'video/x-matroska';
        case '.mov':
            return 'video/quicktime';
        case '.ogv':
            return 'video/ogg';
        default:
            return 'application/octet-stream';
    }
};

const sendNotFound = (res: http.ServerResponse) => {
    res.writeHead(404, {'Content-Type': 'text/plain'});
    res.end('Not found\n');
};

const sendServerError = (res: http.ServerResponse) => {
    res.writeHead(500, {'Content-Type': 'text/plain'});
    res.end('Failed to serve file\n');
};

const isAbortedStreamError = (error: unknown) => {
    return error instanceof Error && (
        error.name === 'AbortError'
        || error.message === 'aborted'
        || error.message === 'The operation was aborted'
    );
};

const handleStreamingResponseError = (res: http.ServerResponse, error: unknown, contextMessage: string) => {
    if (isAbortedStreamError(error) || res.destroyed || res.writableEnded) {
        return;
    }

    console.error(contextMessage, error);

    if (res.headersSent) {
        res.destroy();
        return;
    }

    sendServerError(res);
};

const MEDIA_RANGE_HEADER = 'bytes';

const buildBaseFileHeaders = (contentType: string, contentLength: number, cacheControl = DEFAULT_FILE_CACHE_CONTROL, contentDisposition: string | null = null) => ({
    'Content-Type': contentType,
    'Content-Length': contentLength,
    'Accept-Ranges': MEDIA_RANGE_HEADER,
    'Cache-Control': cacheControl,
    ...protectContent(contentType),
    ...(contentDisposition ? { 'Content-Disposition': contentDisposition } : {})
});

const getCacheControlForPath = (filePath: string) => {
    const normalizedRoot = path.resolve(emojiAssetsRootDir);
    const normalizedFilePath = path.resolve(filePath);
    const relativePath = path.relative(normalizedRoot, normalizedFilePath);
    if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath) && path.extname(normalizedFilePath).toLowerCase() === '.svg') {
        return EMOJI_CACHE_CONTROL;
    }

    return DEFAULT_FILE_CACHE_CONTROL;
};

const parseSingleRangeHeader = (rangeHeader: string | undefined, size: number) => {
    if (!rangeHeader) {
        return null;
    }

    const trimmed = rangeHeader.trim();
    const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
    if (!match) {
        return { malformed: true as const };
    }

    const startRaw = match[1] || '';
    const endRaw = match[2] || '';
    if (!startRaw && !endRaw) {
        return { malformed: true as const };
    }

    let start: number;
    let end: number;

    if (!startRaw) {
        const suffixLength = Number.parseInt(endRaw, 10);
        if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
            return { malformed: true as const };
        }
        if (suffixLength >= size) {
            start = 0;
        } else {
            start = size - suffixLength;
        }
        end = size - 1;
    } else {
        start = Number.parseInt(startRaw, 10);
        if (!Number.isFinite(start) || start < 0 || start >= size) {
            return { unsatisfiable: true as const };
        }

        if (!endRaw) {
            end = size - 1;
        } else {
            end = Number.parseInt(endRaw, 10);
            if (!Number.isFinite(end) || end < start) {
                return { malformed: true as const };
            }
            if (end >= size) {
                end = size - 1;
            }
        }
    }

    return {
        start,
        end,
        length: end - start + 1
    };
};

const sendRangeNotSatisfiable = (res: http.ServerResponse, size: number) => {
    res.writeHead(416, {
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': MEDIA_RANGE_HEADER
    });
    res.end();
};

const streamLocalFile = async (req: http.IncomingMessage, res: http.ServerResponse, filePath: string, fallbackContentType: string | null = null, contentDisposition: string | null = null) => {
    const stats = await fs.promises.stat(filePath);
    const parsedRange = parseSingleRangeHeader(req.headers.range, stats.size);
    const contentType = getFileContentType(filePath, fallbackContentType);
    const cacheControl = getCacheControlForPath(filePath);

    if (parsedRange && 'malformed' in parsedRange) {
        res.writeHead(200, buildBaseFileHeaders(contentType, stats.size, cacheControl, contentDisposition));
        await pipeline(fs.createReadStream(filePath), res);
        return;
    }

    if (parsedRange && 'unsatisfiable' in parsedRange) {
        sendRangeNotSatisfiable(res, stats.size);
        return;
    }

    if (!parsedRange) {
        res.writeHead(200, buildBaseFileHeaders(contentType, stats.size, cacheControl, contentDisposition));
        await pipeline(fs.createReadStream(filePath), res);
        return;
    }

    res.writeHead(206, {
        ...buildBaseFileHeaders(contentType, parsedRange.length, cacheControl, contentDisposition),
        'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${stats.size}`
    });
    await pipeline(fs.createReadStream(filePath, { start: parsedRange.start, end: parsedRange.end }), res);
};

const isSafeServerId = (value: string) => /^[a-zA-Z0-9-]+$/.test(value);
const isSafeUserId = (value: string) => /^[a-zA-Z0-9-]+$/.test(value);

const isSafeStorageName = (value: string) => {
    if (!value) return false;
    if (value !== path.basename(value)) return false;
    if (value.includes('..')) return false;
    return true;
};

const MAX_USER_AVATAR_SIZE_BYTES = 10 * 1024 * 1024;

const migrateLegacyUserAvatarDataUrls = async () => {
    const storageSettings = await getServerStorageSettings();
    const storageType = storageSettings?.storageType === 's3' ? 's3' : 'data_dir';
    const s3Config = storageSettings?.s3 ?? null;
    const legacyUsers = await getUsersWithLegacyDataUrlAvatars();

    if (!legacyUsers.length) {
        return;
    }

    console.log(`[avatar-migration] Found ${legacyUsers.length} legacy user avatar data URL${legacyUsers.length === 1 ? '' : 's'} to backfill.`);

    let migratedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const user of legacyUsers) {
        try {
            if (user.avatar_storage_provider && user.avatar_storage_name) {
                skippedCount += 1;
                continue;
            }

            const parsedAvatar = parseUserAvatarDataUrl(user.avatar_url, MAX_USER_AVATAR_SIZE_BYTES);
            if (!parsedAvatar) {
                skippedCount += 1;
                continue;
            }

            const storedAvatar = await storeUserAvatar({
                userId: user.id,
                parsedAvatar,
                storageType,
                s3Config
            });

            await updateUserProfile({
                id: user.id,
                avatar_url: null,
                avatar_mime_type: storedAvatar.mimeType,
                avatar_storage_provider: storedAvatar.storageProvider,
                avatar_storage_key: storedAvatar.storageKey,
                avatar_storage_name: storedAvatar.storageName
            });

            migratedCount += 1;
        } catch (error) {
            failedCount += 1;
            console.error(`[avatar-migration] Failed to migrate legacy avatar for user ${user.id}:`, error);
        }
    }

    console.log(`[avatar-migration] Backfill finished: migrated=${migratedCount}, skipped=${skippedCount}, failed=${failedCount}.`);
};

const isSafeChannelId = (value: string) => /^[a-zA-Z0-9-]+$/.test(value);

const isSafeS3Key = (value: string) => {
    const trimmed = (value || '').trim();
    if (!trimmed) return false;
    if (trimmed.includes('\\') || /[\u0000-\u001F]/.test(trimmed)) return false;
    const segments = trimmed.split('/').filter(Boolean);
    if (!segments.length) return false;
    return segments.every((segment) => segment !== '.' && segment !== '..');
};

const getSafeChannelFilesDir = (channelId: string) => {
    const safeChannelId = (channelId || '').replace(/[^a-zA-Z0-9-]/g, '');
    const dir = path.resolve(filesRootDir, safeChannelId);
    const root = path.resolve(filesRootDir);
    if (!dir.startsWith(root)) {
        throw new Error('Unsafe channel path');
    }
    return dir;
};

const resolveSafeStoredFilePath = (channelId: string, storageName: string) => {
    const channelDir = getSafeChannelFilesDir(channelId);
    const safeStorageName = path.basename(storageName || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
    if (!safeStorageName) {
        throw new Error('Invalid storage name');
    }
    const fullPath = path.resolve(channelDir, safeStorageName);
    if (!fullPath.startsWith(channelDir)) {
        throw new Error('Unsafe file path');
    }
    return fullPath;
};

async function startServer() {
    await databaseReady();
    const server = http.createServer(async (req, res) => {
        // Null for what is no address, such as "//".
        const requestUrl = URL.parse(req.url || '/', 'http://localhost');
        if (!requestUrl) {
            res.writeHead(400).end();
            return;
        }

        if (await handleWebhookRequest(req, res, requestUrl)) return;
        if (await handleMcpRequest(req, res, requestUrl)) return;
        if (await handleTagRequest(req, res, requestUrl)) return;
        if (req.method === 'GET' && await handlePictureRequest(res, requestUrl.pathname)) return;

        if (await serveExpression(req, res, requestUrl.pathname)) return;

        if (req.method === 'GET' && /^(\/files)?\/server-icons\//.test(requestUrl.pathname)) {
            try {
                const serverInfo = await getServer();
                if (!serverInfo?.iconPath) {
                    sendNotFound(res);
                    return;
                }

                // Apps on other addresses keep a small copy for the server list.
                res.setHeader('Access-Control-Allow-Origin', '*');
                if (requestUrl.pathname.startsWith('/server-icons/s3/')) {
                    const encodedKey = requestUrl.pathname.slice('/server-icons/s3/'.length);
                    const key = decodeURIComponent(encodedKey || '');
                    if (!key || serverInfo.iconPath !== `s3:${key}`) {
                        sendNotFound(res);
                        return;
                    }

                    const storageSettings = await getServerStorageSettings();
                    if (!storageSettings?.s3) {
                        sendServerError(res);
                        return;
                    }

                    await streamS3File(req, res, key, storageSettings.s3, getIconContentType(key));
                    return;
                }

                const segments = requestUrl.pathname.replace(/^\/files\//, '/').split('/').filter(Boolean);
                if (segments.length !== 3) {
                    sendNotFound(res);
                    return;
                }

                const serverId = segments[1] || '';
                const storageName = segments[2] || '';

                if (!isSafeServerId(serverId) || !isSafeStorageName(storageName)) {
                    sendNotFound(res);
                    return;
                }

                // Stored with a leading /files since icons were moved into the file area.
                const iconPath = `/server-icons/${serverId}/${storageName}`;
                if (serverInfo.iconPath !== iconPath && serverInfo.iconPath !== `/files${iconPath}`) {
                    sendNotFound(res);
                    return;
                }

                const iconFilePath = path.resolve(serverIconsRootDir, serverId, storageName);
                if (!iconFilePath.startsWith(serverIconsRootDir) || !fs.existsSync(iconFilePath)) {
                    sendNotFound(res);
                    return;
                }

                await streamLocalFile(req, res, iconFilePath, getIconContentType(iconFilePath));
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve server icon:');
                return;
            }
        }

        if (req.method === 'GET' && requestUrl.pathname.startsWith('/files/')) {
            try {
                const segments = requestUrl.pathname.split('/').filter(Boolean);
                if (segments.length !== 3) {
                    sendNotFound(res);
                    return;
                }

                const channelId = segments[1] || '';
                const storageName = segments[2] || '';

                if (!isSafeChannelId(channelId) || !isSafeStorageName(storageName) || !hasValidFileSignature(requestUrl)) {
                    sendNotFound(res);
                    return;
                }

                const filePath = resolveSafeStoredFilePath(channelId, storageName);
                if (!filePath.startsWith(filesRootDir) || !fs.existsSync(filePath)) {
                    sendNotFound(res);
                    return;
                }

                await streamLocalFile(req, res, filePath);
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve stored file:');
                return;
            }
        }

        if (req.method === 'GET' && requestUrl.pathname.startsWith('/track-recordings/')) {
            try {
                const segments = requestUrl.pathname.split('/').filter(Boolean);
                if (segments.length !== 3) {
                    sendNotFound(res);
                    return;
                }

                const runId = segments[1] || '';
                const storageName = segments[2] || '';

                if (!isSafeChannelId(runId) || !isSafeStorageName(storageName)) {
                    sendNotFound(res);
                    return;
                }

                const recordingFilePath = getSafeLocalTrackRecordingPath(runId, storageName);
                if (!fs.existsSync(recordingFilePath)) {
                    sendNotFound(res);
                    return;
                }

                const contentDisposition = requestUrl.searchParams.get('download') === '1'
                    ? `attachment; filename="${storageName}"`
                    : null;
                await streamLocalFile(req, res, recordingFilePath, getFileContentType(recordingFilePath), contentDisposition);
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve track recording:');
                return;
            }
        }

        if (req.method === 'GET' && requestUrl.pathname.startsWith('/user-avatars/')) {
            try {
                const segments = requestUrl.pathname.split('/').filter(Boolean);
                if (segments.length !== 3) {
                    sendNotFound(res);
                    return;
                }

                const userId = segments[1] || '';
                const storageName = segments[2] || '';

                if (!isSafeUserId(userId) || !isSafeStorageName(storageName)) {
                    sendNotFound(res);
                    return;
                }

                const avatarFilePath = path.resolve(userAvatarsRootDir, userId, storageName);
                if (!avatarFilePath.startsWith(userAvatarsRootDir) || !fs.existsSync(avatarFilePath)) {
                    sendNotFound(res);
                    return;
                }

                await streamLocalFile(req, res, avatarFilePath, getIconContentType(avatarFilePath));
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve user avatar:');
                return;
            }
        }

        if (req.method === 'GET' && requestUrl.pathname.startsWith('/driver-avatars/')) {
            try {
                const segments = requestUrl.pathname.split('/').filter(Boolean);
                if (segments.length !== 3) {
                    sendNotFound(res);
                    return;
                }

                const userId = segments[1] || '';
                const storageName = segments[2] || '';

                if (!isSafeUserId(userId) || !isSafeStorageName(storageName)) {
                    sendNotFound(res);
                    return;
                }

                const driverAvatarFilePath = path.resolve(driverAvatarsRootDir, userId, storageName);
                if (!driverAvatarFilePath.startsWith(driverAvatarsRootDir) || !fs.existsSync(driverAvatarFilePath)) {
                    sendNotFound(res);
                    return;
                }

                await streamLocalFile(req, res, driverAvatarFilePath, getIconContentType(driverAvatarFilePath));
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve driver avatar:');
                return;
            }
        }

        if (req.method === 'GET' && requestUrl.pathname.startsWith('/svg/')) {
            try {
                const relativePath = decodeURIComponent(requestUrl.pathname.slice('/svg/'.length));
                const normalizedSegments = relativePath.split('/').filter(Boolean);
                if (normalizedSegments.length !== 1) {
                    sendNotFound(res);
                    return;
                }

                const fileName = normalizedSegments[0] || '';
                if (!/^[0-9a-f-]+\.svg$/i.test(fileName)) {
                    sendNotFound(res);
                    return;
                }

                const emojiFilePath = path.resolve(emojiAssetsRootDir, fileName);
                const relativeEmojiPath = path.relative(emojiAssetsRootDir, emojiFilePath);
                if (relativeEmojiPath.startsWith('..') || path.isAbsolute(relativeEmojiPath) || !fs.existsSync(emojiFilePath)) {
                    sendNotFound(res);
                    return;
                }

                await streamLocalFile(req, res, emojiFilePath, 'image/svg+xml');
                return;
            } catch (error) {
                handleStreamingResponseError(res, error, 'Failed to serve emoji asset:');
                return;
            }
        }

        // Basic HTTP handler
        res.writeHead(200, {'Content-Type': 'text/plain'});
        res.end('RogueCord Server Running\n');
    });

    // Set up WebSocket server attached to the HTTP server
    const wss = new WebSocketServer({server, maxPayload: 18 * 1024 * 1024});

    const interval = setInterval(() => {
        for (const client of connectionManager.getClients()) {
            const ws = client.ws as typeof client.ws | undefined;
            if (!ws || ws.readyState !== 1) continue;
            if (client.isAlive === false) {
                client.missedPongs = (client.missedPongs || 0) + 1;
                if (client.missedPongs >= 3) {
                    console.log(`[WS DEBUG] Terminating inactive connection for ${client.userId || 'unauthenticated'} after ${client.missedPongs} missed heartbeat checks`);
                    try {
                        if (typeof ws.terminate === 'function') ws.terminate();
                    } catch (error) {
                        if (typeof console.warn === 'function') {
                            console.warn('[WS DEBUG] Failed to terminate inactive connection', { userId: client.userId || null, error });
                        }
                    }
                    continue;
                }
            } else {
                client.missedPongs = 0;
            }

            client.isAlive = false;
            try {
                if (typeof ws.ping === 'function') ws.ping();
            } catch (error) {
                if (typeof console.warn === 'function') {
                    console.warn('[WS DEBUG] Failed to ping connection', { userId: client.userId || null, error });
                }
            }
        }
    }, WS_HEARTBEAT_INTERVAL_MS);

    if (interval && typeof (interval as { unref?: () => void }).unref === 'function') {
        (interval as { unref: () => void }).unref();
    }

    wss.on('close', () => {
        clearInterval(interval);
    });

    if (typeof server.on === 'function') {
        server.on('close', () => {
            clearInterval(interval);
        });
    }

    wss.on('connection', (ws, req) => {
        const address = clientAddress(req);
        console.log(`[WS DEBUG] New WebSocket connection from ${address}`);

        const client = connectionManager.addClient(ws, address);

        ws.on('pong', () => {
            client.isAlive = true;
            client.missedPongs = 0;
        });

        ws.on('message', async (message) => {
            client.isAlive = true;
            client.missedPongs = 0;
            // Never log raw payloads: GPS coordinates can also occur in malformed or spoofed messages.
            console.log(`[WS DEBUG] Received message from ${client.userId || 'unauthenticated'}`);
            await handleMessage(client, message.toString());
        });

        ws.on('close', () => {
            console.log(`[WS DEBUG] WebSocket connection closed for ${client.userId || 'unauthenticated'}`);
            handleClientDisconnect(client);
            connectionManager.removeClient(client);
        });

        ws.on('error', (error) => {
            console.error(`[WS DEBUG] WebSocket error for ${client.userId || 'unauthenticated'}:`, error);
        });
    });

    server.listen(PORT, HOST, async () => {
        console.log(`HTTP Server listening on http://${HOST}:${PORT}`);
        console.log(`WebSocket Server listening on ws://${HOST}:${PORT}`);
        const iceConfig = getClientIceConfig();
        if (iceConfig.iceServers?.length) {
            const urls = iceConfig.iceServers.flatMap((server) => server.urls);
            console.log(`TURN relay enabled (UDP only, policy=${iceConfig.iceTransportPolicy}): ${urls.join(', ')}`);
        }
        try {
            await migrateLegacyUserAvatarDataUrls();
        } catch (error) {
            console.error('[avatar-migration] Legacy avatar startup backfill aborted:', error);
        }
        try {
            await createWorker();
            console.log('Mediasoup worker created successfully');
            await logMediasoupNetworkConfig();
            void probeTurnServerConfig();
        } catch (error) {
            console.error('Failed to create Mediasoup worker:', error);
        }
        startRssPolling();
        startAfkCheck();
        startPolls().catch((error) => console.error('Could not start the polls:', error));
        startEvents().catch((error) => console.error('Could not start the events:', error));
        startAutoArchive();
        startInboxFiles();
        startTemporaryChannels().catch((error) => console.error('Could not check temporary channels:', error));
        const adminKey = setAdminKeyEnabled(!(await hasAdminUser()));
        if (adminKey) {
            console.log(`Admin Key: ${adminKey}`);
        }
    });
}

startServer().catch((error) => {
    console.error('Server startup failed:', error);
    process.exit(1);
});
