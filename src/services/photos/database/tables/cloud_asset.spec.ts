import { DatabaseSync } from 'node:sqlite';
import assetSyncTable from './asset_sync';
import cloudAssetTable from './cloud_asset';

const { statements, TABLE_NAME, KEYS_KEPT_WHEN_INCOMING_IS_EMPTY } = cloudAssetTable;

const DEVICE_ID = 'device-1';
const OTHER_DEVICE_ID = 'device-2';
const MONTH_START = Date.UTC(2024, 5, 1);
const MONTH_END = Date.UTC(2024, 6, 1);
const INSIDE_MONTH = Date.UTC(2024, 5, 15);
const OUTSIDE_MONTH = Date.UTC(2024, 7, 15);
const ONE_SECOND_MS = 1000;
const CYCLE_STARTED_AT = Date.UTC(2024, 8, 1);
const BEFORE_CYCLE = CYCLE_STARTED_AT - ONE_SECOND_MS;
const DISCOVERED_AT = Date.UTC(2024, 8, 2);
const NEWER_DISCOVERED_AT = Date.UTC(2024, 8, 3);
const UNCONFIRMED_DISCOVERED_AT = 0;
const FILE_NAME = 'photo.jpg';
const KEPT_COLUMNS = [
  'file_id',
  'thumbnail_bucket_id',
  'thumbnail_bucket_file',
  'thumbnail_type',
  'plain_name',
  'extension',
  'bucket',
  'folder_uuid',
  'creation_time_api',
  'modification_time',
  'updated_at',
  'status',
  'encrypt_version',
  'burst_role',
  'burst_group_id',
];
const EXPECTED_KEPT_KEYS = [
  'fileId',
  'thumbnailBucketId',
  'thumbnailBucketFile',
  'thumbnailType',
  'plainName',
  'extension',
  'bucket',
  'folderUuid',
  'creationTimeApi',
  'modificationTime',
  'updatedAt',
  'status',
  'encryptVersion',
  'burstRole',
  'burstGroupId',
];
const ALWAYS_OVERWRITTEN_COLUMNS = [
  'device_id',
  'folder_date',
  'file_name',
  'file_size',
  'is_live_photo',
  'live_photo_role',
  'paired_remote_file_id',
  'uploaded_at',
  'is_favorite',
];
const SPECIAL_RULE_COLUMNS = ['thumbnail_path', 'discovered_at'];
const PAIRING_COLUMNS = ['is_live_photo', 'live_photo_role', 'paired_remote_file_id'];
const PHOTO_REMOTE_ID = 'photo-remote';
const VIDEO_REMOTE_ID = 'video-remote';
const NEW_VIDEO_REMOTE_ID = 'video-remote-new';
const OTHER_PHOTO_REMOTE_ID = 'other-photo-remote';
const OTHER_VIDEO_REMOTE_ID = 'other-video-remote';
const PHOTO_ROLE = 'photo';
const PAIRED_VIDEO_ROLE = 'paired_video';
const SET_CLAUSE_MARKER = 'DO UPDATE SET';
const SQL_LINE_COMMENT = /--.*$/gm;

const normalizeWhitespace = (sql: string) => sql.replace(/\s+/g, ' ');

const splitTopLevelAssignments = (setClause: string): string[] => {
  const assignments: string[] = [];
  let depth = 0;
  let current = '';
  setClause.split(/(\s+|,|\(|\))/).forEach((token) => {
    if (token === '(' || token.toUpperCase() === 'CASE') {
      depth += 1;
    } else if (token === ')' || token.toUpperCase() === 'END') {
      depth -= 1;
    }
    if (token === ',' && depth === 0) {
      assignments.push(current.trim());
      current = '';
      return;
    }
    current += token;
  });
  assignments.push(current.trim());
  return assignments;
};

type CloudAssetRow = {
  remoteFileId: string;
  deviceId?: string;
  folderDate?: number;
  discoveredAt: number;
  uploadedAt: number;
  livePhotoRole?: string | null;
  pairedRemoteFileId?: string | null;
};

