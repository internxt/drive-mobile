import type { CloudAssetEntry } from '../photosLocalDB';
import assetSyncTable from './asset_sync';

const TABLE_NAME = 'cloud_asset';

const LIVE_PHOTO_ROLE = { photo: 'photo' } as const;

const COLUMNS_KEPT_WHEN_INCOMING_IS_EMPTY = {
  fileId: 'file_id',
  thumbnailBucketId: 'thumbnail_bucket_id',
  thumbnailBucketFile: 'thumbnail_bucket_file',
  thumbnailType: 'thumbnail_type',
  plainName: 'plain_name',
  extension: 'extension',
  bucket: 'bucket',
  folderUuid: 'folder_uuid',
  creationTimeApi: 'creation_time_api',
  modificationTime: 'modification_time',
  updatedAt: 'updated_at',
  status: 'status',
  encryptVersion: 'encrypt_version',
  burstRole: 'burst_role',
  burstGroupId: 'burst_group_id',
} as const satisfies Partial<Record<keyof CloudAssetEntry, string>>;

const KEYS_KEPT_WHEN_INCOMING_IS_EMPTY = Object.keys(
  COLUMNS_KEPT_WHEN_INCOMING_IS_EMPTY,
) as (keyof typeof COLUMNS_KEPT_WHEN_INCOMING_IS_EMPTY)[];

const keepStoredWhenIncomingIsEmpty = (key: keyof typeof COLUMNS_KEPT_WHEN_INCOMING_IS_EMPTY) => {
  const column = COLUMNS_KEPT_WHEN_INCOMING_IS_EMPTY[key];
  return `${column} = COALESCE(excluded.${column}, ${TABLE_NAME}.${column})`;
};

const PAIRING_COLUMNS = ['is_live_photo', 'live_photo_role', 'paired_remote_file_id'] as const;
type PairingColumn = (typeof PAIRING_COLUMNS)[number];

const keepStoredPairingWhenIncomingIsUnpaired = (column: PairingColumn) =>
  `${column} = CASE WHEN excluded.paired_remote_file_id IS NULL AND ${TABLE_NAME}.live_photo_role = '${LIVE_PHOTO_ROLE.photo}' THEN ${TABLE_NAME}.${column} ELSE excluded.${column} END`;

const COLUMNS = `
  remote_file_id, device_id, folder_date, file_name, file_size, file_id,
  thumbnail_path, thumbnail_bucket_id, thumbnail_bucket_file, thumbnail_type, discovered_at,
  plain_name, extension, bucket, folder_uuid,
  creation_time_api, modification_time, updated_at, status, encrypt_version,
  is_live_photo, live_photo_role, paired_remote_file_id,
  burst_role, burst_group_id, uploaded_at, is_favorite
`;

const PLAIN_PAIRING_ASSIGNMENTS = PAIRING_COLUMNS.map((column) => `${column} = excluded.${column}`);

const KEPT_PAIRING_ASSIGNMENTS = PAIRING_COLUMNS.map(keepStoredPairingWhenIncomingIsUnpaired);

const buildUpsertStatement = (pairingAssignments: string[]) => `
    INSERT INTO ${TABLE_NAME} (${COLUMNS})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(remote_file_id) DO UPDATE SET
      device_id              = excluded.device_id,
      folder_date            = excluded.folder_date,
      file_name              = excluded.file_name,
      file_size              = excluded.file_size,
      ${keepStoredWhenIncomingIsEmpty('fileId')},
      thumbnail_path         = CASE
        WHEN excluded.thumbnail_bucket_file IS NOT NULL
         AND ${TABLE_NAME}.thumbnail_bucket_file IS NOT excluded.thumbnail_bucket_file
        THEN NULL
        ELSE COALESCE(${TABLE_NAME}.thumbnail_path, excluded.thumbnail_path)
      END,
      ${keepStoredWhenIncomingIsEmpty('thumbnailBucketId')},
      ${keepStoredWhenIncomingIsEmpty('thumbnailBucketFile')},
      ${keepStoredWhenIncomingIsEmpty('thumbnailType')},
      -- 0 = unconfirmed by a real listing; never regress an already-confirmed row back to it.
      discovered_at          = CASE WHEN excluded.discovered_at = 0 THEN ${TABLE_NAME}.discovered_at ELSE excluded.discovered_at END,
      ${keepStoredWhenIncomingIsEmpty('plainName')},
      ${keepStoredWhenIncomingIsEmpty('extension')},
      ${keepStoredWhenIncomingIsEmpty('bucket')},
      ${keepStoredWhenIncomingIsEmpty('folderUuid')},
      ${keepStoredWhenIncomingIsEmpty('creationTimeApi')},
      ${keepStoredWhenIncomingIsEmpty('modificationTime')},
      ${keepStoredWhenIncomingIsEmpty('updatedAt')},
      ${keepStoredWhenIncomingIsEmpty('status')},
      ${keepStoredWhenIncomingIsEmpty('encryptVersion')},
      ${pairingAssignments.join(',\n      ')},
      ${keepStoredWhenIncomingIsEmpty('burstRole')},
      ${keepStoredWhenIncomingIsEmpty('burstGroupId')},
      uploaded_at            = excluded.uploaded_at,
      is_favorite            = excluded.is_favorite;
  `;

