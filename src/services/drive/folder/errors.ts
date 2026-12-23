export class FolderReadError extends Error {
  constructor(
    public readonly folderPath: string,
    public readonly cause: unknown,
  ) {
    super(`Could not read a folder: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'FolderReadError';
  }
}
