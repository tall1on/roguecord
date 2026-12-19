import sqlite3 from 'sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { keyId } from './authKeys';
import { migrateChannelsSchema } from './channelMigration';
import { migrateDriveGeocodeCache } from './driveGeocodeMigration';
import { migrateDriveTracks } from './driveTracksMigration';
import {
  ADMIN_ROLE_KEY,
  ALL_SERVER_PERMISSIONS,
  ALL_USERS_ROLE_KEY,
  LEGACY_SERVER_ROLE_KEYS,
  getDefaultPermissionsForRoleKey,
  normalizeRoleKey,
  serializeServerRolePermissions
} from './permissions';

const EMPTY_PERMISSIONS_JSON = JSON.stringify([]);
const ADMIN_PERMISSIONS_JSON = JSON.stringify(ALL_SERVER_PERMISSIONS);
const LEGACY_ROLE_METADATA: Record<string, { name: string; color: string | null; position: number }> = {
  owner: { name: 'Owner', color: '#f59e0b', position: 3 },
  moderator: { name: 'Moderator', color: '#3b82f6', position: 2 },
  mod: { name: 'Mod', color: '#3b82f6', position: 1 }
};

export const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'roguecord.db');

let resolveChannelsSchemaReady: (() => void) | null = null;
let rejectChannelsSchemaReady: ((error: Error) => void) | null = null;

export const channelsSchemaReady = new Promise<void>((resolve, reject) => {
  resolveChannelsSchemaReady = resolve;
  rejectChannelsSchemaReady = reject;
});

let serversSchemaMigrated = false;
let usersSchemaMigrated = false;
let rolesSchemaMigrated = false;
let userServerRolesSchemaMigrated = false;
let channelsTableCreated = false;
let folderFilesSchemaMigrated = false;
let messageAttachmentsSchemaMigrated = false;
let messagesSchemaMigrated = false;
let messageReactionsSchemaMigrated = false;
let driveGeocodeSchemaMigrated = false;
let driveTracksSchemaMigrated = false;

function failSchemaInitialization(error: Error) {
  rejectChannelsSchemaReady?.(error);
}

function markSchemaStepDone(step: 'servers' | 'users' | 'roles' | 'user_server_roles' | 'channels' | 'folder_files' | 'message_attachments' | 'messages' | 'message_reactions' | 'drive_geocode_cache' | 'drive_tracks') {
  if (step === 'servers') serversSchemaMigrated = true;
  if (step === 'users') usersSchemaMigrated = true;
  if (step === 'roles') rolesSchemaMigrated = true;
  if (step === 'user_server_roles') userServerRolesSchemaMigrated = true;
  if (step === 'channels') channelsTableCreated = true;
  if (step === 'folder_files') folderFilesSchemaMigrated = true;
  if (step === 'message_attachments') messageAttachmentsSchemaMigrated = true;
  if (step === 'messages') messagesSchemaMigrated = true;
  if (step === 'message_reactions') messageReactionsSchemaMigrated = true;
  if (step === 'drive_geocode_cache') driveGeocodeSchemaMigrated = true;
  if (step === 'drive_tracks') driveTracksSchemaMigrated = true;

  if (serversSchemaMigrated && usersSchemaMigrated && rolesSchemaMigrated && userServerRolesSchemaMigrated && channelsTableCreated && folderFilesSchemaMigrated && messageAttachmentsSchemaMigrated && messagesSchemaMigrated && messageReactionsSchemaMigrated && driveGeocodeSchemaMigrated && driveTracksSchemaMigrated) {
    // The channel rebuild uses a second writer connection. Do not race startup DDL.
    migrateChannelsTableSchema(error => {
      if (error) failSchemaInitialization(error);
      else resolveChannelsSchemaReady?.();
    });
  }
}

export const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error opening database:', err.message);
    failSchemaInitialization(err);
  } else {
    console.log('Connected to the SQLite database.');
    initializeDatabase();
  }
});

const dbRunAsync = (sql: string, params: any[] = []): Promise<void> => {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
};

const dbAllAsync = <T>(sql: string, params: any[] = []): Promise<T[]> => {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows as T[]);
    });
  });
};

export const normalizeStoredServerRolePositions = async (serverId?: string): Promise<void> => {
  const scopedWhere = serverId ? 'WHERE server_id = ?' : '';
  const scopedParams = serverId ? [serverId] : [];

  await dbRunAsync(
    `
      UPDATE server_roles
      SET position = CASE
        WHEN key = ? THEN 0
        ELSE CASE WHEN COALESCE(position, 0) < 1 THEN 1 ELSE COALESCE(position, 0) END
      END
      ${scopedWhere}
    `,
    [ALL_USERS_ROLE_KEY, ...scopedParams]
  );

  await dbRunAsync(
    `
      UPDATE server_roles
      SET position = (
        SELECT COALESCE(MAX(CASE
          WHEN other.key != ? THEN COALESCE(other.position, 0)
          ELSE 0
        END), 0) + 1
        FROM server_roles other
        WHERE other.server_id = server_roles.server_id
      )
      WHERE key = ?
      ${serverId ? 'AND server_id = ?' : ''}
    `,
    [ADMIN_ROLE_KEY, ADMIN_ROLE_KEY, ...scopedParams]
  );
};

