# Testing phone calls locally

Set `TELEPHONY_PROVIDER=emulator` in a development process. The emulator
allocates numbers and handles calls in memory. Tests can connect to its media
socket to play both ends of a call.

Leave `TELEPHONY_PROVIDER` unset in production. The emulator requires a
development process, and external calling is deferred.
