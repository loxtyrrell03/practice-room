"""Small, revision-checked repertoire edits without a coach or a deadline.

The piece and its retry receipt live in the same atomic state document. Removed
pieces/sections retain their identities so notes, dates and started work survive.
"""
from __future__ import annotations

import copy
import hashlib
import json
import uuid


def active_piece(piece):
    return piece.get("active") is not False and piece.get("status") != "retired"


def _text(value, label, maximum=250, required=True):
    if not isinstance(value, str) or len(value) > maximum or (required and not value.strip()):
        raise ValueError(f"{label} must be {'non-empty ' if required else ''}text, up to {maximum} characters.")
    return value.strip()


def _identity(value, label):
    return _text(value, label, 120)


def _movements(piece, incoming):
    if not isinstance(incoming, list) or len(incoming) > 100:
        raise ValueError("Use a list of up to 100 named sections.")
    previous = piece.get("movements") or []
    archived = piece.get("archivedMovements") or []
    known = {m["id"]: m for m in previous + archived}
    seen, result = set(), []
    for row in incoming:
        if not isinstance(row, dict):
            raise ValueError("Each section needs a name.")
        mid = _identity(row["id"], "Section identity") if row.get("id") is not None else "section-" + uuid.uuid4().hex
        if mid in seen:
            raise ValueError("Each section needs a distinct identity.")
        seen.add(mid)
        movement = copy.deepcopy(known.get(mid, {"id": mid}))
        movement["title"] = _text(row.get("title"), "Section name")
        result.append(movement)
    # Retain identities referenced by saved notes, sessions or performance scope.
    piece["archivedMovements"] = [copy.deepcopy(m) for m in previous + archived if m["id"] not in seen]
    if set(m["id"] for m in previous) != seen and any("weight" in m.get("planning", {}) for m in result):
        total = sum(m.get("planning", {}).get("weight", 1) for m in result)
        for movement in result:
            plan = movement.setdefault("planning", {})
            plan["weight"] = plan.get("weight", 1) / total
    piece["movements"] = result


