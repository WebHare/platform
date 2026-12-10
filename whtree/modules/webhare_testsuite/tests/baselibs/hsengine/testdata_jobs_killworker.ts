/** Ends the worker thread running this code (in a worker, process.exit only stops the worker thread) */
export function killWorker() {
  process.exit(42);
}
