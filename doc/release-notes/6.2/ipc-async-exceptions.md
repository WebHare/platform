## Breaking changes

### Exceptions in asynchronous HareScript IPC calls reject their promise
With `autothrow` enabled on an IPC link, an exception reply received by `AsyncReceiveMessage` or `AsyncDoRequest` was
thrown from whatever code was waiting at that moment (eg. a `WaitForPromise` for another promise), and further
asynchronous reads on the link failed with 'Only one asynchronous read operation permitted at a time'. It now rejects
the promise returned by that call, and the link can be read again. This includes `AsyncReceiveMessage(DEFAULT DATETIME)`
when the exception was already waiting: it used to throw directly from that call, and now returns a rejected promise.
Code that handles these errors with a `TRY`/`CATCH` around the `AWAIT` of that promise, or with `OnError`, keeps
working. Code that relied on the exception escaping elsewhere needs to handle the rejection instead.

`DoRequest` and `AsyncDoRequest` now check whether a reply belongs to the request before throwing the exception it
carries. An exception reply to another (eg. an earlier, cancelled) request fails with 'Received a reply to message ...'
instead of with that reply's exception.

Closing an IPC port now cancels a pending `AsyncAccept` on it, whose promise is then rejected as cancelled.