def update_repertoire(state, change):
    """Mutate the caller's private copy; validation/writing remain its owner."""
    if not isinstance(change, dict):
        raise ValueError("Invalid repertoire change.")
    request_id = _identity(change.get("requestId"), "Retry identity")
    action = change.get("action", "save")
    if action not in {"save", "archive", "restore"}:
        raise ValueError("Unknown repertoire action.")
    signature = hashlib.sha256(json.dumps(change, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    receipts = state.setdefault("repertoireRequests", {})
    if not isinstance(receipts, dict):
        raise ValueError("Saved repertoire receipts need attention. Existing data has been kept.")
    pieces = state.setdefault("pieces", [])
    if request_id in receipts:
        receipt = receipts[request_id]
        if receipt["signature"] != signature:
            raise ValueError("That retry identity was already used for different changes.")
        piece = next((p for p in pieces if p["id"] == receipt["pieceId"]), None)
        if piece is None:
            raise ValueError("The saved piece changed. Refresh your repertoire before continuing.")
        return {"piece": copy.deepcopy(piece), "created": receipt["created"], "replayed": True}
    pid = _identity(change["id"], "Piece identity") if change.get("id") is not None else "piece-" + uuid.uuid4().hex
    old = next((p for p in pieces if p["id"] == pid), None)
    if action == "save":
        if type(change.get("existing")) is not bool:
            raise ValueError("A piece save must identify whether it creates or edits a piece.")
        if change["existing"] and old is None:
            raise ValueError("This piece is no longer in your repertoire. Reload the saved piece before saving.")
        if not change["existing"] and old is not None:
            raise ValueError("This piece identity already exists. Reload the saved piece before saving.")
    revision = old.get("revision", 0) if old else 0
    if type(change.get("expectedRevision")) is not int or change["expectedRevision"] != revision:
        raise ValueError("This piece changed on another device. Reload the saved piece before saving.")
    piece = copy.deepcopy(old) if old else {"id": pid, "active": True, "movements": []}
    if action == "save":
        if old and not active_piece(old):
            raise ValueError("This piece is archived. Restore it before editing.")
        piece["title"] = _text(change.get("title"), "Piece title")
        # Existing short labels cannot hide a renamed piece throughout the app.
        if not old or old.get("title") != piece["title"]:
            piece["short"] = piece["title"]
        if "composer" in change:
            piece["composer"] = _text(change["composer"], "Composer", 160, False)
        for key in ("focus", "passTest"):
            if key in change:
                piece.setdefault("planning", {})[key] = _text(change[key], "Practice focus" if key == "focus" else "Progress check", 1000, False)
        if "movements" in change:
            _movements(piece, change["movements"])
        if not old:
            piece["statusPoints"] = [{"lead": "Added", "text": "Ready to practise; learning progress has not been assessed."},
                                     {"lead": "Next", "text": "Choose a section and note what needs your attention."}]
    else:
        if not old:
            raise ValueError("Unknown piece.")
        piece["active"] = action == "restore"
        if action == "archive":
            if piece.get("status") != "retired":
                piece["statusBeforeArchive"] = piece.get("status")
            piece["status"] = "retired"
        else:
            previous_status = piece.pop("statusBeforeArchive", None)
            if previous_status is not None and previous_status != "retired":
                piece["status"] = previous_status
            else:
                piece.pop("status", None)
    piece["revision"] = revision + 1
    if old is None:
        pieces.append(piece)
    else:
        pieces[pieces.index(old)] = piece
    receipts[request_id] = {"signature": signature, "pieceId": pid, "created": old is None}
    return {"piece": copy.deepcopy(piece), "created": old is None, "replayed": False}


USER_FIELDS = ("title", "short", "composer", "movements", "archivedMovements", "active", "status", "statusBeforeArchive")


def _editable(piece):
    return {**{k: piece.get(k) for k in USER_FIELDS},
            **{k: (piece.get("planning") or {}).get(k) for k in ("focus", "passTest")}}


def prepare_coach_repertoire(base, result):
    """Make a staged coach change invalidate an editor opened before it."""
    previous = {p["id"]: p for p in base.get("pieces", [])}
    # The dedicated Restore action owns archived repertoire. A coach that
    # rewrites its active list must neither erase nor revive these records.
    archived = {pid: p for pid, p in previous.items() if not active_piece(p)}
    if archived:
        result["pieces"] = [p for p in result.get("pieces", []) if p["id"] not in archived]
        result["pieces"].extend(copy.deepcopy(list(archived.values())))
    for piece in result.get("pieces", []):
        old = previous.get(piece["id"])
        if old and _editable(old) != _editable(piece):
            piece["revision"] = old.get("revision", 0) + 1
        elif old and "revision" in old:
            piece["revision"] = old["revision"]
    # Retry receipts belong to the user-edit workflow, never the model.
    if "repertoireRequests" in base:
        result["repertoireRequests"] = copy.deepcopy(base["repertoireRequests"])
    else:
        result.pop("repertoireRequests", None)
    return result


def protect_live_repertoire(base, current, merged):
    """Keep direct edits that arrived after a coach snapshot, retaining evidence."""
    previous = {p["id"]: p for p in base.get("pieces", [])}
    rows = {p["id"]: p for p in merged.get("pieces", [])}
    for piece in current.get("pieces", []):
        old = previous.get(piece["id"])
        changed = old is None or piece.get("revision", 0) != old.get("revision", 0)
        if not changed:
            continue
        target = rows.get(piece["id"])
        if target is None:
            merged.setdefault("pieces", []).append(copy.deepcopy(piece))
            continue
        # Keep the user's section order/names, while retaining new coach
        # evidence on those same identities. Membership edits alone may have
        # normalised weights, so their current weights remain authoritative.
        merged_movements = {m["id"]: m for m in target.get("movements", [])}
        current_movements = []
        structure_changed = old is None or {m["id"] for m in piece.get("movements", [])} != {m["id"] for m in old.get("movements", [])}
        for movement in piece.get("movements", []):
            combined = copy.deepcopy(merged_movements.get(movement["id"], movement))
            combined["title"] = movement["title"]
            if structure_changed:
                if "weight" in movement.get("planning", {}):
                    combined.setdefault("planning", {})["weight"] = movement["planning"]["weight"]
                elif isinstance(combined.get("planning"), dict):
                    combined["planning"].pop("weight", None)
            current_movements.append(combined)
        for field in (*USER_FIELDS, "revision"):
            if field in piece:
                target[field] = copy.deepcopy(piece[field])
            else:
                target.pop(field, None)
        if "movements" in piece:
            target["movements"] = current_movements
        for field in ("focus", "passTest"):
            if field in (piece.get("planning") or {}):
                target.setdefault("planning", {})[field] = piece["planning"][field]
            elif isinstance(target.get("planning"), dict):
                target["planning"].pop(field, None)
    if "repertoireRequests" in current:
        merged["repertoireRequests"] = copy.deepcopy(current["repertoireRequests"])
    else:
        merged.pop("repertoireRequests", None)
    return merged
