#!/usr/bin/env python3
"""Guard: the subscriptions every client opens must be multiplexed per meeting, never per user.

Hasura groups live-query subscribers into cohorts by the session variables that
the permissions of every table touched by the query reference. If any of them
references a per-user variable (X-Hasura-UserId, X-Hasura-LockedUserId, ...),
each connected user becomes its own cohort and Hasura re-runs the whole query
once per user on every poll: the cost becomes O(users) per poll, O(users^2) per
meeting.

This script walks the `bbb_client` select permissions of ROOT_TABLES (`v_user`
is the `user` root field used by Patched_UserListSubscription, RaisedHandUsers,
AudioOnlyUsers, GridUsers, ...), of every table that can be selected through
their relationships at any depth (`user { cameras { voice } }`), and of every
table referenced inside those filters (relationship paths and `_exists`), and
fails if any filter uses a session variable outside MEETING_SCOPED_VARS.

It reads the same files Hasura does: the ones `tables.yaml` includes, whatever
their names. A reachable table without metadata fails the check, because its
permission cannot be read.

Own-row data ("the current user can always see their own X") must be served
through `user_current` and its dedicated `v_user_current_*` views instead, or by a
subscription that only the users who need it open.
"""
import os
import sys

import yaml

# Tables whose root field every client of a meeting subscribes to
ROOT_TABLES = [
    "v_user",
    "v_user_camera",  # VideoStreams
    "v_user_reaction",  # getEmojisToRain
    "v_user_whiteboardWriteAccess",  # whiteboardWriteAccessSubscription
    "v_user_whiteboardCursorAccess",  # whiteboardCursorAccessSubscription
    "v_pres_annotation_history_curr",  # annotationHistoryStream
]
ROLE = "bbb_client"
# Variables whose value is the same for every subscriber of a meeting
# (or depends only on role / lock state), so they never split cohorts per user.
MEETING_SCOPED_VARS = {
    "x-hasura-meetingid",
    "x-hasura-notlockedinmeeting",
    "x-hasura-moderatorinmeeting",
    "x-hasura-presenterinmeeting",
}
BOOL_OPS = {"_and", "_or", "_not"}
# Relationships, as (table, relationship), that are inherently own-row only and that NO
# user-root subscription may select. They are skipped here but listed on every run so
# they are never forgotten. Do not add entries to make this check pass: move the data to
# user_current instead.
SKIPPED_RELATIONSHIPS = {
    ("v_user", "connectionStatus"): "self-only (userId + sessionToken); use user_current.connectionStatus",
}
# Relationships, as (table, relationship), whose target permission is checked but whose
# own relationships are not followed. Same rule: listed on every run, and no user-root
# subscription may select anything below them.
NOT_FOLLOWED_RELATIONSHIPS = {
    ("v_user", "meeting"): "v_meeting leads to per-user data (polls...); use the meeting root field",
}

here = os.path.dirname(os.path.abspath(__file__))
tables_dir = os.path.join(here, "..", "metadata", "databases", "BigBlueButton", "tables")
INCLUDE_PREFIX = "!include "


class MetadataError(Exception):
    pass


def included_files():
    """The table files Hasura loads: the `!include` entries of tables.yaml, in order."""
    index = os.path.join(tables_dir, "tables.yaml")
    try:
        with open(index) as f:
            entries = yaml.safe_load(f)
    except OSError as e:
        raise MetadataError(f"cannot read {index}: {e}")
    if not isinstance(entries, list) or not entries:
        raise MetadataError(f"{index} is not a list of !include entries")
    files = []
    for entry in entries:
        if not isinstance(entry, str) or not entry.startswith(INCLUDE_PREFIX):
            raise MetadataError(f"{index}: unsupported entry {entry!r} (expected \"!include <file>\")")
        files.append(entry[len(INCLUDE_PREFIX):].strip())
    return files


def load_tables():
    tables = {}
    for fname in included_files():
        path = os.path.join(tables_dir, fname)
        try:
            with open(path) as f:
                doc = yaml.safe_load(f)
        except OSError as e:
            raise MetadataError(f"cannot read {fname}, included by tables.yaml: {e}")
        if not isinstance(doc, dict) or not isinstance(doc.get("table"), dict) or "name" not in doc["table"]:
            raise MetadataError(f"{fname}, included by tables.yaml, does not declare a table")
        if doc["table"]["name"] in tables:
            raise MetadataError(
                f"table {doc['table']['name']} is declared twice: {tables[doc['table']['name']]['file']} and {fname}"
            )
        rels = {}
        for kind in ("object_relationships", "array_relationships"):
            for rel in doc.get(kind) or []:
                using = rel.get("using", {})
                remote = using.get("manual_configuration", {}).get("remote_table")
                if remote is None and isinstance(using.get("foreign_key_constraint_on"), dict):
                    remote = using["foreign_key_constraint_on"].get("table")
                # None: the target could not be resolved (e.g. foreign_key_constraint_on
                # given as a column name). It is reported if the relationship is reachable.
                rels[rel["name"]] = remote["name"] if isinstance(remote, dict) else None
        filt = None
        for perm in doc.get("select_permissions") or []:
            if perm.get("role") == ROLE:
                filt = perm.get("permission", {}).get("filter", {})
        tables[doc["table"]["name"]] = {"file": fname, "rels": rels, "filter": filt}
    return tables