const buildUpsertParams = ({
  remoteFileId,
  deviceId = DEVICE_ID,
  folderDate = INSIDE_MONTH,
  discoveredAt,
  uploadedAt,
  livePhotoRole = null,
  pairedRemoteFileId = null,
}: CloudAssetRow) => [
  remoteFileId,
  deviceId,
  folderDate,
  FILE_NAME,
  null,
  null,
  null,
  null,
  null,
  null,
  discoveredAt,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  livePhotoRole === 'photo' ? 1 : 0,
  livePhotoRole,
  pairedRemoteFileId,
  null,
  null,
  uploadedAt,
  0,
];

const upsertRow = (database: DatabaseSync, row: CloudAssetRow) => {
  database.prepare(statements.upsert).run(...buildUpsertParams(row));
};

const upsertRowFromCloudListing = (database: DatabaseSync, row: CloudAssetRow) => {
  database.prepare(statements.upsertFromCloudListing).run(...buildUpsertParams(row));
};

const readPairing = (database: DatabaseSync, remoteFileId: string) =>
  database
    .prepare(`SELECT is_live_photo, live_photo_role, paired_remote_file_id FROM ${TABLE_NAME} WHERE remote_file_id = ?`)
    .get(remoteFileId) as {
    is_live_photo: number;
    live_photo_role: string | null;
    paired_remote_file_id: string | null;
  };

const readRemoteIds = (database: DatabaseSync, deviceId = DEVICE_ID, cutoff = CYCLE_STARTED_AT): string[] => {
  const rows = database
    .prepare(statements.getRemoteIdsByDeviceAndMonth)
    .all(deviceId, MONTH_START, MONTH_END, cutoff) as { remote_file_id: string }[];
  return rows.map((row) => row.remote_file_id).sort();
};

const readDiscoveredAt = (database: DatabaseSync, remoteFileId: string): number => {
  const row = database
    .prepare(`SELECT discovered_at FROM ${TABLE_NAME} WHERE remote_file_id = ?`)
    .get(remoteFileId) as { discovered_at: number };
  return row.discovered_at;
};

describe('cloud asset known remote ids for a device and month', () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
  });

  afterEach(() => {
    database.close();
  });

  test('when a row was confirmed by a real listing, then it is included', () => {
    upsertRow(database, { remoteFileId: 'confirmed', discoveredAt: DISCOVERED_AT, uploadedAt: CYCLE_STARTED_AT });

    expect(readRemoteIds(database)).toEqual(['confirmed']);
  });

  test('when an unconfirmed row was uploaded before the cycle started, then it is included', () => {
    upsertRow(database, {
      remoteFileId: 'old-unconfirmed',
      discoveredAt: UNCONFIRMED_DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
    });

    expect(readRemoteIds(database)).toEqual(['old-unconfirmed']);
  });

  test('when an unconfirmed row was uploaded exactly when the cycle started, then it is excluded', () => {
    upsertRow(database, {
      remoteFileId: 'same-time-unconfirmed',
      discoveredAt: UNCONFIRMED_DISCOVERED_AT,
      uploadedAt: CYCLE_STARTED_AT,
    });

    expect(readRemoteIds(database)).toEqual([]);
  });

  test('when an unconfirmed row was uploaded after the cycle started, then it is excluded', () => {
    upsertRow(database, {
      remoteFileId: 'new-unconfirmed',
      discoveredAt: UNCONFIRMED_DISCOVERED_AT,
      uploadedAt: CYCLE_STARTED_AT + ONE_SECOND_MS,
    });

    expect(readRemoteIds(database)).toEqual([]);
  });

  test('when rows belong to another device or another month, then they are excluded', () => {
    upsertRow(database, { remoteFileId: 'mine', discoveredAt: DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });
    upsertRow(database, {
      remoteFileId: 'other-device',
      deviceId: OTHER_DEVICE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
    });
    upsertRow(database, {
      remoteFileId: 'other-month',
      folderDate: OUTSIDE_MONTH,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
    });

    expect(readRemoteIds(database)).toEqual(['mine']);
  });
});

