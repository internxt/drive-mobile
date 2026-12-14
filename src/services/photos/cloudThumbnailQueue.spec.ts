import { CloudThumbnailQueue } from './cloudThumbnailQueue';
import { ThumbnailRequestCancelledError } from './errors';

const createControlledTask = () => {
  let resolveTask!: (value: string) => void;
  let rejectTask!: (error: Error) => void;
  const run = jest.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        resolveTask = resolve;
        rejectTask = reject;
      }),
  );
  return { run, resolve: (value: string) => resolveTask(value), reject: (error: Error) => rejectTask(error) };
};

const flushPromises = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('CloudThumbnailQueue', () => {
  test('when more tasks are queued than the limit, then only the limit runs at once', () => {
    const queue = new CloudThumbnailQueue(2);
    const tasks = [createControlledTask(), createControlledTask(), createControlledTask()];

    tasks.forEach((task) => queue.enqueue(task.run));

    expect(tasks[0].run).toHaveBeenCalledTimes(1);
    expect(tasks[1].run).toHaveBeenCalledTimes(1);
    expect(tasks[2].run).not.toHaveBeenCalled();
  });

  test('when a running task finishes, then the next pending task starts', async () => {
    const queue = new CloudThumbnailQueue(1);
    const first = createControlledTask();
    const second = createControlledTask();

    const { promise } = queue.enqueue(first.run);
    queue.enqueue(second.run);
    first.resolve('first');
    await promise;
    await flushPromises();

    expect(second.run).toHaveBeenCalledTimes(1);
  });

  test('when a running task fails, then its promise rejects and the next pending task starts', async () => {
    const queue = new CloudThumbnailQueue(1);
    const first = createControlledTask();
    const second = createControlledTask();

    const { promise } = queue.enqueue(first.run);
    queue.enqueue(second.run);
    first.reject(new Error('network error'));

    await expect(promise).rejects.toThrow('network error');
    await flushPromises();
    expect(second.run).toHaveBeenCalledTimes(1);
  });

  test('when several tasks are pending, then the most recently queued one starts first', async () => {
    const queue = new CloudThumbnailQueue(1);
    const running = createControlledTask();
    const older = createControlledTask();
    const newer = createControlledTask();

    const { promise } = queue.enqueue(running.run);
    queue.enqueue(older.run);
    queue.enqueue(newer.run);
    running.resolve('done');
    await promise;
    await flushPromises();

    expect(newer.run).toHaveBeenCalledTimes(1);
    expect(older.run).not.toHaveBeenCalled();
  });

  test('when a pending task is cancelled, then it never runs and its promise rejects as cancelled', async () => {
    const queue = new CloudThumbnailQueue(1);
    const running = createControlledTask();
    const pending = createControlledTask();

    const { promise: runningPromise } = queue.enqueue(running.run);
    const { promise, cancel } = queue.enqueue(pending.run);
    const cancellation = expect(promise).rejects.toBeInstanceOf(ThumbnailRequestCancelledError);
    cancel();
    running.resolve('done');
    await runningPromise;
    await flushPromises();

    await cancellation;
    expect(pending.run).not.toHaveBeenCalled();
  });

  test('when a running task is cancelled, then it still completes normally', async () => {
    const queue = new CloudThumbnailQueue(1);
    const running = createControlledTask();

    const { promise, cancel } = queue.enqueue(running.run);
    cancel();
    running.resolve('done');

    await expect(promise).resolves.toBe('done');
  });
});
