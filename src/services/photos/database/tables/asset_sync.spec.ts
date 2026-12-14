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