const statements = {
  createTable: `
    CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
      remote_file_id         TEXT    PRIMARY KEY NOT NULL,
      device_id              TEXT    NOT NULL,
      folder_date            INTEGER NOT NULL,
      file_name              TEXT    NOT NULL,
      file_size              INTEGER,
      file_id                TEXT,
      thumbnail_path         TEXT,
      thumbnail_bucket_id    TEXT,
      thumbnail_bucket_file  TEXT,
      thumbnail_type         TEXT,
      discovered_at          INTEGER NOT NULL,
      plain_name             TEXT,
      extension              TEXT,
      bucket                 TEXT,
      folder_uuid            TEXT,
      creation_time_api      INTEGER,
      modification_time      INTEGER,
      updated_at             INTEGER,
      status                 TEXT,
      encrypt_version        TEXT,
      is_live_photo          INTEGER NOT NULL DEFAULT 0,
      live_photo_role        TEXT,
      paired_remote_file_id  TEXT,
      -- BURST: burst photo columns (iOS only). Clean install required when adding these.
      burst_role             TEXT,
      burst_group_id         TEXT,
      uploaded_at            INTEGER NOT NULL,
      is_favorite            INTEGER NOT NULL DEFAULT 0
    );
  `,
  createIndexCreated: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_folder_date ON ${TABLE_NAME}(folder_date DESC);`,
  createIndexDevice: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_device ON ${TABLE_NAME}(device_id);`,
  createIndexMonth: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_month ON ${TABLE_NAME}(device_id, folder_date);`,
  createIndexRole: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_role ON ${TABLE_NAME}(live_photo_role);`,
  createIndexBurstGroup: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_burst_group ON ${TABLE_NAME}(burst_group_id);`,
  createIndexPairedRemoteFile: `CREATE INDEX IF NOT EXISTS idx_cloud_asset_paired_remote_file ON ${TABLE_NAME}(paired_remote_file_id);`,

  upsert: buildUpsertStatement(PLAIN_PAIRING_ASSIGNMENTS),
  upsertFromCloudListing: buildUpsertStatement(KEPT_PAIRING_ASSIGNMENTS),

  getAll: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE (live_photo_role IS NULL OR live_photo_role != 'paired_video')
      AND (burst_role IS NULL OR burst_role != 'member')
    ORDER BY COALESCE(creation_time_api, folder_date) DESC, remote_file_id ASC;
  `,

  getAllIncludingPaired: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    ORDER BY COALESCE(creation_time_api, folder_date) DESC, remote_file_id ASC;
  `,

  getByRange: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE (folder_date >= ? AND folder_date <= ?)
      AND (live_photo_role IS NULL OR live_photo_role != 'paired_video')
      AND (burst_role IS NULL OR burst_role != 'member')
    ORDER BY COALESCE(creation_time_api, folder_date) DESC, remote_file_id ASC;
  `,

  getAllByDevice: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE device_id = ?
      AND (live_photo_role IS NULL OR live_photo_role != 'paired_video')
      AND (burst_role IS NULL OR burst_role != 'member')
    ORDER BY COALESCE(creation_time_api, folder_date) DESC, remote_file_id ASC;
  `,

  getByRangeAndDevice: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE (folder_date >= ? AND folder_date <= ?)
      AND device_id = ?
      AND (live_photo_role IS NULL OR live_photo_role != 'paired_video')
      AND (burst_role IS NULL OR burst_role != 'member')
    ORDER BY COALESCE(creation_time_api, folder_date) DESC, remote_file_id ASC;
  `,

  getBurstMembers: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE burst_group_id = ? AND burst_role = 'member';
  `,

  getById: `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE remote_file_id = ?;
  `,

  getThumbnailRefsInList: (placeholders: string) => `
    SELECT remote_file_id, thumbnail_path, thumbnail_bucket_file
    FROM ${TABLE_NAME}
    WHERE remote_file_id IN (${placeholders});
  `,

  getByFolderUuids: (placeholders: string) => `
    SELECT ${COLUMNS}
    FROM ${TABLE_NAME}
    WHERE folder_uuid IN (${placeholders});
  `,

  setThumbnailPath: `
    UPDATE ${TABLE_NAME} SET thumbnail_path = ? WHERE remote_file_id = ?;
  `,

  setThumbnailRefs: `
    UPDATE ${TABLE_NAME}
    SET thumbnail_bucket_id = ?, thumbnail_bucket_file = ?, thumbnail_type = ?, thumbnail_path = ?
    WHERE remote_file_id = ?;
  `,

  updateContentRef: `UPDATE ${TABLE_NAME} SET file_id = ?, bucket = ?, file_size = ? WHERE remote_file_id = ?;`,

  linkPairedVideoByAssetId: `
    UPDATE ${TABLE_NAME}
    SET is_live_photo = 1, live_photo_role = 'photo', paired_remote_file_id = ?
    WHERE remote_file_id = (
      SELECT remote_file_id FROM ${assetSyncTable.TABLE_NAME} WHERE asset_id = ? AND paired_video_remote_file_id = ?
    );
  `,

  linkPhotoToPairedVideo: `UPDATE ${TABLE_NAME} SET is_live_photo = 1, live_photo_role = '${LIVE_PHOTO_ROLE.photo}', paired_remote_file_id = ? WHERE remote_file_id = ? AND (live_photo_role IS NULL OR live_photo_role = '${LIVE_PHOTO_ROLE.photo}');`,

  // discovered_at is 0 until the file has been seen in the cloud.
  restoreUndatedCloudDeleted: `
    UPDATE ${assetSyncTable.TABLE_NAME} SET status = 'synced', deleted_at = NULL
    WHERE status = 'cloud_deleted'
      AND creation_time IS NULL
      AND remote_file_id IN (SELECT remote_file_id FROM ${TABLE_NAME} WHERE discovered_at != 0);
  `,

  delete: `DELETE FROM ${TABLE_NAME} WHERE remote_file_id = ?;`,
  unpairPhotosOfDeletedVideo: `UPDATE ${TABLE_NAME} SET is_live_photo = 0, live_photo_role = NULL, paired_remote_file_id = NULL WHERE paired_remote_file_id = ? AND live_photo_role = '${LIVE_PHOTO_ROLE.photo}';`,
  deleteByDevice: `DELETE FROM ${TABLE_NAME} WHERE device_id = ?;`,
  getDistinctDeviceIds: `SELECT DISTINCT device_id FROM ${TABLE_NAME};`,
  reset: `DELETE FROM ${TABLE_NAME};`,

  // Includes rows confirmed by a real Drive listing (discovered_at != 0) and rows written directly
  // (discovered_at = 0) whose uploaded_at is before the given cut-off.
  getRemoteIdsByDeviceAndMonth: `
    SELECT remote_file_id FROM ${TABLE_NAME}
    WHERE device_id = ? AND folder_date >= ? AND folder_date < ?
      AND (discovered_at != 0 OR uploaded_at < ?);
  `,

  getMonthsByDevice: `
    SELECT DISTINCT
      CAST(strftime('%Y', folder_date / 1000, 'unixepoch') AS INTEGER) AS year,
      CAST(strftime('%m', folder_date / 1000, 'unixepoch') AS INTEGER) AS month
    FROM ${TABLE_NAME}
    WHERE device_id = ?;
  `,
};

export default { TABLE_NAME, statements, KEYS_KEPT_WHEN_INCOMING_IS_EMPTY };
