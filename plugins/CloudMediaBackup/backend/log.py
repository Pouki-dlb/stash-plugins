import sys

# Log messages sent from a plugin instance are transmitted via stderr and are
# encoded with a prefix consisting of special character SOH, then the log
# level (one of i, w, e, or p - corresponding to info, warning, error and
# progress levels respectively), then special character STX.


def __prefix(levelChar):
    startLevelChar = b'\x01'
    endLevelChar = b'\x02'

    ret = startLevelChar + levelChar + endLevelChar
    return ret.decode()


def __log(levelChar, s):
    print(__prefix(levelChar) + s, file=sys.stderr, flush=True)


def LogInfo(s):
    __log(b'i', s)


def LogWarning(s):
    __log(b'w', s)


def LogError(s):
    __log(b'e', s)


def LogProgress(p):
    progress = min(max(0, p), 1)
    __log(b'p', str(progress))
