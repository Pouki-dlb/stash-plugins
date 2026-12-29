"""What the engine expects from a destination.

Remote paths are relative to the backup folder and use "/".
"""


class DestinationError(Exception):
    pass


class DestinationLost(DestinationError):
    """The destination no longer responds at all: no point in trying the rest."""


class Transfer:
    """An upload in progress. `poll` updates `sent` and returns True once it is done."""

    sent = 0
    error = None

    def poll(self):
        raise NotImplementedError

    def cancel(self):
        raise NotImplementedError


class Destination:
    # Identifies the destination in the registry.
    key = ""

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def list(self):
        """{path: size} of all the files that are there."""
        raise NotImplementedError

    def space(self):
        """{"total", "used", "free"} in bytes, values left out if unknown."""
        raise NotImplementedError

    def account_url(self):
        """Web page of the account, None if unknown."""
        return None

    def upload(self, local, remote):
        """Starts an upload and returns a Transfer."""
        raise NotImplementedError

    def move(self, source, target):
        raise NotImplementedError

    def delete(self, remote):
        raise NotImplementedError

    def remove_empty_dir(self, remote):
        raise NotImplementedError
