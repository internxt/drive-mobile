import { DatabaseSync } from 'node:sqlite';
import assetSyncTable from './asset_sync';

const { statements, TABLE_NAME } = assetSyncTable;

const ASSET_ID = 'asset-1';
const PREVIOUS_REMOTE_FILE_ID = 'remote-file-previous';
const NEW_REMOTE_FILE_ID = 'remote-file-new';
const MODIFICATION_TIME = 1_700_000_000_000;
const PAIRED_VIDEO_REMOTE_FILE_ID = 'remote-video';
const PAIRED_VIDEO_STATUS = 'synced';
const BURST_ID = 'burst-1';
const BURST_MEMBERS = '["member-1","member-2"]';
const BURST_MEMBER_COUNT = 2;

const referenceColumns = [
  'thumbnail_bucket_id',
  'thumbnail_bucket_file',
  'thumbnail_type',
  'content_file_id',
  'bucket',
  'folder_uuid',
];

type References = (string | null)[];

const previousReferences: References = [
  'previous-thumbnail-bucket',
  'previous-thumbnail-file',
  'jpeg',
  'previous-content-file',
  'previous-bucket',
  'previous-folder',
];
const newReferences: References = [
  'new-thumbnail-bucket',
  'new-thumbnail-file',
  'png',
  'new-content-file',
  'new-bucket',
  'new-folder',
];
const noReferences: References = [null, null, null, null, null, null];

type StatementCase = {
  description: string;
  sql: string;
  buildParams: (remoteFileId: string, references: References) => (string | number | null)[];
};

const statementCases: StatementCase[] = [
  {
    description: 'a regular photo',
    sql: statements.markSynced,
    buildParams: (remoteFileId, references) => [ASSET_ID, remoteFileId, MODIFICATION_TIME, ...references],
  },
  {
    description: 'a live photo',
    sql: statements.markSyncedLivePhoto,
    buildParams: (remoteFileId, references) => [
      ASSET_ID,
      remoteFileId,
      MODIFICATION_TIME,
      PAIRED_VIDEO_REMOTE_FILE_ID,
      PAIRED_VIDEO_STATUS,
      ...references,
    ],
  },
  {
    description: 'a burst photo',
    sql: statements.markSyncedBurst,
    buildParams: (remoteFileId, references) => [
      ASSET_ID,
      remoteFileId,
      MODIFICATION_TIME,
      BURST_ID,
      BURST_MEMBERS,
      BURST_MEMBER_COUNT,
      ...references,
    ],
  },
];

const readReferences = (database: DatabaseSync): References => {
  const row = database
    .prepare(`SELECT ${referenceColumns.join(', ')} FROM ${TABLE_NAME} WHERE asset_id = ?`)
    .get(ASSET_ID) as Record<string, string | null>;
  return referenceColumns.map((column) => row[column]);
};

describe.each(statementCases)('marking $description as synced', ({ sql, buildParams }) => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    database
      .prepare(statements.markSynced)
      .run(...statementCases[0].buildParams(PREVIOUS_REMOTE_FILE_ID, previousReferences));
  });

  afterEach(() => {
    database.close();
  });

  test('when the file changed and the new upload has no references, then the old references are cleared', () => {
    database.prepare(sql).run(...buildParams(NEW_REMOTE_FILE_ID, noReferences));

    expect(readReferences(database)).toEqual(noReferences);
  });

  test('when the file is the same and the new upload has no references, then the old references are kept', () => {
    database.prepare(sql).run(...buildParams(PREVIOUS_REMOTE_FILE_ID, noReferences));

    expect(readReferences(database)).toEqual(previousReferences);
  });

  test('when the file changed and the new upload has references, then the new references are stored', () => {
    database.prepare(sql).run(...buildParams(NEW_REMOTE_FILE_ID, newReferences));

    expect(readReferences(database)).toEqual(newReferences);
  });
});

