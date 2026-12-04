import { DatabaseSync } from 'node:sqlite';
import photoMonthSyncTable from './photo_month_sync';

const nullableColumnsOf = (createTable: string): string[] =>
  createTable
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[a-z_]+\s+(INTEGER|TEXT|REAL|BLOB)\s*,?$/.test(line))
    .map((line) => line.split(/\s+/)[0]);

describe('photo_month_sync schema', () => {
  test('when a nullable column exists, then it can also reach installs that predate it', () => {
    const declared = nullableColumnsOf(photoMonthSyncTable.statements.createTable);
    const migrated = photoMonthSyncTable.addedColumns.map((column) => column.name);

    expect(declared.length).toBeGreaterThan(0);
    expect(migrated.sort()).toEqual(declared.sort());
  });
});

const DEVICE_ID = 'device-1';
const YEAR = 2024;
const MONTH = 6;
const MONTH_FOLDER_UUID = 'month-uuid';
const FIRST_READ_AT = Date.UTC(2024, 8, 1);
const SECOND_READ_AT = Date.UTC(2024, 8, 2);
const NEWEST_CHANGE = Date.UTC(2024, 5, 20);
const OLDER_CHANGE = Date.UTC(2024, 5, 10);

const createDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(':memory:');
  database.exec(photoMonthSyncTable.statements.createTable);
  return database;
};

const markFullySynced = (
  database: DatabaseSync,
  fullySyncedAt: number,
  lastServerUpdatedAt: number | null,
  monthFolderUuid = MONTH_FOLDER_UUID,
) => {
  database
    .prepare(photoMonthSyncTable.statements.markFullySynced)
    .run(DEVICE_ID, YEAR, MONTH, monthFolderUuid, lastServerUpdatedAt, fullySyncedAt, fullySyncedAt);
};

const readMonth = (database: DatabaseSync) =>
  database.prepare(photoMonthSyncTable.statements.getOne).get(DEVICE_ID, YEAR, MONTH);

describe('photo_month_sync markFullySynced', () => {
  test('when a month is read in full, then it counts as just checked for changes and remembers the newest change seen', () => {
    const database = createDatabase();

    markFullySynced(database, FIRST_READ_AT, NEWEST_CHANGE);

    expect(readMonth(database)).toMatchObject({
      last_full_sync_at: FIRST_READ_AT,
      last_delta_check_at: FIRST_READ_AT,
      last_server_updated_at: NEWEST_CHANGE,
    });
  });

  test('when a month is read in full with an older newest change than the one stored, then the stored one is kept', () => {
    const database = createDatabase();
    markFullySynced(database, FIRST_READ_AT, NEWEST_CHANGE);

    markFullySynced(database, SECOND_READ_AT, OLDER_CHANGE);

    expect(readMonth(database)).toMatchObject({
      last_delta_check_at: SECOND_READ_AT,
      last_server_updated_at: NEWEST_CHANGE,
    });
  });

  test('when a month is read in full and nothing came back, then the stored newest change is kept', () => {
    const database = createDatabase();
    markFullySynced(database, FIRST_READ_AT, NEWEST_CHANGE);

    markFullySynced(database, SECOND_READ_AT, null);

    expect(readMonth(database)).toMatchObject({ last_server_updated_at: NEWEST_CHANGE });
  });

  test('when a month folder was recreated, then the stored newest change is replaced', () => {
    const database = createDatabase();
    markFullySynced(database, FIRST_READ_AT, NEWEST_CHANGE);

    markFullySynced(database, SECOND_READ_AT, OLDER_CHANGE, 'other-month-uuid');

    expect(readMonth(database)).toMatchObject({ last_server_updated_at: OLDER_CHANGE });
  });
});