function initializeDatabase() {
  migrateDriveGeocodeCache(db).then(() => markSchemaStepDone('drive_geocode_cache'), failSchemaInitialization);
  migrateDriveTracks(db).then(() => markSchemaStepDone('drive_tracks'), failSchemaInitialization);
  db.serialize(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS dm_members (
        uid TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, kem TEXT NOT NULL, proof TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dm_queue (
        sender TEXT NOT NULL, recipient TEXT NOT NULL, id TEXT NOT NULL,
        body TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(sender,recipient,id)
      );
      CREATE INDEX IF NOT EXISTS dm_inbox ON dm_queue(recipient,expires);
      CREATE INDEX IF NOT EXISTS dm_expiry ON dm_queue(expires);
      CREATE TABLE IF NOT EXISTS dm_prekeys (
        owner TEXT PRIMARY KEY, device TEXT NOT NULL, batch TEXT NOT NULL,
        signature TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0
      );
      CREATE TRIGGER IF NOT EXISTS dm_forget_device AFTER DELETE ON dm_members
        BEGIN DELETE FROM dm_prekeys WHERE owner=OLD.fingerprint; END;
    `, err => { if (err) failSchemaInitialization(err); });
    // Servers Table
    db.run(`
      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT 'My Server',
        icon_path TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        rules_channel_id TEXT,
        welcome_channel_id TEXT,
        storage_type TEXT NOT NULL DEFAULT 'data_dir',
        storage_provider TEXT NOT NULL DEFAULT 'generic_s3',
        storage_provider_url TEXT,
        s3_endpoint TEXT,
        s3_region TEXT,
        s3_bucket TEXT,
        s3_access_key TEXT,
        s3_secret_key TEXT,
        s3_prefix TEXT,
        storage_last_error TEXT,
        storage_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        storage_migration_status TEXT NOT NULL DEFAULT 'idle',
        storage_migration_target TEXT,
        storage_migration_total INTEGER NOT NULL DEFAULT 0,
        storage_migration_done INTEGER NOT NULL DEFAULT 0,
        storage_migration_message TEXT,
        storage_migration_started_at DATETIME,
        storage_migration_updated_at DATETIME
      )
    `, (err) => {
      if (err) {
        console.error('Error creating servers table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateServersTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating servers table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        markSchemaStepDone('servers');
      });
    });

    // Users Table
    db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        public_key TEXT UNIQUE NOT NULL,
        avatar_url TEXT,
        avatar_mime_type TEXT,
        avatar_storage_provider TEXT,
        avatar_storage_key TEXT,
        avatar_storage_name TEXT,
        driver_avatar_url TEXT,
        driver_avatar_mime_type TEXT,
        driver_avatar_storage_provider TEXT,
        driver_avatar_storage_key TEXT,
        driver_avatar_storage_name TEXT,
        status_emoji TEXT,
        status_text TEXT,
        last_ip TEXT,
        presence_status TEXT NOT NULL DEFAULT 'online',
        role TEXT DEFAULT 'user',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `, (err) => {
      if (err) {
        console.error('Error creating users table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateUsersTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating users table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_users_public_key ON users(public_key)');
          db.run('CREATE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE)');
        });

        markSchemaStepDone('users');
      });
    });

    // Server Roles Table
    db.run(`
      CREATE TABLE IF NOT EXISTS server_roles (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        is_deletable INTEGER NOT NULL DEFAULT 1,
        permissions TEXT NOT NULL DEFAULT '[]',
        position INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(server_id, key),
        FOREIGN KEY (server_id) REFERENCES servers(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating server_roles table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateServerRolesTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating server_roles table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_server_roles_server_key ON server_roles(server_id, key)');
          db.run('CREATE INDEX IF NOT EXISTS idx_server_roles_server_position ON server_roles(server_id, position)');
        });

        ensureDefaultServerRoles((ensureErr) => {
          if (ensureErr) {
            console.error('Error ensuring default server roles:', ensureErr.message);
            failSchemaInitialization(ensureErr);
            return;
          }

          markSchemaStepDone('roles');
        });
      });
    });

    // User Server Roles Table
    db.run(`
      CREATE TABLE IF NOT EXISTS user_server_roles (
        user_id TEXT NOT NULL,
        server_role_id TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, server_role_id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (server_role_id) REFERENCES server_roles(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating user_server_roles table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateUserServerRolesTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating user_server_roles table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_user_server_roles_user_id ON user_server_roles(user_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_user_server_roles_role_id ON user_server_roles(server_role_id)');
        });

        markSchemaStepDone('user_server_roles');
      });
    });

    // Categories Table
    db.run(`
      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0
      )
    `);

    // Channels Table
    db.run(`
      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        category_id TEXT,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('text', 'voice', 'rss', 'folder', 'drive')),
        position INTEGER NOT NULL DEFAULT 0,
        feed_url TEXT,
        FOREIGN KEY (category_id) REFERENCES categories(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating channels table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      markSchemaStepDone('channels');
    });

    // File metadata for folder channels
    db.run(`
      CREATE TABLE IF NOT EXISTS folder_channel_files (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        original_name TEXT NOT NULL,
        storage_name TEXT NOT NULL,
        storage_provider TEXT NOT NULL DEFAULT 'data_dir',
        storage_key TEXT,
        mime_type TEXT,
        size_bytes INTEGER NOT NULL,
        uploader_user_id TEXT NOT NULL,
        migrated_to_s3_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (channel_id) REFERENCES channels(id),
        FOREIGN KEY (uploader_user_id) REFERENCES users(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating folder_channel_files table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateFolderChannelFilesStorageSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating folder_channel_files table for storage schema:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_folder_channel_files_channel_id ON folder_channel_files(channel_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_folder_channel_files_uploader_id ON folder_channel_files(uploader_user_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_folder_channel_files_storage_provider ON folder_channel_files(storage_provider)');
        });

        markSchemaStepDone('folder_files');
      });
    });

    // RSS dedupe tracking table
    db.run(`
      CREATE TABLE IF NOT EXISTS rss_channel_items (
        channel_id TEXT NOT NULL,
        item_key TEXT NOT NULL,
        content_fingerprint TEXT,
        message_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (channel_id, item_key),
        FOREIGN KEY (channel_id) REFERENCES channels(id),
        FOREIGN KEY (message_id) REFERENCES messages(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating rss_channel_items table:', err.message);
        return;
      }

      migrateRssChannelItemsForContentDedupe((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating rss_channel_items table for content dedupe:', migrationErr.message);
        }
      });
    });

    // Messages Table
    db.run(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        content TEXT NOT NULL,
        reply_to_message_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (channel_id) REFERENCES channels(id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (reply_to_message_id) REFERENCES messages(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating messages table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateMessagesTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating messages table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        markSchemaStepDone('messages');
      });
    });

    // Message attachments table
    db.run(`
      CREATE TABLE IF NOT EXISTS message_attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        original_name TEXT NOT NULL,
        storage_name TEXT NOT NULL,
        storage_provider TEXT NOT NULL DEFAULT 'data_dir',
        storage_key TEXT,
        mime_type TEXT,
        size_bytes INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (message_id) REFERENCES messages(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating message_attachments table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateMessageAttachmentsTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating message_attachments table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_message_attachments_message_id ON message_attachments(message_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_message_attachments_storage_provider ON message_attachments(storage_provider)');
        });

        markSchemaStepDone('message_attachments');
      });
    });

    // Message reactions table
    db.run(`
      CREATE TABLE IF NOT EXISTS message_reactions (
        message_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (message_id, user_id, emoji),
        FOREIGN KEY (message_id) REFERENCES messages(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating message_reactions table:', err.message);
        failSchemaInitialization(err);
        return;
      }

      migrateMessageReactionsTableSchema((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating message_reactions table:', migrationErr.message);
          failSchemaInitialization(migrationErr);
          return;
        }

        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_message_reactions_message_id ON message_reactions(message_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_message_reactions_user_id ON message_reactions(user_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_message_reactions_emoji ON message_reactions(emoji)');
        });

        markSchemaStepDone('message_reactions');
      });
    });

    // Per-user channel read state (used for persistent unread indicators)
    db.run(`
      CREATE TABLE IF NOT EXISTS channel_read_states (
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        last_read_message_id TEXT,
        last_read_message_created_at DATETIME,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, channel_id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (channel_id) REFERENCES channels(id),
        FOREIGN KEY (last_read_message_id) REFERENCES messages(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating channel_read_states table:', err.message);
        return;
      }

      migrateChannelReadStatesTable((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating channel_read_states table:', migrationErr.message);
          return;
        }

        // Backfill existing user/channel pairs so legacy installs do not mark all history as unread.
        db.run(
          `
            INSERT OR IGNORE INTO channel_read_states (
              user_id,
              channel_id,
              last_read_message_id,
              last_read_message_created_at,
              updated_at
            )
            SELECT
              u.id,
              c.id,
              (
                SELECT m.id
                FROM messages m
                WHERE m.channel_id = c.id
                ORDER BY m.created_at DESC, m.id DESC
                LIMIT 1
              ),
              (
                SELECT m.created_at
                FROM messages m
                WHERE m.channel_id = c.id
                ORDER BY m.created_at DESC, m.id DESC
                LIMIT 1
              ),
              CURRENT_TIMESTAMP
            FROM users u
            CROSS JOIN channels c
          `,
          (seedErr) => {
            if (seedErr) {
              console.error('Error seeding channel_read_states baseline:', seedErr.message);
            }
          }
        );
      });
    });

    // Moderation actions table (supports offline enforcement + audit trail)
    db.run(`
      CREATE TABLE IF NOT EXISTS moderation_actions (
        id TEXT PRIMARY KEY,
        target_user_id TEXT NOT NULL,
        moderator_user_id TEXT NOT NULL,
        action_type TEXT NOT NULL CHECK(action_type IN ('kick', 'ban')),
        reason TEXT,
        delete_mode TEXT NOT NULL DEFAULT 'none' CHECK(delete_mode IN ('none', 'hours', 'all')),
        delete_hours INTEGER,
        blacklist_identity INTEGER NOT NULL DEFAULT 0,
        blacklist_ip INTEGER NOT NULL DEFAULT 0,
        target_ip TEXT,
        enforced INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        enforced_at DATETIME,
        FOREIGN KEY (target_user_id) REFERENCES users(id),
        FOREIGN KEY (moderator_user_id) REFERENCES users(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating moderation_actions table:', err.message);
        return;
      }

      migrateModerationActionsTable((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating moderation_actions table:', migrationErr.message);
        }
      });
    });

    // Ban rules table (persistent enforcement by identity and/or IP)
    db.run(`
      CREATE TABLE IF NOT EXISTS ban_rules (
        id TEXT PRIMARY KEY,
        target_user_id TEXT,
        target_public_key TEXT,
        target_ip TEXT,
        blacklist_identity INTEGER NOT NULL DEFAULT 1,
        blacklist_ip INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        moderator_user_id TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        revoked_at DATETIME,
        FOREIGN KEY (target_user_id) REFERENCES users(id),
        FOREIGN KEY (moderator_user_id) REFERENCES users(id)
      )
    `, (err) => {
      if (err) {
        console.error('Error creating ban_rules table:', err.message);
        return;
      }

      migrateBanRulesTable((migrationErr) => {
        if (migrationErr) {
          console.error('Error migrating ban_rules table:', migrationErr.message);
        }
      });
    });

    // Ensure default server exists
    db.get('SELECT count(*) as count FROM servers', (err, row: any) => {
      if (err) {
        console.error('Error checking servers:', err);
        return;
      }
      if (row.count === 0) {
        const serverId = crypto.randomUUID();
        db.run('INSERT INTO servers (id, name, title) VALUES (?, ?, ?)', [serverId, 'My Server', 'My Server'], (err) => {
          if (err) {
            console.error('Error creating default server:', err);
          } else {
            console.log('Created default server.');
          }
        });
      }
    });

    // Ensure default channels exist
    db.get('SELECT count(*) as count FROM channels', (err, row: any) => {
      if (err) {
        console.error('Error checking channels:', err);
        return;
      }
      if (row.count === 0) {
        const textId = crypto.randomUUID();
        db.run('INSERT INTO channels (id, category_id, name, type, position) VALUES (?, NULL, ?, ?, ?)', [textId, 'general', 'text', 0], (err) => {
          if (err) {
            console.error('Error creating default text channel:', err);
          } else {
            console.log('Created default "general" text channel.');
            // Ensure default server exists and set welcome channel
            db.get('SELECT count(*) as count FROM servers', (err, row: any) => {
              if (row && row.count === 0) {
                const serverId = crypto.randomUUID();
                db.run('INSERT INTO servers (id, name, title, welcome_channel_id) VALUES (?, ?, ?, ?)', [serverId, 'My Server', 'My Server', textId]);
              } else {
                db.run('UPDATE servers SET welcome_channel_id = ? WHERE welcome_channel_id IS NULL', [textId]);
              }
            });
          }
        });

        const voiceId = crypto.randomUUID();
        db.run('INSERT INTO channels (id, category_id, name, type, position) VALUES (?, NULL, ?, ?, ?)', [voiceId, 'General Voice', 'voice', 1], (err) => {
          if (err) {
            console.error('Error creating default voice channel:', err);
          } else {
            console.log('Created default "General Voice" voice channel.');
          }
        });
      }
    });

    console.log('Database tables initialized.');
  });
}

function migrateChannelsTableSchema(done: (error?: Error) => void) {
  const migrationDb = new sqlite3.Database(dbPath, (error) => {
    if (error) return done(error);
    migrationDb.configure('busyTimeout', 10000);
    migrateChannelsSchema(migrationDb).then(
      () => migrationDb.close((error) => done(error || undefined)),
      (error) => migrationDb.close(() => done(error))
    );
  });
}

async function indexUserKeys() {
  const rows = await dbAllAsync<{ id: string; public_key: string }>('SELECT id, public_key FROM users WHERE public_key_id IS NULL');
  for (const row of rows) {
    await dbRunAsync('UPDATE users SET public_key_id = ? WHERE id = ? AND public_key = ?', [keyId(row.public_key), row.id, row.public_key]);
  }
  await dbRunAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_public_key_id ON users(public_key_id)');
}

function migrateUsersTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(users)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasAvatarUrl = columns.some((column) => column.name === 'avatar_url');
    const hasAvatarMimeType = columns.some((column) => column.name === 'avatar_mime_type');
    const hasAvatarStorageProvider = columns.some((column) => column.name === 'avatar_storage_provider');
    const hasAvatarStorageKey = columns.some((column) => column.name === 'avatar_storage_key');
    const hasAvatarStorageName = columns.some((column) => column.name === 'avatar_storage_name');
    const hasDriverAvatarUrl = columns.some((column) => column.name === 'driver_avatar_url');
    const hasDriverAvatarMimeType = columns.some((column) => column.name === 'driver_avatar_mime_type');
    const hasDriverAvatarStorageProvider = columns.some((column) => column.name === 'driver_avatar_storage_provider');
    const hasDriverAvatarStorageKey = columns.some((column) => column.name === 'driver_avatar_storage_key');
    const hasDriverAvatarStorageName = columns.some((column) => column.name === 'driver_avatar_storage_name');
    const hasStatusEmoji = columns.some((column) => column.name === 'status_emoji');
    const hasStatusText = columns.some((column) => column.name === 'status_text');
    const hasLastIp = columns.some((column) => column.name === 'last_ip');
    const hasPresenceStatus = columns.some((column) => column.name === 'presence_status');
    const hasRole = columns.some((column) => column.name === 'role');
    const hasCreatedAt = columns.some((column) => column.name === 'created_at');

    const pendingAlterStatements: string[] = [];
    if (!columns.some(column => column.name === 'public_key_id')) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN public_key_id TEXT');
    if (!hasAvatarUrl) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN avatar_url TEXT');
    if (!hasAvatarMimeType) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN avatar_mime_type TEXT');
    if (!hasAvatarStorageProvider) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN avatar_storage_provider TEXT');
    if (!hasAvatarStorageKey) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN avatar_storage_key TEXT');
    if (!hasAvatarStorageName) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN avatar_storage_name TEXT');
    if (!hasDriverAvatarUrl) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN driver_avatar_url TEXT');
    if (!hasDriverAvatarMimeType) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN driver_avatar_mime_type TEXT');
    if (!hasDriverAvatarStorageProvider) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN driver_avatar_storage_provider TEXT');
    if (!hasDriverAvatarStorageKey) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN driver_avatar_storage_key TEXT');
    if (!hasDriverAvatarStorageName) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN driver_avatar_storage_name TEXT');
    if (!hasStatusEmoji) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN status_emoji TEXT');
    if (!hasStatusText) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN status_text TEXT');
    if (!hasLastIp) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN last_ip TEXT');
    if (!hasPresenceStatus) pendingAlterStatements.push("ALTER TABLE users ADD COLUMN presence_status TEXT NOT NULL DEFAULT 'online'");
    if (!hasRole) pendingAlterStatements.push("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'");
    if (!hasCreatedAt) pendingAlterStatements.push('ALTER TABLE users ADD COLUMN created_at DATETIME DEFAULT CURRENT_TIMESTAMP');

    const finalizeMigration = () => {
      db.run(
        `
          UPDATE users
          SET
            avatar_mime_type = CASE
              WHEN LOWER(COALESCE(avatar_mime_type, '')) IN ('image/png', 'image/jpeg') THEN LOWER(avatar_mime_type)
              ELSE CASE
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE 'data:image/png;%' THEN 'image/png'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE 'data:image/jpeg;%' THEN 'image/jpeg'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE 'data:image/jpg;%' THEN 'image/jpeg'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE 'data:image/gif;%' THEN 'image/gif'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE '%.png' THEN 'image/png'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE '%.jpg' OR LOWER(COALESCE(avatar_url, '')) LIKE '%.jpeg' THEN 'image/jpeg'
                WHEN LOWER(COALESCE(avatar_url, '')) LIKE '%.gif' THEN 'image/gif'
                ELSE NULL
              END
            END,
            avatar_storage_provider = CASE
              WHEN LOWER(COALESCE(avatar_storage_provider, '')) IN ('data_dir', 's3') THEN LOWER(avatar_storage_provider)
              ELSE NULL
            END,
            avatar_storage_key = NULLIF(TRIM(COALESCE(avatar_storage_key, '')), ''),
            avatar_storage_name = NULLIF(TRIM(COALESCE(avatar_storage_name, '')), ''),
            driver_avatar_mime_type = CASE
              WHEN LOWER(COALESCE(driver_avatar_mime_type, '')) IN ('image/png', 'image/jpeg') THEN LOWER(driver_avatar_mime_type)
              ELSE CASE
                WHEN LOWER(COALESCE(driver_avatar_url, '')) LIKE 'data:image/png;%' THEN 'image/png'
                WHEN LOWER(COALESCE(driver_avatar_url, '')) LIKE 'data:image/jpeg;%' THEN 'image/jpeg'
                WHEN LOWER(COALESCE(driver_avatar_url, '')) LIKE 'data:image/jpg;%' THEN 'image/jpeg'
                WHEN LOWER(COALESCE(driver_avatar_url, '')) LIKE '%.png' THEN 'image/png'
                WHEN LOWER(COALESCE(driver_avatar_url, '')) LIKE '%.jpg' OR LOWER(COALESCE(driver_avatar_url, '')) LIKE '%.jpeg' THEN 'image/jpeg'
                ELSE NULL
              END
            END,
            driver_avatar_storage_provider = CASE
              WHEN LOWER(COALESCE(driver_avatar_storage_provider, '')) IN ('data_dir', 's3') THEN LOWER(driver_avatar_storage_provider)
              ELSE NULL
            END,
            driver_avatar_storage_key = NULLIF(TRIM(COALESCE(driver_avatar_storage_key, '')), ''),
            driver_avatar_storage_name = NULLIF(TRIM(COALESCE(driver_avatar_storage_name, '')), ''),
            status_emoji = NULLIF(TRIM(COALESCE(status_emoji, '')), ''),
            status_text = CASE
              WHEN TRIM(COALESCE(status_text, '')) = '' THEN NULL
              ELSE SUBSTR(TRIM(status_text), 1, 128)
            END,
            presence_status = CASE
              WHEN LOWER(TRIM(COALESCE(presence_status, ''))) IN ('online', 'idle', 'dnd', 'invisible') THEN LOWER(TRIM(presence_status))
              ELSE 'online'
            END,
            role = COALESCE(NULLIF(role, ''), 'user'),
            username = CASE
              WHEN LOWER(TRIM(COALESCE(username, ''))) IN ('user', 'users') THEN 'User'
              ELSE username
            END,
            created_at = COALESCE(created_at, CURRENT_TIMESTAMP)
        `,
        (updateErr) => {
          if (updateErr) return done(updateErr);
          indexUserKeys().then(() => done(), done);
        }
      );
    };

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        finalizeMigration();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateServersTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(servers)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasTitle = columns.some((column) => column.name === 'title');
    const hasIconPath = columns.some((column) => column.name === 'icon_path');
    const hasUpdatedAt = columns.some((column) => column.name === 'updated_at');
    const hasRulesChannelId = columns.some((column) => column.name === 'rules_channel_id');
    const hasWelcomeChannelId = columns.some((column) => column.name === 'welcome_channel_id');
    const hasStorageType = columns.some((column) => column.name === 'storage_type');
    const hasStorageProvider = columns.some((column) => column.name === 'storage_provider');
    const hasStorageProviderUrl = columns.some((column) => column.name === 'storage_provider_url');
    const hasS3Endpoint = columns.some((column) => column.name === 's3_endpoint');
    const hasS3Region = columns.some((column) => column.name === 's3_region');
    const hasS3Bucket = columns.some((column) => column.name === 's3_bucket');
    const hasS3AccessKey = columns.some((column) => column.name === 's3_access_key');
    const hasS3SecretKey = columns.some((column) => column.name === 's3_secret_key');
    const hasS3ApiKey = columns.some((column) => column.name === 's3_api_key');
    const hasS3Prefix = columns.some((column) => column.name === 's3_prefix');
    const hasStorageLastError = columns.some((column) => column.name === 'storage_last_error');
    const hasStorageUpdatedAt = columns.some((column) => column.name === 'storage_updated_at');
    const hasStorageMigrationStatus = columns.some((column) => column.name === 'storage_migration_status');
    const hasStorageMigrationTarget = columns.some((column) => column.name === 'storage_migration_target');
    const hasStorageMigrationTotal = columns.some((column) => column.name === 'storage_migration_total');
    const hasStorageMigrationDone = columns.some((column) => column.name === 'storage_migration_done');
    const hasStorageMigrationMessage = columns.some((column) => column.name === 'storage_migration_message');
    const hasStorageMigrationStartedAt = columns.some((column) => column.name === 'storage_migration_started_at');
    const hasStorageMigrationUpdatedAt = columns.some((column) => column.name === 'storage_migration_updated_at');

    const pendingAlterStatements: string[] = [];
    if (!hasTitle) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN title TEXT NOT NULL DEFAULT 'My Server'");
    if (!hasIconPath) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN icon_path TEXT');
    if (!hasUpdatedAt) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN updated_at DATETIME');
    if (!hasRulesChannelId) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN rules_channel_id TEXT');
    if (!hasWelcomeChannelId) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN welcome_channel_id TEXT');
    if (!hasStorageType) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN storage_type TEXT NOT NULL DEFAULT 'data_dir'");
    if (!hasStorageProvider) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'generic_s3'");
    if (!hasStorageProviderUrl) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_provider_url TEXT');
    if (!hasS3Endpoint) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_endpoint TEXT');
    if (!hasS3Region) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_region TEXT');
    if (!hasS3Bucket) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_bucket TEXT');
    if (!hasS3AccessKey) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_access_key TEXT');
    if (!hasS3SecretKey) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_secret_key TEXT');
    if (!hasS3Prefix) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN s3_prefix TEXT');
    if (!hasStorageLastError) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_last_error TEXT');
    if (!hasStorageUpdatedAt) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_updated_at DATETIME');
    if (!hasStorageMigrationStatus) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN storage_migration_status TEXT NOT NULL DEFAULT 'idle'");
    if (!hasStorageMigrationTarget) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_migration_target TEXT');
    if (!hasStorageMigrationTotal) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN storage_migration_total INTEGER NOT NULL DEFAULT 0");
    if (!hasStorageMigrationDone) pendingAlterStatements.push("ALTER TABLE servers ADD COLUMN storage_migration_done INTEGER NOT NULL DEFAULT 0");
    if (!hasStorageMigrationMessage) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_migration_message TEXT');
    if (!hasStorageMigrationStartedAt) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_migration_started_at DATETIME');
    if (!hasStorageMigrationUpdatedAt) pendingAlterStatements.push('ALTER TABLE servers ADD COLUMN storage_migration_updated_at DATETIME');

    const finalizeMigration = () => {
      db.run(
        `
          UPDATE servers
          SET
            title = COALESCE(NULLIF(title, ''), name, 'My Server'),
            updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP),
            storage_provider = CASE
              WHEN storage_provider IN ('generic_s3', 'cloudflare_r2') THEN storage_provider
              WHEN storage_type = 's3' THEN 'generic_s3'
              ELSE 'generic_s3'
            END,
            storage_updated_at = COALESCE(storage_updated_at, CURRENT_TIMESTAMP),
            storage_migration_status = CASE
              WHEN storage_migration_status IN ('idle', 'running', 'failed') THEN storage_migration_status
              ELSE 'idle'
            END,
            storage_migration_total = COALESCE(storage_migration_total, 0),
            storage_migration_done = COALESCE(storage_migration_done, 0),
            storage_migration_updated_at = COALESCE(storage_migration_updated_at, storage_updated_at, CURRENT_TIMESTAMP)
        `,
        (updateErr) => {
          done(updateErr || undefined);
        }
      );
    };

    const rebuildServersTableWithoutS3ApiKey = () => {
      db.run('BEGIN TRANSACTION', (beginErr) => {
        if (beginErr) {
          done(beginErr);
          return;
        }

        db.run('DROP TABLE IF EXISTS servers_new', (dropTempErr) => {
          if (dropTempErr) {
            db.run('ROLLBACK', () => done(dropTempErr));
            return;
          }

          db.run(
            `
              CREATE TABLE servers_new (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT 'My Server',
                icon_path TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                rules_channel_id TEXT,
                welcome_channel_id TEXT,
                storage_type TEXT NOT NULL DEFAULT 'data_dir',
                storage_provider TEXT NOT NULL DEFAULT 'generic_s3',
                storage_provider_url TEXT,
                s3_endpoint TEXT,
                s3_region TEXT,
                s3_bucket TEXT,
                s3_access_key TEXT,
                s3_secret_key TEXT,
                s3_prefix TEXT,
                storage_last_error TEXT,
                storage_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                storage_migration_status TEXT NOT NULL DEFAULT 'idle',
                storage_migration_target TEXT,
                storage_migration_total INTEGER NOT NULL DEFAULT 0,
                storage_migration_done INTEGER NOT NULL DEFAULT 0,
                storage_migration_message TEXT,
                storage_migration_started_at DATETIME,
                storage_migration_updated_at DATETIME
              )
            `,
            (createErr) => {
              if (createErr) {
                db.run('ROLLBACK', () => done(createErr));
                return;
              }

              db.run(
                `
                  INSERT INTO servers_new (
                    id,
                    name,
                    title,
                    icon_path,
                    updated_at,
                    rules_channel_id,
                    welcome_channel_id,
                    storage_type,
                    storage_provider,
                    storage_provider_url,
                    s3_endpoint,
                    s3_region,
                    s3_bucket,
                    s3_access_key,
                    s3_secret_key,
                    s3_prefix,
                    storage_last_error,
                    storage_updated_at,
                    storage_migration_status,
                    storage_migration_target,
                    storage_migration_total,
                    storage_migration_done,
                    storage_migration_message,
                    storage_migration_started_at,
                    storage_migration_updated_at
                  )
                  SELECT
                    id,
                    name,
                    title,
                    icon_path,
                    COALESCE(updated_at, CURRENT_TIMESTAMP),
                    rules_channel_id,
                    welcome_channel_id,
                    storage_type,
                    CASE
                      WHEN storage_provider IN ('generic_s3', 'cloudflare_r2') THEN storage_provider
                      WHEN storage_type = 's3' THEN 'generic_s3'
                      ELSE 'generic_s3'
                    END,
                    storage_provider_url,
                    s3_endpoint,
                    s3_region,
                    s3_bucket,
                    s3_access_key,
                    s3_secret_key,
                    s3_prefix,
                    storage_last_error,
                    storage_updated_at,
                    CASE
                      WHEN storage_migration_status IN ('idle', 'running', 'failed') THEN storage_migration_status
                      ELSE 'idle'
                    END,
                    storage_migration_target,
                    COALESCE(storage_migration_total, 0),
                    COALESCE(storage_migration_done, 0),
                    storage_migration_message,
                    storage_migration_started_at,
                    storage_migration_updated_at
                  FROM servers
                `,
                (copyErr) => {
                  if (copyErr) {
                    db.run('ROLLBACK', () => done(copyErr));
                    return;
                  }

                  db.run('DROP TABLE servers', (dropOldErr) => {
                    if (dropOldErr) {
                      db.run('ROLLBACK', () => done(dropOldErr));
                      return;
                    }

                    db.run('ALTER TABLE servers_new RENAME TO servers', (renameErr) => {
                      if (renameErr) {
                        db.run('ROLLBACK', () => done(renameErr));
                        return;
                      }

                      db.run('COMMIT', (commitErr) => {
                        if (commitErr) {
                          db.run('ROLLBACK', () => done(commitErr));
                          return;
                        }

                        console.log('Migrated servers table schema to remove unused s3_api_key column.');
                        finalizeMigration();
                      });
                    });
                  });
                }
              );
            }
          );
        });
      });
    };

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        if (hasS3ApiKey) {
          rebuildServersTableWithoutS3ApiKey();
          return;
        }

        finalizeMigration();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateServerRolesTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(server_roles)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasServerId = columns.some((column) => column.name === 'server_id');
    const hasKey = columns.some((column) => column.name === 'key');
    const hasName = columns.some((column) => column.name === 'name');
    const hasColor = columns.some((column) => column.name === 'color');
    const hasIsDefault = columns.some((column) => column.name === 'is_default');
    const hasIsDeletable = columns.some((column) => column.name === 'is_deletable');
    const hasPermissions = columns.some((column) => column.name === 'permissions');
    const hasPosition = columns.some((column) => column.name === 'position');
    const hasCreatedAt = columns.some((column) => column.name === 'created_at');
    const hasUpdatedAt = columns.some((column) => column.name === 'updated_at');

    const pendingAlterStatements: string[] = [];
    if (!hasServerId) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN server_id TEXT');
    if (!hasKey) pendingAlterStatements.push("ALTER TABLE server_roles ADD COLUMN key TEXT NOT NULL DEFAULT ''");
    if (!hasName) pendingAlterStatements.push("ALTER TABLE server_roles ADD COLUMN name TEXT NOT NULL DEFAULT 'Role'");
    if (!hasColor) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN color TEXT');
    if (!hasIsDefault) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0');
    if (!hasIsDeletable) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN is_deletable INTEGER NOT NULL DEFAULT 1');
    if (!hasPermissions) pendingAlterStatements.push("ALTER TABLE server_roles ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]'");
    if (!hasPosition) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
    if (!hasCreatedAt) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN created_at DATETIME DEFAULT CURRENT_TIMESTAMP');
    if (!hasUpdatedAt) pendingAlterStatements.push('ALTER TABLE server_roles ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP');

    const finalizeMigration = async () => {
      await dbRunAsync(
        `
          UPDATE server_roles
          SET
            name = CASE
              WHEN key = ? THEN 'User'
              WHEN key = ? THEN 'Admin'
              ELSE COALESCE(NULLIF(TRIM(name), ''), 'Role')
            END,
            color = CASE
              WHEN key = ? THEN '#c41717'
              WHEN color IS NULL OR TRIM(color) = '' THEN NULL
              ELSE color
            END,
            is_default = CASE WHEN key IN (?, ?) THEN 1 WHEN COALESCE(is_default, 0) != 0 THEN 1 ELSE 0 END,
            is_deletable = CASE WHEN key IN (?, ?) THEN 0 WHEN COALESCE(is_deletable, 1) != 0 THEN 1 ELSE 0 END,
            permissions = COALESCE(NULLIF(permissions, ''), ?),
            position = COALESCE(position, 0),
            created_at = COALESCE(created_at, CURRENT_TIMESTAMP),
            updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP)
        `,
        [
          ALL_USERS_ROLE_KEY,
          ADMIN_ROLE_KEY,
          ADMIN_ROLE_KEY,
          ALL_USERS_ROLE_KEY,
          ADMIN_ROLE_KEY,
          ALL_USERS_ROLE_KEY,
          ADMIN_ROLE_KEY,
          EMPTY_PERMISSIONS_JSON
        ]
      );

      const rows = await dbAllAsync<{ id: string; key: string | null; permissions: string | null }>(
        'SELECT id, key, permissions FROM server_roles'
      );

      for (const row of rows) {
        await dbRunAsync(
          'UPDATE server_roles SET permissions = ? WHERE id = ?',
          [serializeServerRolePermissions(row.key, row.permissions, { fallbackToLegacy: true }), row.id]
        );
      }

      await normalizeStoredServerRolePositions();
    };

    const runMigration = async () => {
      for (const statement of pendingAlterStatements) {
        await dbRunAsync(statement);
      }
      await finalizeMigration();
    };

    runMigration().then(() => done()).catch((error) => done(error));
  });
}

const getLegacyRoleKeysRequiredByUsers = async (): Promise<string[]> => {
  const rows = await dbAllAsync<{ role: string | null }>(
    `
      SELECT DISTINCT LOWER(TRIM(COALESCE(role, ''))) AS role
      FROM users
      WHERE LOWER(TRIM(COALESCE(role, ''))) IN ('owner', 'mod', 'moderator')
    `
  );

  const supportedLegacyKeys = new Set(LEGACY_SERVER_ROLE_KEYS);
  return rows
    .map((row) => normalizeRoleKey(row.role))
    .filter((role) => supportedLegacyKeys.has(role));
};

const ensureStoredDefaultRolesForServer = async (serverId: string, legacyRoleKeys: string[] = []): Promise<void> => {
  await dbRunAsync(
    `
      INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
      SELECT ?, ?, ?, 'User', NULL, 1, 0, ?, 0
      WHERE NOT EXISTS (
        SELECT 1 FROM server_roles WHERE server_id = ? AND key = ?
      )
    `,
    [crypto.randomUUID(), serverId, ALL_USERS_ROLE_KEY, EMPTY_PERMISSIONS_JSON, serverId, ALL_USERS_ROLE_KEY]
  );

  await dbRunAsync(
    `
      INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
      SELECT ?, ?, ?, 'Admin', '#c41717', 1, 0, ?, 1
      WHERE NOT EXISTS (
        SELECT 1 FROM server_roles WHERE server_id = ? AND key = ?
      )
    `,
    [crypto.randomUUID(), serverId, ADMIN_ROLE_KEY, ADMIN_PERMISSIONS_JSON, serverId, ADMIN_ROLE_KEY]
  );

  const uniqueLegacyRoleKeys = Array.from(new Set(legacyRoleKeys.map(normalizeRoleKey)));
  for (const legacyRoleKey of uniqueLegacyRoleKeys) {
    const metadata = LEGACY_ROLE_METADATA[legacyRoleKey];
    if (!metadata) {
      continue;
    }

    await dbRunAsync(
      `
        INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
        SELECT ?, ?, ?, ?, ?, 0, 1, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM server_roles WHERE server_id = ? AND key = ?
        )
      `,
      [
        crypto.randomUUID(),
        serverId,
        legacyRoleKey,
        metadata.name,
        metadata.color,
        JSON.stringify(getDefaultPermissionsForRoleKey(legacyRoleKey)),
        metadata.position,
        serverId,
        legacyRoleKey
      ]
    );
  }

  await dbRunAsync(
    `
      UPDATE server_roles
      SET
        name = CASE
          WHEN key = ? THEN 'User'
          WHEN key = ? THEN 'Admin'
          ELSE name
        END,
        color = CASE
          WHEN key = ? THEN '#c41717'
          ELSE color
        END,
        is_default = CASE WHEN key IN (?, ?) THEN 1 ELSE is_default END,
        is_deletable = CASE WHEN key IN (?, ?) THEN 0 ELSE is_deletable END,
        permissions = CASE
          WHEN key = ? THEN ?
          WHEN key = ? THEN ?
          ELSE permissions
        END,
        updated_at = CURRENT_TIMESTAMP
      WHERE server_id = ? AND key IN (?, ?)
    `,
    [
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      EMPTY_PERMISSIONS_JSON,
      ADMIN_ROLE_KEY,
      ADMIN_PERMISSIONS_JSON,
      serverId,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY
    ]
  );

  await normalizeStoredServerRolePositions(serverId);
};

function ensureDefaultServerRoles(done: (error?: Error) => void) {
  const runEnsure = async () => {
    const servers = await dbAllAsync<{ id: string; name: string }>('SELECT id, name FROM servers');
    const legacyRoleKeys = await getLegacyRoleKeysRequiredByUsers();

    for (const server of servers) {
      await ensureStoredDefaultRolesForServer(server.id, legacyRoleKeys);
    }
  };

  runEnsure().then(() => done()).catch((error) => done(error));
}

function migrateUserServerRolesTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(user_server_roles)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasUserId = columns.some((column) => column.name === 'user_id');
    const hasServerRoleId = columns.some((column) => column.name === 'server_role_id');
    const hasCreatedAt = columns.some((column) => column.name === 'created_at');

    const pendingAlterStatements: string[] = [];
    if (!hasUserId) pendingAlterStatements.push('ALTER TABLE user_server_roles ADD COLUMN user_id TEXT');
    if (!hasServerRoleId) pendingAlterStatements.push('ALTER TABLE user_server_roles ADD COLUMN server_role_id TEXT');
    if (!hasCreatedAt) pendingAlterStatements.push('ALTER TABLE user_server_roles ADD COLUMN created_at DATETIME DEFAULT CURRENT_TIMESTAMP');

    const backfillLegacyRoles = () => {
      db.all('SELECT id, role FROM users', (usersErr, users: Array<{ id: string; role: string | null }>) => {
        if (usersErr) {
          done(usersErr);
          return;
        }

        db.all('SELECT id, server_id, key FROM server_roles', (rolesErr, roles: Array<{ id: string; server_id: string; key: string }>) => {
          if (rolesErr) {
            done(rolesErr);
            return;
          }

          const roleByServerAndKey = new Map<string, string>();
          for (const role of roles) {
            roleByServerAndKey.set(`${role.server_id}:${role.key}`, role.id);
          }

          db.all('SELECT id FROM servers', (serversErr, servers: Array<{ id: string }>) => {
            if (serversErr) {
              done(serversErr);
              return;
            }

            const assignments: Array<{ userId: string; roleId: string }> = [];
            for (const user of users) {
              const legacyRole = (user.role || '').trim() || 'user';
              for (const server of servers) {
                const allUsersRoleId = roleByServerAndKey.get(`${server.id}:all_users`);
                if (allUsersRoleId) {
                  assignments.push({ userId: user.id, roleId: allUsersRoleId });
                }

                if (legacyRole !== 'user') {
                  const mappedRoleId = roleByServerAndKey.get(`${server.id}:${legacyRole}`);
                  if (mappedRoleId && mappedRoleId !== allUsersRoleId) {
                    assignments.push({ userId: user.id, roleId: mappedRoleId });
                  }
                }
              }
            }

            const insertNext = (index: number) => {
              if (index >= assignments.length) {
                done();
                return;
              }

              const assignment = assignments[index];
              db.run(
                'INSERT OR IGNORE INTO user_server_roles (user_id, server_role_id) VALUES (?, ?)',
                [assignment.userId, assignment.roleId],
                (insertErr) => {
                  if (insertErr) {
                    done(insertErr);
                    return;
                  }
                  insertNext(index + 1);
                }
              );
            };

            insertNext(0);
          });
        });
      });
    };

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        backfillLegacyRoles();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateMessagesTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(messages)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr)
      return
    }

    const hasReplyToMessageId = columns.some((column) => column.name === 'reply_to_message_id')
    if (hasReplyToMessageId) {
      done()
      return
    }

    db.run('ALTER TABLE messages ADD COLUMN reply_to_message_id TEXT', (alterErr) => {
      done(alterErr || undefined)
    })
  })
}

function migrateMessageReactionsTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(message_reactions)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasMessageId = columns.some((column) => column.name === 'message_id');
    const hasUserId = columns.some((column) => column.name === 'user_id');
    const hasEmoji = columns.some((column) => column.name === 'emoji');
    const hasCreatedAt = columns.some((column) => column.name === 'created_at');

    if (hasMessageId && hasUserId && hasEmoji && hasCreatedAt) {
      done();
      return;
    }

    db.run('DROP TABLE IF EXISTS message_reactions', (dropErr) => {
      if (dropErr) {
        done(dropErr);
        return;
      }

      db.run(
        `
          CREATE TABLE message_reactions (
            message_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (message_id, user_id, emoji),
            FOREIGN KEY (message_id) REFERENCES messages(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
          )
        `,
        (createErr) => done(createErr || undefined)
      );
    });
  });
}

function migrateRssChannelItemsForContentDedupe(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(rss_channel_items)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasContentFingerprint = columns.some((column) => column.name === 'content_fingerprint');

    const normalizeUrlForRssDedupe = (rawUrl: string | null | undefined): string | null => {
      const value = (rawUrl || '').trim();
      if (!value) return null;

      try {
        const url = new URL(value);
        url.hash = '';
        url.hostname = url.hostname.toLowerCase();

        const protocol = url.protocol.toLowerCase();
        if ((protocol === 'https:' && url.port === '443') || (protocol === 'http:' && url.port === '80')) {
          url.port = '';
        }

        const trackingParams = new Set([
          'fbclid',
          'gclid',
          'dclid',
          'mc_cid',
          'mc_eid',
          '_hsenc',
          '_hsmi',
          'mkt_tok',
          'igshid'
        ]);

        const keptParams = [...url.searchParams.entries()]
          .filter(([key]) => {
            const lowered = key.toLowerCase();
            if (lowered.startsWith('utm_')) return false;
            return !trackingParams.has(lowered);
          })
          .sort((a, b) => {
            if (a[0] === b[0]) return a[1].localeCompare(b[1]);
            return a[0].localeCompare(b[0]);
          });

        url.search = '';
        for (const [key, paramValue] of keptParams) {
          url.searchParams.append(key, paramValue);
        }

        if (url.pathname.length > 1) {
          url.pathname = url.pathname.replace(/\/+$/g, '') || '/';
        }

        return url.toString();
      } catch {
        return value;
      }
    };

    const extractNormalizedUrlFromMessage = (content: string | null | undefined): string | null => {
      const value = (content || '').trim();
      if (!value) return null;

      const lines = value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const maybeUrl = lines[i];
        if (!/^https?:\/\//i.test(maybeUrl)) continue;
        return normalizeUrlForRssDedupe(maybeUrl);
      }

      return null;
    };

    const makeUrlFingerprint = (normalizedUrl: string): string => `url:${normalizedUrl}`;

    const ensureUniqueIndex = () => {
      db.run('DROP INDEX IF EXISTS idx_rss_channel_items_channel_content_fingerprint', (dropErr) => {
        if (dropErr) {
          done(dropErr);
          return;
        }

        db.run(
          `
          CREATE UNIQUE INDEX IF NOT EXISTS idx_rss_channel_items_channel_content_fingerprint
          ON rss_channel_items(channel_id, content_fingerprint)
          WHERE content_fingerprint IS NOT NULL
          `,
          (indexErr) => {
            if (indexErr) {
              done(indexErr);
              return;
            }

            done();
          }
        );
      });
    };

    const backfillUrlFingerprints = () => {
      db.all(
        `
        SELECT
          r.rowid AS rowid,
          r.channel_id,
          m.content AS message_content
        FROM rss_channel_items r
        LEFT JOIN messages m ON m.id = r.message_id
        ORDER BY r.created_at ASC, r.rowid ASC
        `,
        (rowsErr, rows: Array<{ rowid: number; channel_id: string; message_content: string | null }>) => {
          if (rowsErr) {
            done(rowsErr);
            return;
          }

          const updates: Array<{ rowid: number; fingerprint: string }> = [];
          for (const row of rows || []) {
            const normalizedUrl = extractNormalizedUrlFromMessage(row.message_content);
            if (!normalizedUrl) continue;
            updates.push({ rowid: row.rowid, fingerprint: makeUrlFingerprint(normalizedUrl) });
          }

          const applyUpdate = (index: number) => {
            if (index >= updates.length) {
              removeDuplicateUrlRows();
              return;
            }

            const current = updates[index];
            db.run(
              'UPDATE rss_channel_items SET content_fingerprint = ? WHERE rowid = ?',
              [current.fingerprint, current.rowid],
              (updateErr) => {
                if (updateErr) {
                  done(updateErr);
                  return;
                }

                applyUpdate(index + 1);
              }
            );
          };

          const removeDuplicateUrlRows = () => {
            db.all(
              `
              SELECT rowid, channel_id, content_fingerprint
              FROM rss_channel_items
              WHERE content_fingerprint LIKE 'url:%'
              ORDER BY created_at ASC, rowid ASC
              `,
              (dupeErr, dupeRows: Array<{ rowid: number; channel_id: string; content_fingerprint: string }>) => {
                if (dupeErr) {
                  done(dupeErr);
                  return;
                }

                const seen = new Set<string>();
                const toDelete: number[] = [];
                for (const row of dupeRows || []) {
                  const identity = `${row.channel_id}|${row.content_fingerprint}`;
                  if (seen.has(identity)) {
                    toDelete.push(row.rowid);
                    continue;
                  }
                  seen.add(identity);
                }

                const applyDelete = (index: number) => {
                  if (index >= toDelete.length) {
                    ensureUniqueIndex();
                    return;
                  }

                  db.run('DELETE FROM rss_channel_items WHERE rowid = ?', [toDelete[index]], (deleteErr) => {
                    if (deleteErr) {
                      done(deleteErr);
                      return;
                    }

                    applyDelete(index + 1);
                  });
                };

                applyDelete(0);
              }
            );
          };

          applyUpdate(0);
        }
      );
    };

    if (hasContentFingerprint) {
      backfillUrlFingerprints();
      return;
    }

    db.run('ALTER TABLE rss_channel_items ADD COLUMN content_fingerprint TEXT', (alterErr) => {
      if (alterErr) {
        done(alterErr);
        return;
      }

      backfillUrlFingerprints();
    });
  });
}

function migrateModerationActionsTable(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(moderation_actions)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasDeleteMode = columns.some((column) => column.name === 'delete_mode');
    const hasDeleteHours = columns.some((column) => column.name === 'delete_hours');
    const hasBlacklistIdentity = columns.some((column) => column.name === 'blacklist_identity');
    const hasBlacklistIp = columns.some((column) => column.name === 'blacklist_ip');
    const hasTargetIp = columns.some((column) => column.name === 'target_ip');
    const hasEnforced = columns.some((column) => column.name === 'enforced');
    const hasEnforcedAt = columns.some((column) => column.name === 'enforced_at');

    const pendingAlterStatements: string[] = [];
    if (!hasDeleteMode) pendingAlterStatements.push("ALTER TABLE moderation_actions ADD COLUMN delete_mode TEXT NOT NULL DEFAULT 'none'");
    if (!hasDeleteHours) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN delete_hours INTEGER');
    if (!hasBlacklistIdentity) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN blacklist_identity INTEGER NOT NULL DEFAULT 0');
    if (!hasBlacklistIp) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN blacklist_ip INTEGER NOT NULL DEFAULT 0');
    if (!hasTargetIp) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN target_ip TEXT');
    if (!hasEnforced) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN enforced INTEGER NOT NULL DEFAULT 0');
    if (!hasEnforcedAt) pendingAlterStatements.push('ALTER TABLE moderation_actions ADD COLUMN enforced_at DATETIME');

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        db.run('CREATE INDEX IF NOT EXISTS idx_moderation_actions_target_enforced ON moderation_actions(target_user_id, enforced)', (indexErr) => {
          if (indexErr) {
            done(indexErr);
            return;
          }
          done();
        });
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateBanRulesTable(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(ban_rules)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasTargetUserId = columns.some((column) => column.name === 'target_user_id');
    const hasTargetPublicKey = columns.some((column) => column.name === 'target_public_key');
    const hasTargetIp = columns.some((column) => column.name === 'target_ip');
    const hasBlacklistIdentity = columns.some((column) => column.name === 'blacklist_identity');
    const hasBlacklistIp = columns.some((column) => column.name === 'blacklist_ip');
    const hasActive = columns.some((column) => column.name === 'active');
    const hasRevokedAt = columns.some((column) => column.name === 'revoked_at');

    const pendingAlterStatements: string[] = [];
    if (!hasTargetUserId) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN target_user_id TEXT');
    if (!hasTargetPublicKey) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN target_public_key TEXT');
    if (!hasTargetIp) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN target_ip TEXT');
    if (!hasBlacklistIdentity) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN blacklist_identity INTEGER NOT NULL DEFAULT 1');
    if (!hasBlacklistIp) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN blacklist_ip INTEGER NOT NULL DEFAULT 0');
    if (!hasActive) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
    if (!hasRevokedAt) pendingAlterStatements.push('ALTER TABLE ban_rules ADD COLUMN revoked_at DATETIME');

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_ban_rules_identity ON ban_rules(target_user_id, target_public_key, active)');
          db.run('CREATE INDEX IF NOT EXISTS idx_ban_rules_ip ON ban_rules(target_ip, active)');
        });
        done();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateChannelReadStatesTable(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(channel_read_states)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasLastReadMessageId = columns.some((column) => column.name === 'last_read_message_id');
    const hasLastReadMessageCreatedAt = columns.some((column) => column.name === 'last_read_message_created_at');
    const hasUpdatedAt = columns.some((column) => column.name === 'updated_at');

    const pendingAlterStatements: string[] = [];
    if (!hasLastReadMessageId) pendingAlterStatements.push('ALTER TABLE channel_read_states ADD COLUMN last_read_message_id TEXT');
    if (!hasLastReadMessageCreatedAt) pendingAlterStatements.push('ALTER TABLE channel_read_states ADD COLUMN last_read_message_created_at DATETIME');
    if (!hasUpdatedAt) pendingAlterStatements.push('ALTER TABLE channel_read_states ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP');

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        db.serialize(() => {
          db.run('CREATE INDEX IF NOT EXISTS idx_channel_read_states_user ON channel_read_states(user_id)');
          db.run('CREATE INDEX IF NOT EXISTS idx_channel_read_states_channel ON channel_read_states(channel_id)');
        });
        done();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateFolderChannelFilesStorageSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(folder_channel_files)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasStorageProvider = columns.some((column) => column.name === 'storage_provider');
    const hasStorageKey = columns.some((column) => column.name === 'storage_key');
    const hasMigratedToS3At = columns.some((column) => column.name === 'migrated_to_s3_at');

    const pendingAlterStatements: string[] = [];
    if (!hasStorageProvider) pendingAlterStatements.push("ALTER TABLE folder_channel_files ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'data_dir'");
    if (!hasStorageKey) pendingAlterStatements.push('ALTER TABLE folder_channel_files ADD COLUMN storage_key TEXT');
    if (!hasMigratedToS3At) pendingAlterStatements.push('ALTER TABLE folder_channel_files ADD COLUMN migrated_to_s3_at DATETIME');

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        done();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }
        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}

function migrateMessageAttachmentsTableSchema(done: (error?: Error) => void) {
  db.all('PRAGMA table_info(message_attachments)', (pragmaErr, columns: any[]) => {
    if (pragmaErr) {
      done(pragmaErr);
      return;
    }

    const hasStorageProvider = columns.some((column) => column.name === 'storage_provider');
    const hasStorageKey = columns.some((column) => column.name === 'storage_key');
    const hasCreatedAt = columns.some((column) => column.name === 'created_at');

    const pendingAlterStatements: string[] = [];
    if (!hasStorageProvider) pendingAlterStatements.push("ALTER TABLE message_attachments ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'data_dir'");
    if (!hasStorageKey) pendingAlterStatements.push('ALTER TABLE message_attachments ADD COLUMN storage_key TEXT');
    if (!hasCreatedAt) pendingAlterStatements.push('ALTER TABLE message_attachments ADD COLUMN created_at DATETIME DEFAULT CURRENT_TIMESTAMP');

    const finalizeMigration = () => {
      db.run(
        `
          UPDATE message_attachments
          SET
            storage_provider = COALESCE(NULLIF(storage_provider, ''), 'data_dir'),
            created_at = COALESCE(created_at, CURRENT_TIMESTAMP)
        `,
        (updateErr) => done(updateErr || undefined)
      );
    };

    const runNextAlter = (index: number) => {
      if (index >= pendingAlterStatements.length) {
        finalizeMigration();
        return;
      }

      db.run(pendingAlterStatements[index], (alterErr) => {
        if (alterErr) {
          done(alterErr);
          return;
        }

        runNextAlter(index + 1);
      });
    };

    runNextAlter(0);
  });
}
