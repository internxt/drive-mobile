const TABLE_NAME = 'asset_sync';
const PAIRED_VIDEO_MAX_ATTEMPTS = 5;

/** SQL for how long to wait, in ms, before the next attempt, given the attempts made so far. */
const retryDelayMsSql = (attemptCountColumn: string) => `CASE
           WHEN ${attemptCountColumn} <= 1 THEN       0
           WHEN ${attemptCountColumn} <= 2 THEN   30000
           WHEN ${attemptCountColumn} <= 3 THEN  300000
           ELSE                         1800000
         END`;

const keepForSameRemoteFile = (column: string) =>
  `CASE WHEN ${TABLE_NAME}.remote_file_id IS excluded.remote_file_id THEN COALESCE(excluded.${column}, ${TABLE_NAME}.${column}) ELSE excluded.${column} END`;

const statements = {
  createTable: `
    CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
      asset_id                    TEXT    PRIMARY KEY NOT NULL,
      status                      TEXT    NOT NULL CHECK (status IN ('pending', 'pending_edit', 'synced', 'error', 'deleted', 'cloud_deleted')),
      remote_file_id              TEXT,
      error_message               TEXT,
      attempt_count               INTEGER NOT NULL DEFAULT 0,
      created_at                  INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      last_attempt_at             INTEGER,
      synced_at                   INTEGER,
      deleted_at                  INTEGER,
      modification_time           INTEGER,
      file_name                   TEXT,
      file_size                   INTEGER,
      creation_time               INTEGER,
      width                       INTEGER,
      height                      INTEGER,
      duration                    INTEGER,
      media_type                  TEXT,
      is_live_photo               INTEGER NOT NULL DEFAULT 0,
      paired_video_remote_file_id TEXT,
      paired_video_status         TEXT,
      paired_video_attempt_count  INTEGER NOT NULL DEFAULT 0,
      -- BURST: burst photo columns (iOS only). Clean install required when adding these.
      is_burst                    INTEGER NOT NULL DEFAULT 0,
      burst_id                    TEXT,
      burst_member_remote_file_ids TEXT,
      burst_member_count          INTEGER,
      -- Captured from the upload/replace call itself (see addedColumns below for existing installs).
      thumbnail_bucket_id         TEXT,
      thumbnail_bucket_file       TEXT,
      thumbnail_type              TEXT,
      content_file_id             TEXT,
      bucket                      TEXT,
      -- uuid of the day folder this asset was uploaded into, straight from the upload call.
      folder_uuid                 TEXT,
      -- Why the upload is on hold; NULL when nothing blocks it.
      upload_block_reason         TEXT
    );
  `,
  createIndex: `CREATE INDEX IF NOT EXISTS idx_asset_sync_status ON ${TABLE_NAME}(status);`,
  dropTable: `DROP TABLE IF EXISTS ${TABLE_NAME};`,

  markPending: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, file_name, creation_time, width, height, duration, media_type, is_live_photo, is_burst)
    VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      status        = 'pending',
      file_name     = COALESCE(excluded.file_name, ${TABLE_NAME}.file_name),
      creation_time = COALESCE(excluded.creation_time, ${TABLE_NAME}.creation_time),
      width         = COALESCE(excluded.width, ${TABLE_NAME}.width),
      height        = COALESCE(excluded.height, ${TABLE_NAME}.height),
      duration      = COALESCE(excluded.duration, ${TABLE_NAME}.duration),
      media_type    = COALESCE(excluded.media_type, ${TABLE_NAME}.media_type),
      is_live_photo = excluded.is_live_photo,
      -- BURST: persist burst flag from discovery so the upload pass can detect incomplete bursts.
      is_burst      = excluded.is_burst
    WHERE ${TABLE_NAME}.status != 'synced';
  `,

  markPendingEdit: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, file_name, creation_time, width, height, duration, media_type, is_live_photo, is_burst)
    VALUES (?, 'pending_edit', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      status        = 'pending_edit',
      file_name     = COALESCE(excluded.file_name, ${TABLE_NAME}.file_name),
      creation_time = COALESCE(excluded.creation_time, ${TABLE_NAME}.creation_time),
      width         = COALESCE(excluded.width, ${TABLE_NAME}.width),
      height        = COALESCE(excluded.height, ${TABLE_NAME}.height),
      duration      = COALESCE(excluded.duration, ${TABLE_NAME}.duration),
      media_type    = COALESCE(excluded.media_type, ${TABLE_NAME}.media_type),
      is_live_photo = excluded.is_live_photo,
      -- BURST:
      is_burst      = excluded.is_burst,
      upload_block_reason = NULL
    WHERE ${TABLE_NAME}.status = 'synced';
  `,

  markSynced: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, remote_file_id, synced_at, last_attempt_at, modification_time,
                               thumbnail_bucket_id, thumbnail_bucket_file, thumbnail_type, content_file_id, bucket,
                               folder_uuid)
    VALUES (?, 'synced', ?, (unixepoch() * 1000), (unixepoch() * 1000), ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      status                 = 'synced',
      remote_file_id         = excluded.remote_file_id,
      synced_at              = excluded.synced_at,
      last_attempt_at        = excluded.last_attempt_at,
      modification_time      = excluded.modification_time,
      upload_block_reason    = NULL,
      thumbnail_bucket_id    = ${keepForSameRemoteFile('thumbnail_bucket_id')},
      thumbnail_bucket_file  = ${keepForSameRemoteFile('thumbnail_bucket_file')},
      thumbnail_type         = ${keepForSameRemoteFile('thumbnail_type')},
      content_file_id        = ${keepForSameRemoteFile('content_file_id')},
      bucket                 = ${keepForSameRemoteFile('bucket')},
      folder_uuid            = ${keepForSameRemoteFile('folder_uuid')};
  `,

  markSyncedLivePhoto: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, remote_file_id, synced_at, last_attempt_at, modification_time,
                               is_live_photo, paired_video_remote_file_id, paired_video_status,
                               thumbnail_bucket_id, thumbnail_bucket_file, thumbnail_type, content_file_id, bucket,
                               folder_uuid, paired_video_attempt_count)
    VALUES (?, 'synced', ?, (unixepoch() * 1000), (unixepoch() * 1000), ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(asset_id) DO UPDATE SET
      status                      = 'synced',
      remote_file_id              = excluded.remote_file_id,
      synced_at                   = excluded.synced_at,
      last_attempt_at             = excluded.last_attempt_at,
      modification_time           = excluded.modification_time,
      is_live_photo               = 1,
      paired_video_remote_file_id = excluded.paired_video_remote_file_id,
      paired_video_status         = excluded.paired_video_status,
      paired_video_attempt_count  = 0,
      upload_block_reason         = NULL,
      thumbnail_bucket_id         = ${keepForSameRemoteFile('thumbnail_bucket_id')},
      thumbnail_bucket_file       = ${keepForSameRemoteFile('thumbnail_bucket_file')},
      thumbnail_type              = ${keepForSameRemoteFile('thumbnail_type')},
      content_file_id             = ${keepForSameRemoteFile('content_file_id')},
      bucket                      = ${keepForSameRemoteFile('bucket')},
      folder_uuid                 = ${keepForSameRemoteFile('folder_uuid')};
  `,

  // BURST: marks a burst representative as synced with its member uuids (iOS only).
  markSyncedBurst: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, remote_file_id, synced_at, last_attempt_at, modification_time,
                               is_burst, burst_id, burst_member_remote_file_ids, burst_member_count,
                               thumbnail_bucket_id, thumbnail_bucket_file, thumbnail_type, content_file_id, bucket,
                               folder_uuid)
    VALUES (?, 'synced', ?, (unixepoch() * 1000), (unixepoch() * 1000), ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      status                       = 'synced',
      remote_file_id               = excluded.remote_file_id,
      synced_at                    = excluded.synced_at,
      last_attempt_at              = excluded.last_attempt_at,
      modification_time            = excluded.modification_time,
      is_burst                     = 1,
      burst_id                     = excluded.burst_id,
      burst_member_remote_file_ids = excluded.burst_member_remote_file_ids,
      burst_member_count           = excluded.burst_member_count,
      upload_block_reason          = NULL,
      thumbnail_bucket_id          = ${keepForSameRemoteFile('thumbnail_bucket_id')},
      thumbnail_bucket_file        = ${keepForSameRemoteFile('thumbnail_bucket_file')},
      thumbnail_type               = ${keepForSameRemoteFile('thumbnail_type')},
      content_file_id              = ${keepForSameRemoteFile('content_file_id')},
      bucket                       = ${keepForSameRemoteFile('bucket')},
      folder_uuid                  = ${keepForSameRemoteFile('folder_uuid')};
  `,

  markError: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, error_message, attempt_count, last_attempt_at)
    VALUES (?, 'error', ?, 1, (unixepoch() * 1000))
    ON CONFLICT(asset_id) DO UPDATE SET
      status          = 'error',
      error_message   = excluded.error_message,
      attempt_count   = ${TABLE_NAME}.attempt_count + 1,
      last_attempt_at = excluded.last_attempt_at,
      upload_block_reason = NULL
    WHERE ${TABLE_NAME}.status != 'synced';
  `,

  markUploadBlocked: `
    UPDATE ${TABLE_NAME} SET
      upload_block_reason = ?,
      status = CASE WHEN status = 'error' THEN 'pending' ELSE status END
    WHERE asset_id = ?
      AND status IN ('pending', 'pending_edit', 'error');
  `,
  markIncompleteBackupBlocked: `UPDATE ${TABLE_NAME} SET upload_block_reason = ? WHERE asset_id = ? AND status = 'synced';`,
  clearUploadBlocks: `UPDATE ${TABLE_NAME} SET upload_block_reason = NULL WHERE upload_block_reason = ?;`,

  cacheFileSize: `
    UPDATE ${TABLE_NAME} SET file_size = ? WHERE asset_id = ?;
  `,

  getStatus: `
    SELECT asset_id, status, remote_file_id, synced_at, deleted_at, error_message, attempt_count,
           created_at, last_attempt_at, modification_time,
           file_name, file_size, creation_time, width, height, duration, media_type,
           is_live_photo, paired_video_remote_file_id, paired_video_status,
           is_burst, burst_id, burst_member_remote_file_ids, burst_member_count,
           thumbnail_bucket_id, thumbnail_bucket_file, thumbnail_type, content_file_id, bucket,
           folder_uuid
    FROM ${TABLE_NAME} WHERE asset_id = ?;
  `,
  getSyncedInList: (placeholders: string) =>
    `SELECT asset_id, modification_time, status FROM ${TABLE_NAME} WHERE asset_id IN (${placeholders}) AND status IN ('synced', 'cloud_deleted', 'deleted', 'error');`,
  getSyncedRemoteIdsByCreationMonth: `
    SELECT remote_file_id FROM ${TABLE_NAME}
    WHERE status = 'synced'
      AND remote_file_id IS NOT NULL
      AND creation_time >= ?
      AND creation_time < ?
      AND (synced_at IS NULL OR synced_at < ?);
  `,
  getCloudDeletedRemoteIdsByCreationMonth: `
    SELECT remote_file_id FROM ${TABLE_NAME}
    WHERE status = 'cloud_deleted'
      AND remote_file_id IS NOT NULL
      AND creation_time >= ?
      AND creation_time < ?;
  `,
  revertCloudDeleted: (placeholders: string) =>
    `UPDATE ${TABLE_NAME} SET status = 'synced', deleted_at = NULL WHERE status = 'cloud_deleted' AND remote_file_id IN (${placeholders});`,
  getPendingAssets: `
    SELECT asset_id, status, remote_file_id, paired_video_remote_file_id, is_burst, burst_member_count FROM ${TABLE_NAME}
    WHERE upload_block_reason IS NULL
      AND (
        status IN ('pending', 'pending_edit')
        OR (
          status = 'error'
          AND attempt_count < 5
          AND last_attempt_at IS NOT NULL
          AND last_attempt_at < (unixepoch() * 1000) - ${retryDelayMsSql('attempt_count')}
        )
      )
    ORDER BY creation_time DESC NULLS LAST;
  `,
  markDeleted: `
    INSERT INTO ${TABLE_NAME} (asset_id, status, deleted_at)
    VALUES (?, 'deleted', (unixepoch() * 1000))
    ON CONFLICT(asset_id) DO UPDATE SET
      status     = 'deleted',
      deleted_at = (unixepoch() * 1000);
  `,
  markCloudDeleted: `UPDATE ${TABLE_NAME} SET status = 'cloud_deleted', deleted_at = (unixepoch() * 1000) WHERE remote_file_id = ?;`,
  resetSyncedToPending: `
    UPDATE ${TABLE_NAME} SET
      status = 'pending',
      remote_file_id = NULL,
      synced_at = NULL,
      burst_member_remote_file_ids = NULL,
      burst_member_count = NULL,
      paired_video_remote_file_id = NULL,
      paired_video_status = NULL,
      upload_block_reason = NULL
    WHERE status = 'synced'
      AND (synced_at IS NULL OR synced_at < ?);
  `,
  resetErrorsToPending: `
    UPDATE ${TABLE_NAME}
    SET status = 'pending', last_attempt_at = NULL
    WHERE status = 'error';
  `,
  getUploadBlockedCount: `
    SELECT COUNT(*) AS count FROM ${TABLE_NAME}
    WHERE upload_block_reason = ?
      AND status IN ('pending', 'pending_edit', 'synced');
  `,
  getAssetUploadErroredCount: `SELECT COUNT(*) AS count FROM ${TABLE_NAME} WHERE status = 'error';`,
  deleteById: `DELETE FROM ${TABLE_NAME} WHERE asset_id = ?;`,
  reset: `DELETE FROM ${TABLE_NAME};`,
  getSyncedRemoteFileIds: `SELECT remote_file_id FROM ${TABLE_NAME} WHERE remote_file_id IS NOT NULL AND status NOT IN ('cloud_deleted', 'deleted');`,
  getAllTrackedAssetIds: `
    SELECT asset_id FROM ${TABLE_NAME}
    WHERE (remote_file_id IS NOT NULL OR upload_block_reason IS NOT NULL)
      AND status NOT IN ('cloud_deleted', 'deleted');
  `,

  getSyncedMonths: `
    SELECT DISTINCT
      CAST(strftime('%Y', creation_time / 1000, 'unixepoch') AS INTEGER) AS year,
      CAST(strftime('%m', creation_time / 1000, 'unixepoch') AS INTEGER) AS month
    FROM ${TABLE_NAME}
    WHERE status = 'synced'
      AND creation_time IS NOT NULL
      AND remote_file_id IS NOT NULL
      AND (synced_at IS NULL OR synced_at < ?);
  `,

  getIncompleteBurstAssets: `
    SELECT asset_id, remote_file_id, file_name, creation_time, modification_time
    FROM ${TABLE_NAME}
    WHERE status = 'synced'
      AND is_burst = 1
      AND burst_member_count IS NULL
      AND upload_block_reason IS NULL;
  `,
  getIncompleteBurstIds: `
    SELECT asset_id FROM ${TABLE_NAME}
    WHERE status = 'synced'
      AND is_burst = 1
      AND burst_member_count IS NULL;
  `,

  getIncompleteLivePhotos: `
    SELECT asset_id, paired_video_remote_file_id, file_name, creation_time, modification_time
    FROM ${TABLE_NAME}
    WHERE status = 'synced'
      AND is_live_photo = 1
      AND paired_video_status IN ('error', 'outdated')
      AND upload_block_reason IS NULL
      AND paired_video_attempt_count < ${PAIRED_VIDEO_MAX_ATTEMPTS}
      AND (
        last_attempt_at IS NULL
        OR last_attempt_at < (unixepoch() * 1000) - ${retryDelayMsSql('paired_video_attempt_count')}
      );
  `,
  markPairedVideoSynced: `
    UPDATE ${TABLE_NAME}
    SET paired_video_remote_file_id = ?, paired_video_status = 'synced', paired_video_attempt_count = 0
    WHERE asset_id = ?
      AND status = 'synced'
      AND is_live_photo = 1
      AND paired_video_status IN ('error', 'outdated');
  `,
  addPairedVideoAttempt: `
    UPDATE ${TABLE_NAME}
    SET paired_video_attempt_count = paired_video_attempt_count + 1, last_attempt_at = (unixepoch() * 1000)
    WHERE asset_id = ?;
  `,
  stopPairedVideoRetries: `
    UPDATE ${TABLE_NAME} SET paired_video_attempt_count = ${PAIRED_VIDEO_MAX_ATTEMPTS} WHERE asset_id = ?;
  `,
  resetPairedVideoAttempts: `
    UPDATE ${TABLE_NAME} SET paired_video_attempt_count = 0 WHERE paired_video_status IN ('error', 'outdated');
  `,

  hasAnyEntry: `SELECT EXISTS(SELECT 1 FROM ${TABLE_NAME}) AS result;`,

  getManifestEntries: `
    SELECT asset_id, status, remote_file_id, modification_time, file_name, creation_time,
           width, height, duration, media_type,
           is_live_photo, paired_video_remote_file_id, paired_video_status,
           is_burst, burst_id, burst_member_remote_file_ids, burst_member_count
    FROM ${TABLE_NAME}
    WHERE status IN ('synced', 'cloud_deleted');
  `,

  restoreEntry: `
    INSERT OR IGNORE INTO ${TABLE_NAME} (
      asset_id, status, remote_file_id, modification_time, file_name, creation_time,
      width, height, duration, media_type,
      is_live_photo, paired_video_remote_file_id, paired_video_status,
      is_burst, burst_id, burst_member_remote_file_ids, burst_member_count,
      synced_at, last_attempt_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (unixepoch() * 1000), (unixepoch() * 1000));
  `,
};

// Columns added after the table shipped; installs created before them get them through
// photosLocalDB's schema migration.
const addedColumns = [
  { name: 'thumbnail_bucket_id', type: 'TEXT' },
  { name: 'thumbnail_bucket_file', type: 'TEXT' },
  { name: 'thumbnail_type', type: 'TEXT' },
  { name: 'content_file_id', type: 'TEXT' },
  { name: 'bucket', type: 'TEXT' },
  { name: 'folder_uuid', type: 'TEXT' },
  { name: 'paired_video_attempt_count', type: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'upload_block_reason', type: 'TEXT' },
];

export default { TABLE_NAME, statements, addedColumns };