describe('cloud asset upsert and the confirmation timestamp', () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
  });

  afterEach(() => {
    database.close();
  });

  test('when an unconfirmed row is upserted with a real listing timestamp, then the timestamp is stored', () => {
    upsertRow(database, { remoteFileId: 'row', discoveredAt: UNCONFIRMED_DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    upsertRow(database, { remoteFileId: 'row', discoveredAt: DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    expect(readDiscoveredAt(database, 'row')).toBe(DISCOVERED_AT);
  });

  test('when a confirmed row is upserted as unconfirmed, then it keeps its previous timestamp', () => {
    upsertRow(database, { remoteFileId: 'row', discoveredAt: DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    upsertRow(database, { remoteFileId: 'row', discoveredAt: UNCONFIRMED_DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    expect(readDiscoveredAt(database, 'row')).toBe(DISCOVERED_AT);
  });

  test('when a confirmed row is upserted with a newer timestamp, then the newer one is stored', () => {
    upsertRow(database, { remoteFileId: 'row', discoveredAt: DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    upsertRow(database, { remoteFileId: 'row', discoveredAt: NEWER_DISCOVERED_AT, uploadedAt: BEFORE_CYCLE });

    expect(readDiscoveredAt(database, 'row')).toBe(NEWER_DISCOVERED_AT);
  });
});

describe('cloud asset upsert statement merging', () => {
  test('when the cloud upsert is built, then every column it updates follows exactly one known merge rule', () => {
    const setClause = statements.upsert.replace(SQL_LINE_COMMENT, '').split(SET_CLAUSE_MARKER)[1].replace(/;\s*$/, '');
    const assignments = splitTopLevelAssignments(normalizeWhitespace(setClause).trim());
    const expressionByColumn = new Map(
      assignments.map((assignment) => {
        const separatorIndex = assignment.indexOf('=');
        return [assignment.slice(0, separatorIndex).trim(), assignment.slice(separatorIndex + 1).trim()];
      }),
    );
    const mergedColumns = KEPT_COLUMNS;
    const classifiedColumns = [...ALWAYS_OVERWRITTEN_COLUMNS, ...mergedColumns, ...SPECIAL_RULE_COLUMNS];

    expect([...KEYS_KEPT_WHEN_INCOMING_IS_EMPTY].sort()).toEqual([...EXPECTED_KEPT_KEYS].sort());
    expect(
      KEYS_KEPT_WHEN_INCOMING_IS_EMPTY.map((key) =>
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      ).sort(),
    ).toEqual([...KEPT_COLUMNS].sort());
    expect(expressionByColumn.size).toBe(assignments.length);
    expect(new Set(classifiedColumns).size).toBe(classifiedColumns.length);
    expect([...expressionByColumn.keys()].sort()).toEqual([...classifiedColumns].sort());
    ALWAYS_OVERWRITTEN_COLUMNS.forEach((column) => {
      expect(expressionByColumn.get(column)).toBe(`excluded.${column}`);
    });
    mergedColumns.forEach((column) => {
      expect(expressionByColumn.get(column)).toBe(`COALESCE(excluded.${column}, cloud_asset.${column})`);
    });
  });
});

describe('cloud asset listing upsert statement merging', () => {
  test('when the cloud listing upsert is built, then the pairing columns keep the stored pairing of a photo and every other column follows the plain rules', () => {
    const setClause = statements.upsertFromCloudListing
      .replace(SQL_LINE_COMMENT, '')
      .split(SET_CLAUSE_MARKER)[1]
      .replace(/;\s*$/, '');
    const assignments = splitTopLevelAssignments(normalizeWhitespace(setClause).trim());
    const expressionByColumn = new Map(
      assignments.map((assignment) => {
        const separatorIndex = assignment.indexOf('=');
        return [assignment.slice(0, separatorIndex).trim(), assignment.slice(separatorIndex + 1).trim()];
      }),
    );
    const alwaysOverwrittenColumns = ALWAYS_OVERWRITTEN_COLUMNS.filter((column) => !PAIRING_COLUMNS.includes(column));
    const classifiedColumns = [
      ...alwaysOverwrittenColumns,
      ...KEPT_COLUMNS,
      ...SPECIAL_RULE_COLUMNS,
      ...PAIRING_COLUMNS,
    ];

    expect(expressionByColumn.size).toBe(assignments.length);
    expect([...expressionByColumn.keys()].sort()).toEqual([...classifiedColumns].sort());
    alwaysOverwrittenColumns.forEach((column) => {
      expect(expressionByColumn.get(column)).toBe(`excluded.${column}`);
    });
    KEPT_COLUMNS.forEach((column) => {
      expect(expressionByColumn.get(column)).toBe(`COALESCE(excluded.${column}, cloud_asset.${column})`);
    });
    PAIRING_COLUMNS.forEach((column) => {
      expect(expressionByColumn.get(column)).toContain('CASE WHEN excluded.paired_remote_file_id IS NULL');
    });
  });
});

describe('cloud asset listing upsert and Live Photo pairing', () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
  });

  afterEach(() => {
    database.close();
  });

  test('when a listing without the video arrives for a photo already paired, then the pairing is kept', () => {
    upsertRow(database, {
      remoteFileId: PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PHOTO_ROLE,
      pairedRemoteFileId: VIDEO_REMOTE_ID,
    });

    upsertRowFromCloudListing(database, {
      remoteFileId: PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
    });

    expect(readPairing(database, PHOTO_REMOTE_ID)).toEqual({
      is_live_photo: 1,
      live_photo_role: PHOTO_ROLE,
      paired_remote_file_id: VIDEO_REMOTE_ID,
    });
  });

  test('when a listing with a video arrives for a paired photo, then the new pairing replaces the stored one', () => {
    upsertRow(database, {
      remoteFileId: PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PHOTO_ROLE,
      pairedRemoteFileId: VIDEO_REMOTE_ID,
    });

    upsertRowFromCloudListing(database, {
      remoteFileId: PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PHOTO_ROLE,
      pairedRemoteFileId: NEW_VIDEO_REMOTE_ID,
    });

    expect(readPairing(database, PHOTO_REMOTE_ID).paired_remote_file_id).toBe(NEW_VIDEO_REMOTE_ID);
  });

  test('when a listing without the video arrives for a row that is not a paired photo, then it is written as received', () => {
    upsertRow(database, {
      remoteFileId: VIDEO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PAIRED_VIDEO_ROLE,
      pairedRemoteFileId: PHOTO_REMOTE_ID,
    });

    upsertRowFromCloudListing(database, {
      remoteFileId: VIDEO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
    });

    expect(readPairing(database, VIDEO_REMOTE_ID)).toEqual({
      is_live_photo: 0,
      live_photo_role: null,
      paired_remote_file_id: null,
    });
  });
});

describe('cloud asset content reference update', () => {
  test('when the content reference of a paired photo is updated, then its pairing is kept', () => {
    const database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    upsertRow(database, {
      remoteFileId: 'photo',
      discoveredAt: DISCOVERED_AT,
      uploadedAt: CYCLE_STARTED_AT,
      livePhotoRole: 'photo',
      pairedRemoteFileId: 'video',
    });

    database.prepare(statements.updateContentRef).run('new-file', 'new-bucket', 99, 'photo');

    expect(readPairing(database, 'photo')).toEqual({
      is_live_photo: 1,
      live_photo_role: 'photo',
      paired_remote_file_id: 'video',
    });
    expect(
      database.prepare(`SELECT file_id, bucket, file_size FROM ${TABLE_NAME} WHERE remote_file_id = ?`).get('photo'),
    ).toEqual({ file_id: 'new-file', bucket: 'new-bucket', file_size: 99 });
    database.close();
  });
});

describe('cloud asset unpairing of the photos of a deleted video', () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
  });

  afterEach(() => {
    database.close();
  });

  test('when a paired video is deleted, then the photo that pointed to it is no longer a Live Photo', () => {
    upsertRow(database, {
      remoteFileId: PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PHOTO_ROLE,
      pairedRemoteFileId: VIDEO_REMOTE_ID,
    });

    database.prepare(statements.unpairPhotosOfDeletedVideo).run(VIDEO_REMOTE_ID);

    expect(readPairing(database, PHOTO_REMOTE_ID)).toEqual({
      is_live_photo: 0,
      live_photo_role: null,
      paired_remote_file_id: null,
    });
  });

  test('when the unpair runs, then the video row of another pair keeps its role', () => {
    upsertRow(database, {
      remoteFileId: OTHER_PHOTO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PHOTO_ROLE,
      pairedRemoteFileId: OTHER_VIDEO_REMOTE_ID,
    });
    upsertRow(database, {
      remoteFileId: OTHER_VIDEO_REMOTE_ID,
      discoveredAt: DISCOVERED_AT,
      uploadedAt: BEFORE_CYCLE,
      livePhotoRole: PAIRED_VIDEO_ROLE,
      pairedRemoteFileId: VIDEO_REMOTE_ID,
    });

    database.prepare(statements.unpairPhotosOfDeletedVideo).run(VIDEO_REMOTE_ID);

    expect(readPairing(database, OTHER_VIDEO_REMOTE_ID).live_photo_role).toBe(PAIRED_VIDEO_ROLE);
    expect(readPairing(database, OTHER_PHOTO_REMOTE_ID).paired_remote_file_id).toBe(OTHER_VIDEO_REMOTE_ID);
  });
});

describe('cloud asset link of a Live Photo to its newly uploaded video', () => {
  const ASSET_ID = 'asset-1';
  const PHOTO_REMOTE_ID = 'photo-remote';
  const OTHER_REMOTE_ID = 'other-remote';
  const NEW_VIDEO_REMOTE_ID = 'video-new';
  const OLD_VIDEO_REMOTE_ID = 'video-old';

  let database: DatabaseSync;

  const readLinkColumns = (remoteFileId: string) =>
    database
      .prepare(
        `SELECT is_live_photo, live_photo_role, paired_remote_file_id FROM ${TABLE_NAME} WHERE remote_file_id = ?`,
      )
      .get(remoteFileId);

  const insertSyncRow = (remoteFileId: string, pairedVideoRemoteFileId: string) =>
    database
      .prepare(
        'INSERT INTO asset_sync (asset_id, status, remote_file_id, paired_video_remote_file_id) VALUES (?, \'synced\', ?, ?)',
      )
      .run(ASSET_ID, remoteFileId, pairedVideoRemoteFileId);

  const linkVideo = () =>
    database.prepare(statements.linkPairedVideoByAssetId).run(NEW_VIDEO_REMOTE_ID, ASSET_ID, NEW_VIDEO_REMOTE_ID);

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    database.exec(assetSyncTable.statements.createTable);
    upsertRow(database, { remoteFileId: PHOTO_REMOTE_ID, discoveredAt: DISCOVERED_AT, uploadedAt: CYCLE_STARTED_AT });
    upsertRow(database, { remoteFileId: OTHER_REMOTE_ID, discoveredAt: DISCOVERED_AT, uploadedAt: CYCLE_STARTED_AT });
  });

  afterEach(() => {
    database.close();
  });

  test('when the sync row of the Live Photo points to the new video, then its cloud row is marked as a Live Photo paired with that video', () => {
    insertSyncRow(PHOTO_REMOTE_ID, NEW_VIDEO_REMOTE_ID);

    linkVideo();

    expect(readLinkColumns(PHOTO_REMOTE_ID)).toEqual({
      is_live_photo: 1,
      live_photo_role: 'photo',
      paired_remote_file_id: NEW_VIDEO_REMOTE_ID,
    });
  });

  test('when the sync row of the Live Photo points to a different video, then its cloud row is unchanged', () => {
    insertSyncRow(PHOTO_REMOTE_ID, OLD_VIDEO_REMOTE_ID);

    linkVideo();

    expect(readLinkColumns(PHOTO_REMOTE_ID)).toEqual({
      is_live_photo: 0,
      live_photo_role: null,
      paired_remote_file_id: null,
    });
  });

  test('when a Live Photo is linked to its video, then the other cloud rows are untouched', () => {
    insertSyncRow(PHOTO_REMOTE_ID, NEW_VIDEO_REMOTE_ID);

    linkVideo();

    expect(readLinkColumns(OTHER_REMOTE_ID)).toEqual({
      is_live_photo: 0,
      live_photo_role: null,
      paired_remote_file_id: null,
    });
  });
});
