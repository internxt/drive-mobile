import { ThumbnailRequestCancelledError } from './errors';

export const MAX_CONCURRENT_THUMBNAIL_DOWNLOADS = 4;

interface PendingThumbnailTask {
  start: () => void;
  reject: (error: Error) => void;
}

export class CloudThumbnailQueue {
  private runningCount = 0;
  private readonly pendingTasks: PendingThumbnailTask[] = [];

  constructor(private readonly maxConcurrent: number = MAX_CONCURRENT_THUMBNAIL_DOWNLOADS) {}

  enqueue<T>(task: () => Promise<T>): { promise: Promise<T>; cancel: () => void } {
    let pendingTask: PendingThumbnailTask | undefined;

    const promise = new Promise<T>((resolve, reject) => {
      const start = () => {
        this.runningCount += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.runningCount -= 1;
            this.startNextPendingTask();
          });
      };
      pendingTask = { start, reject };
    });

    const queuedTask = pendingTask as PendingThumbnailTask;
    this.pendingTasks.push(queuedTask);
    this.startNextPendingTask();

    const cancel = () => {
      const pendingIndex = this.pendingTasks.indexOf(queuedTask);
      if (pendingIndex === -1) {
        return;
      }
      this.pendingTasks.splice(pendingIndex, 1);
      queuedTask.reject(new ThumbnailRequestCancelledError());
    };

    return { promise, cancel };
  }

  private startNextPendingTask() {
    while (this.runningCount < this.maxConcurrent && this.pendingTasks.length > 0) {
      const nextTask = this.pendingTasks.pop() as PendingThumbnailTask;
      nextTask.start();
    }
  }
}

export const cloudThumbnailQueue = new CloudThumbnailQueue();
