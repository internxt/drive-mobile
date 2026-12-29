export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kilobytes = (bytes / 1024).toFixed(1);
    if (kilobytes === '1024.0') {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${kilobytes} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    const megabytes = (bytes / (1024 * 1024)).toFixed(1);
    if (megabytes === '1024.0') {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }
    return `${megabytes} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};;
