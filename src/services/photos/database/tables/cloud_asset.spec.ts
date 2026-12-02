import { DatabaseSync } from 'node:sqlite';
import cloudAssetTable from './cloud_asset';

const { statements, TABLE_NAME } = cloudAssetTable;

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

type CloudAssetRow = {
  remoteFileId: string;
  deviceId?: string;
  folderDate?: number;
  discoveredAt: number;
  uploadedAt: number;
};

const buildUpsertParams = ({
  remoteFileId,
  deviceId = DEVICE_ID,
  folderDate = INSIDE_MONTH,
  discoveredAt,
  uploadedAt,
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
  0,
  null,
  null,
  null,
  null,
  uploadedAt,
  0,
];

const upsertRow = (database: DatabaseSync, row: CloudAssetRow) => {
  database.prepare(statements.upsert).run(...buildUpsertParams(row));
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
