## HareScript
- In the WASM engine, a job (`CreateJob`) whose worker thread dies (eg. a crash) is now seen as finished with exit
  code -1, and `GetErrors()` reports a "Job worker died" error. Previously a parent waiting for such a job
  (eg. `WaitForPromise`, `job->Wait`) would wait forever.