def scan_filter(node, table, tables, out_vars, out_tables, out_unresolved):
    """Collect session variables, referenced tables and unresolved relationships from a boolean expression."""
    if isinstance(node, list):
        for item in node:
            scan_filter(item, table, tables, out_vars, out_tables, out_unresolved)
        return
    if isinstance(node, str):
        if node.lower().startswith("x-hasura-"):
            out_vars.add(node)
        return
    if not isinstance(node, dict):
        return
    for key, value in node.items():
        if key in BOOL_OPS:
            scan_filter(value, table, tables, out_vars, out_tables, out_unresolved)
        elif key == "_exists":
            target = value.get("_table", {}).get("name")
            if target:
                out_tables.add(target)
            # the _where is evaluated against the _exists table
            scan_filter(value.get("_where", {}), target, tables, out_vars, out_tables, out_unresolved)
        elif table in tables and tables[table]["rels"].get(key):
            remote = tables[table]["rels"][key]
            out_tables.add(remote)
            scan_filter(value, remote, tables, out_vars, out_tables, out_unresolved)
        elif table in tables and key in tables[table]["rels"]:
            # a relationship whose target is unknown: its permission cannot be checked
            out_unresolved.add((table, key, tables[table]["file"]))
            scan_filter(value, table, tables, out_vars, out_tables, out_unresolved)
        else:
            # column comparison: {"_eq": "X-Hasura-..."} etc.
            scan_filter(value, table, tables, out_vars, out_tables, out_unresolved)


def main():
    try:
        tables = load_tables()
    except MetadataError as e:
        print(f"ERROR: {e}")
        return 2
    absent = [name for name in ROOT_TABLES if name not in tables]
    if absent:
        print(f"ERROR: {', '.join(absent)} not among the tables included by tables.yaml in {tables_dir}")
        return 2

    # (table, follow): follow=True for tables that can be selected (the roots and everything
    # below their relationships, at any depth), so their relationships are walked too.
    # Tables only referenced inside a filter are checked, but nothing is selected from them.
    pending = [(name, True) for name in ROOT_TABLES]
    seen, followed, violations, unresolved, missing = set(), set(), [], set(), set()
    while pending:
        name, follow = pending.pop()
        info = tables.get(name)
        if info is None:
            # reachable, but none of the included files declares it: its permission is unknown
            missing.add(name)
            continue
        if name not in seen:
            seen.add(name)
            if info["filter"] is not None:
                found_vars, ref_tables = set(), set()
                scan_filter(info["filter"], name, tables, found_vars, ref_tables, unresolved)
                bad = sorted(v for v in found_vars if v.lower() not in MEETING_SCOPED_VARS)
                if bad:
                    violations.append((name, info["file"], bad))
                pending.extend((ref, False) for ref in ref_tables)
        # a table without a permission for ROLE cannot be selected: nothing below it either
        if not follow or name in followed or info["filter"] is None:
            continue
        followed.add(name)
        for rel, remote in info["rels"].items():
            if (name, rel) in SKIPPED_RELATIONSHIPS:
                continue
            if remote is None:
                unresolved.add((name, rel, info["file"]))
                continue
            pending.append((remote, (name, rel) not in NOT_FOLLOWED_RELATIONSHIPS))

    for (table, rel), why in SKIPPED_RELATIONSHIPS.items():
        print(f"NOTE: {table}.{rel} is not checked ({why}); never select it in a user-root subscription.")
    for (table, rel), why in NOT_FOLLOWED_RELATIONSHIPS.items():
        print(f"NOTE: relationships below {table}.{rel} are not checked ({why}); never select them in a user-root subscription.")
    print(f"Checked {len(seen)} tables reachable from {', '.join(ROOT_TABLES)} ({ROLE}): {', '.join(sorted(seen))}")
    failed = False
    if missing:
        failed = True
        print()
        print("ERROR: tables reachable from these roots have no metadata among the files included")
        print("by tables.yaml, so their permission cannot be checked.")
        for name in sorted(missing):
            print(f"  - {name}")
    if unresolved:
        failed = True
        print()
        print("ERROR: cannot resolve the target table of relationships reachable from these roots.")
        print("Declare them with manual_configuration so their permission can be checked.")
        for table, rel, fname in sorted(unresolved):
            print(f"  - {table}.{rel} ({fname})")
    if violations:
        failed = True
        print()
        print("ERROR: per-user session variables found in permissions reachable from these roots.")
        print("Every connected user becomes a separate Hasura cohort and the query is")
        print("re-executed once per user on every poll. Serve own-row data through user_current")
        print("(v_user_current_* views) instead.")
        for name, fname, bad in violations:
            print(f"  - {name} ({fname}): {', '.join(bad)}")
    if failed:
        return 1
    print("OK: these subscriptions stay multiplexed per meeting.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
