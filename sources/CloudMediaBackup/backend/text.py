"""Readable sizes and durations for the logs."""


def number(value, digits):
    return ("%%.%df" % digits) % value


def _scale(count):
    value = float(count)
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if value < 1024 or unit == "TiB":
            return value, unit
        value /= 1024


def size(count):
    """Same units and same decimals as Stash."""
    value, unit = _scale(count)
    shown = number(value, 1 if unit in ("GiB", "TiB") else 0)
    return "%s %s" % (shown[:-2] if shown.endswith(".0") else shown, unit)


def speed(per_second):
    # One more decimal than for sizes: a speed is often just a few MiB/s.
    value, unit = _scale(per_second)
    return "%s %s/s" % (number(value, 1), unit)


def duration(seconds):
    if seconds < 10:
        return number(seconds, 1) + "s"
    seconds = int(round(seconds))
    hours, minutes, seconds = seconds // 3600, seconds % 3600 // 60, seconds % 60
    if hours:
        return "%dh %02dm" % (hours, minutes)
    if minutes:
        return "%dm %02ds" % (minutes, seconds)
    return "%ds" % seconds


def count(n, singular, plural=None):
    return "%d %s" % (n, singular if n == 1 else plural or singular + "s")