describe('keeping an asset on hold', () => {
  const BLOCK_REASON = 'icloud_only';
  let database: DatabaseSync;

  const insertAsset = (assetId: string, status: string) =>
    database
      .prepare(`INSERT INTO ${TABLE_NAME} (asset_id, status, attempt_count, last_attempt_at) VALUES (?, ?, 1, 1)`)
      .run(assetId, status);
  const blockAsset = (assetId: string) => database.prepare(statements.markUploadBlocked).run(BLOCK_REASON, assetId);
  const getPendingAssetIds = () =>
    database
      .prepare(statements.getPendingAssets)
      .all()
      .map((row) => row.asset_id);
  const readAsset = (assetId: string) => ({
    ...database
      .prepare(`SELECT status, attempt_count, upload_block_reason FROM ${TABLE_NAME} WHERE asset_id = ?`)
      .get(assetId),
  });

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
  });

  afterEach(() => {
    database.close();
  });

  test.each(['pending', 'pending_edit', 'error'])(
    'when an asset with the %s status is put on hold, then it is skipped until the hold is cleared',
    (status) => {
      insertAsset(ASSET_ID, status);
      insertAsset('asset-2', 'pending');

      blockAsset(ASSET_ID);
      expect(getPendingAssetIds()).toEqual(['asset-2']);

      database.prepare(statements.clearUploadBlocks).run(BLOCK_REASON);
      expect(getPendingAssetIds()).toEqual(expect.arrayContaining([ASSET_ID, 'asset-2']));
    },
  );

  test('when a failed asset is put on hold, then it stops counting as failed and spends no attempt', () => {
    insertAsset(ASSET_ID, 'error');

    blockAsset(ASSET_ID);

    expect(readAsset(ASSET_ID)).toEqual({ status: 'pending', attempt_count: 1, upload_block_reason: BLOCK_REASON });
  });

  test('when the photo library is scanned again, then an asset on hold stays on hold', () => {
    insertAsset(ASSET_ID, 'pending');
    blockAsset(ASSET_ID);

    database.prepare(statements.markPending).run(ASSET_ID, 'photo.jpg', 1, 1, 1, 0, 'photo', 0, 0);

    expect(getPendingAssetIds()).toEqual([]);
  });

  const insertIncompleteBackups = () =>
    database.exec(`
      INSERT INTO ${TABLE_NAME} (asset_id, status, is_burst) VALUES ('burst-1', 'synced', 1);
      INSERT INTO ${TABLE_NAME} (asset_id, status, is_live_photo, paired_video_status)
      VALUES ('live-photo-1', 'synced', 1, 'error');
    `);
  const getAssetIdsToRetry = () =>
    [statements.getIncompleteBurstAssets, statements.getIncompleteLivePhotos].flatMap((sql) =>
      database
        .prepare(sql)
        .all()
        .map((row) => row.asset_id),
    );
  const blockIncompleteBackups = () =>
    ['burst-1', 'live-photo-1'].forEach((assetId) =>
      database.prepare(statements.markIncompleteBackupBlocked).run(BLOCK_REASON, assetId),
    );

  test('when a backed-up burst and Live Photo are put on hold, then they are not retried until the hold is cleared', () => {
    insertIncompleteBackups();
    expect(getAssetIdsToRetry()).toEqual(['burst-1', 'live-photo-1']);

    blockIncompleteBackups();
    expect(getAssetIdsToRetry()).toEqual([]);

    database.prepare(statements.clearUploadBlocks).run(BLOCK_REASON);
    expect(getAssetIdsToRetry()).toEqual(['burst-1', 'live-photo-1']);
  });

  test('when assets are on hold, then only the ones that can still be uploaded are counted', () => {
    insertIncompleteBackups();
    blockIncompleteBackups();
    insertAsset(ASSET_ID, 'pending');
    blockAsset(ASSET_ID);
    insertAsset('asset-2', 'pending');
    insertAsset('asset-3', 'pending');
    blockAsset('asset-3');
    database.prepare(statements.markDeleted).run('asset-3');

    expect(database.prepare(statements.getUploadBlockedCount).get(BLOCK_REASON)).toMatchObject({ count: 3 });
  });

  test('when an asset that was never uploaded is on hold, then it is checked against the photos on the device', () => {
    insertAsset(ASSET_ID, 'pending');
    blockAsset(ASSET_ID);
    insertAsset('asset-2', 'pending');

    expect(database.prepare(statements.getAllTrackedAssetIds).all()).toEqual([
      expect.objectContaining({ asset_id: ASSET_ID }),
    ]);
  });

  test('when a burst is on hold, then it still counts as incomplete', () => {
    insertIncompleteBackups();
    blockIncompleteBackups();

    expect(database.prepare(statements.getIncompleteBurstIds).all()).toEqual([
      expect.objectContaining({ asset_id: 'burst-1' }),
    ]);
  });

  test('when a backed-up burst on hold is edited, then the edit is uploaded', () => {
    insertIncompleteBackups();
    blockIncompleteBackups();

    database.prepare(statements.markPendingEdit).run('burst-1', 'photo.jpg', 1, 1, 1, 0, 'photo', 0, 1);

    expect(getPendingAssetIds()).toEqual(['burst-1']);
  });

  test('when an incomplete backup on hold has to be uploaded again, then it is not skipped', () => {
    insertIncompleteBackups();
    blockIncompleteBackups();

    database.prepare(statements.resetSyncedToPending).run(1);

    expect(getPendingAssetIds()).toEqual(expect.arrayContaining(['burst-1', 'live-photo-1']));
  });

  test('when an asset is already backed up, then it cannot be put on hold', () => {
    insertAsset(ASSET_ID, 'synced');

    blockAsset(ASSET_ID);

    expect(readAsset(ASSET_ID)).toMatchObject({ status: 'synced', upload_block_reason: null });
  });

  test.each(statementCases)(
    'when $description on hold is backed up by hand, then the hold is removed',
    (statementCase) => {
      insertAsset(ASSET_ID, 'pending');
      blockAsset(ASSET_ID);

      database.prepare(statementCase.sql).run(...statementCase.buildParams(NEW_REMOTE_FILE_ID, newReferences));

      expect(readAsset(ASSET_ID)).toMatchObject({ status: 'synced', upload_block_reason: null });
    },
  );

  test('when an asset on hold fails for another reason, then the hold is removed so it can be retried', () => {
    insertAsset(ASSET_ID, 'pending');
    blockAsset(ASSET_ID);

    database.prepare(statements.markError).run(ASSET_ID, 'network down');

    expect(readAsset(ASSET_ID)).toMatchObject({ status: 'error', upload_block_reason: null });
  });
});
