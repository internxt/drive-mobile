import { DatabaseSync } from 'node:sqlite';
import assetSyncTable from './asset_sync';
import cloudAssetTable from './cloud_asset';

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

describe('filling the missing details of a photo', () => {
  const UNDATED_ASSET_ID = 'asset-undated';
  const CREATION_TIME = 1_690_000_000_000;
  let database: DatabaseSync;

  const readDetails = (assetId: string) =>
    ({
      ...database.prepare(`SELECT status, file_name, creation_time FROM ${TABLE_NAME} WHERE asset_id = ?`).get(assetId),
    }) as Record<string, string | number | null>;

  const fillDetails = (assetId: string) =>
    database.prepare(statements.fillMissingMediaInfo).run('new-name.jpg', CREATION_TIME, 10, 20, 0, 'photo', assetId);

  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    database.exec(
      `INSERT INTO ${TABLE_NAME} (asset_id, status) VALUES ('${UNDATED_ASSET_ID}', 'cloud_deleted');
       INSERT INTO ${TABLE_NAME} (asset_id, status, file_name, creation_time) VALUES ('${ASSET_ID}', 'synced', 'old-name.jpg', 1);`,
    );
  });

  afterEach(() => {
    database.close();
  });

  test('when looking for photos without a date, then only those are returned', () => {
    const rows = database.prepare(statements.getAssetIdsWithoutCreationTime).all();

    expect(rows.map((row) => row.asset_id)).toEqual([UNDATED_ASSET_ID]);
  });

  test('when a photo has no details, then they are filled in and its status does not change', () => {
    fillDetails(UNDATED_ASSET_ID);

    expect(readDetails(UNDATED_ASSET_ID)).toEqual({
      status: 'cloud_deleted',
      file_name: 'new-name.jpg',
      creation_time: CREATION_TIME,
    });
  });

  test('when a photo already has its details, then they are kept', () => {
    fillDetails(ASSET_ID);

    expect(readDetails(ASSET_ID)).toEqual({ status: 'synced', file_name: 'old-name.jpg', creation_time: 1 });
  });
});

describe('looking for photos marked as deleted from the cloud in a month', () => {
  const MONTH_START = new Date(2026, 11, 1).getTime();
  const NEXT_MONTH_START = new Date(2027, 0, 1).getTime();

  test('when some photos have no date, then they are returned with the ones of that month', () => {
    const database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    const insertPhoto = database.prepare(
      `INSERT INTO ${TABLE_NAME} (asset_id, status, remote_file_id, creation_time) VALUES (?, ?, ?, ?)`,
    );
    insertPhoto.run('asset-in-month', 'cloud_deleted', 'remote-in-month', MONTH_START);
    insertPhoto.run('asset-undated', 'cloud_deleted', 'remote-undated', null);
    insertPhoto.run('asset-other-month', 'cloud_deleted', 'remote-other-month', NEXT_MONTH_START);
    insertPhoto.run('asset-backed-up', 'synced', 'remote-backed-up', MONTH_START);

    const rows = database
      .prepare(statements.getCloudDeletedRemoteIdsByCreationMonth)
      .all(MONTH_START, NEXT_MONTH_START);

    expect(rows.map((row) => row.remote_file_id).sort()).toEqual(['remote-in-month', 'remote-undated']);
    database.close();
  });
});

describe('saving a photo the app had never seen', () => {
  const FILE_NAME = 'photo.jpg';
  const CREATION_TIME = 1_690_000_000_000;

  test.each([
    { outcome: 'uploaded', expectedStatus: 'synced' },
    { outcome: 'failed', expectedStatus: 'error' },
  ])('when it is $outcome, then it keeps its name and date', ({ expectedStatus }) => {
    const database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);

    database.prepare(statements.markPending).run(ASSET_ID, FILE_NAME, CREATION_TIME, 10, 20, 0, 'photo', 0, 0);
    if (expectedStatus === 'synced') {
      database.prepare(statements.markSynced).run(ASSET_ID, NEW_REMOTE_FILE_ID, MODIFICATION_TIME, ...newReferences);
    } else {
      database.prepare(statements.markError).run(ASSET_ID, 'Upload failed');
    }

    const savedPhoto = database
      .prepare(`SELECT status, file_name, creation_time FROM ${TABLE_NAME} WHERE asset_id = ?`)
      .get(ASSET_ID);
    expect({ ...savedPhoto }).toEqual({
      status: expectedStatus,
      file_name: FILE_NAME,
      creation_time: CREATION_TIME,
    });
    database.close();
  });
});

describe('restoring photos wrongly marked as deleted from the cloud', () => {
  test('when a photo has no date and its file is in the cloud, then only that photo goes back to backed up', () => {
    const DISCOVERED_AT = 1_700_000_000_000;
    const database = new DatabaseSync(':memory:');
    database.exec(statements.createTable);
    database.exec(cloudAssetTable.statements.createTable);
    const insertPhoto = database.prepare(
      `INSERT INTO ${TABLE_NAME} (asset_id, status, remote_file_id, creation_time) VALUES (?, 'cloud_deleted', ?, ?)`,
    );
    const insertCloudFile = database.prepare(
      `INSERT INTO ${cloudAssetTable.TABLE_NAME} (remote_file_id, device_id, folder_date, file_name, discovered_at, uploaded_at)
       VALUES (?, 'device-1', 0, 'photo.jpg', ?, 0)`,
    );
    insertPhoto.run('undated-in-cloud', 'remote-1', null);
    insertCloudFile.run('remote-1', DISCOVERED_AT);
    insertPhoto.run('undated-not-confirmed', 'remote-2', null);
    insertCloudFile.run('remote-2', 0);
    insertPhoto.run('undated-deleted', 'remote-3', null);
    insertPhoto.run('dated-in-cloud', 'remote-4', DISCOVERED_AT);
    insertCloudFile.run('remote-4', DISCOVERED_AT);

    database.exec(cloudAssetTable.statements.restoreUndatedCloudDeleted);

    const restoredPhotos = database.prepare(`SELECT asset_id FROM ${TABLE_NAME} WHERE status = 'synced'`).all();
    expect(restoredPhotos.map((row) => row.asset_id)).toEqual(['undated-in-cloud']);
    database.close();
  });
});
