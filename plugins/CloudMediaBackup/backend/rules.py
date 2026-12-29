"""The rules.json file: rules, individual choices and options.

The GraphQL filters are compiled by the interface; here they are only
validated.
"""

KINDS = ("scene", "gallery")
MARKS = ("always", "never")

DEFAULT_OPTIONS = {
    # Add the galleries linked to the selected scenes, and the other way around.
    "linked_galleries": False,
    "linked_scenes": False,
    # .funscript, .srt and .vtt files stored next to a scene.
    "sidecars": True,
    # Every version of a scene, not just its primary file.
    "all_files": False,
}


class RulesError(Exception):
    pass


def empty():
    return {"version": 1, "rules": [], "marks": {k: {} for k in KINDS}, "options": dict(DEFAULT_OPTIONS)}


def normalize(raw):
    """Validates a document and fills in its default values.

    Anything unexpected is an error: a misread rule could otherwise empty the
    selection, and so ask for the removal of the whole backup.
    """
    if not isinstance(raw, dict) or raw.get("version") != 1:
        raise RulesError("unknown rules format")

    doc = empty()
    unknown = set(raw.get("options") or {}) - set(DEFAULT_OPTIONS)
    if unknown:
        raise RulesError("unknown option: %s" % ", ".join(sorted(unknown)))
    doc["options"].update(raw.get("options") or {})

    for kind in KINDS:
        for item_id, mark in ((raw.get("marks") or {}).get(kind) or {}).items():
            if mark not in MARKS or not str(item_id).isdigit():
                raise RulesError("invalid individual choice: %s %s" % (kind, item_id))
            doc["marks"][kind][str(item_id)] = mark

    for index, rule in enumerate(raw.get("rules") or []):
        name = rule.get("name") or "Rule %d" % (index + 1)
        if rule.get("action") not in ("include", "exclude"):
            raise RulesError("%s: invalid action" % name)
        filters = rule.get("filters") or {}
        if not filters or set(filters) - set(KINDS):
            raise RulesError("%s: no valid content type" % name)
        if any(not isinstance(f, dict) for f in filters.values()):
            raise RulesError("%s: invalid filter" % name)
        for field in ("larger_than", "smaller_than"):  # in bytes: Stash cannot filter by size
            size = rule.get(field)
            if size is not None and (isinstance(size, bool) or not isinstance(size, int) or size <= 0):
                raise RulesError("%s: %s must be a positive whole number" % (name, field))
        clean = dict(rule)
        clean.update(name=name, enabled=rule.get("enabled", True), filters=filters)
        doc["rules"].append(clean)
    return doc
