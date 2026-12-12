#!/usr/bin/env python3
"""
Deterministic, idempotent Supabase Cloud -> TrueNAS PostgreSQL & Storage
reconciliation tool for LE-SOFT.

Uses ONLY Python 3 standard library so it runs directly on TrueNAS SCALE,
Windows, or Linux containers with zero external pip dependencies.

What it reconciles from an export directory (`tables/*.json`, `storage/...`):
  1. Accounting groups & user_groups (name-based ID mapping, non-destructive)
  2. Users (inserts missing SB users like `akib` with valid bcrypt hashes;
     never clobbers existing valid TrueNAS `$2a$/$2b$/$2y$` hashes)
  3. Reference masters (`units`, `stock_groups`, `ledgers` mapped to TN group_id,
     `products`, `product_model_rules`, `product_attributes`,
     `product_attribute_values`, `stock_items`, `permission_levels`)
  4. Customers (`billing_customers`: deduplicates by phone then name so
     e.g. Dr. Shahriar Rahman / test never duplicate; preserves unique IDs like
     Shahin=35, fghjkl=36, aaa=37, Zakariya=41)
  5. Historical Retail & Procurement (`bills`, `bill_items`, `purchase_bills`,
     `purchase_bill_items`, `damaged_goods`, `purchase_requisitions`,
     `purchase_requisition_items`, `purchase_requisition_quotes`,
     `purchase_requisition_approvals`, `purchase_requisition_status_history`)
  6. MAKE Costing Requests & Orders (`RQ-000014` insert, `RQ-000006` newer
     priced update while preserving newer TN `RQ-000013`; `make_orders` 38/44/46
     financial/salesman/customer reconciliation without clobbering TN order 47;
     `make_order_payments` 6/11/15 insert while keeping TN 13; `make_order_updates`
     stage label restoration for 33/39..47/60..62 without clobbering 128/129)
  7. Internal messages (remapping sender/receiver IDs to TrueNAS user IDs) &
     historical `system_audit_log` rows (preserving TN 1..3 and adding SB 19..128)
  8. Synchronizes all public SERIAL/BIGSERIAL sequences to MAX(id).
  9. Optionally uploads missing files from `storage/make-order-files/...` to
     the TrueNAS encrypted storage server (`POST /upload`).
"""

from __future__ import annotations

import argparse
import csv
import json
import mimetypes
import os
import re
import shlex
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

BCRYPT_HASH_RE = re.compile(r"^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$")


def is_valid_bcrypt_hash(value: Any) -> bool:
    """Return True if value is a well-formed 60-char bcrypt hash ($2a$/$2b$/$2y$)."""
    return isinstance(value, str) and bool(BCRYPT_HASH_RE.match(value.strip()))


def load_auth_users_export(auth_path: Path) -> tuple[dict[str, str], dict[str, Any]]:
    """
    Load (email, encrypted_password) pairs from a Supabase Cloud auth.users JSON or CSV export.
    Never logs or returns hash values in metadata.
    """
    if not auth_path.exists():
        raise FileNotFoundError(f"Auth export file not found: {auth_path}")

    rows: list[dict[str, Any]]
    suffix = auth_path.suffix.lower()
    if suffix == ".csv":
        with auth_path.open("r", encoding="utf-8-sig", newline="") as fh:
            rows = [dict(r) for r in csv.DictReader(fh)]
    else:
        raw = json.loads(auth_path.read_text(encoding="utf-8-sig"))
        if isinstance(raw, list):
            rows = [r for r in raw if isinstance(r, dict)]
        elif isinstance(raw, dict):
            container = raw.get("rows") or raw.get("users") or raw.get("data")
            if not isinstance(container, list):
                raise ValueError("Unsupported JSON auth export structure; expected array or {rows/users/data}.")
            rows = [r for r in container if isinstance(r, dict)]
        else:
            raise ValueError("Unsupported JSON auth export root type.")

    hashes_by_email: dict[str, str] = {}
    ignored_empty_hash_emails: list[str] = []
    for idx, row in enumerate(rows):
        email = str(row.get("email") or "").strip().lower()
        if not email:
            raise ValueError(f"Auth export row {idx} is missing email.")
        raw_hash = str(row.get("encrypted_password") or row.get("password_hash") or "").strip()
        if not raw_hash:
            ignored_empty_hash_emails.append(email)
            continue
        if not is_valid_bcrypt_hash(raw_hash):
            raise ValueError(f"Auth export row for email '{email}' has an invalid or non-bcrypt hash.")
        prev = hashes_by_email.get(email)
        if prev is not None and prev != raw_hash:
            raise ValueError(f"Conflicting duplicate email entries in auth export for '{email}'.")
        hashes_by_email[email] = raw_hash

    return hashes_by_email, {
        "rows_parsed": len(rows),
        "valid_hash_emails": len(hashes_by_email),
        "ignored_empty_hash_emails": ignored_empty_hash_emails,
    }


def sql_literal(val: Any, col_type: str | None = None) -> str:
    if val is None:
        return "NULL"
    if col_type == "jsonb":
        encoded = json.dumps(val, ensure_ascii=False)
        return "'" + encoded.replace("'", "''") + "'::jsonb"
    if col_type == "text[]":
        if not isinstance(val, list):
            val = []
        items = ", ".join(sql_literal(str(x)) for x in val)
        return f"ARRAY[{items}]::text[]"
    if col_type == "text":
        return "'" + str(val).replace("'", "''") + "'::text"
    if isinstance(val, bool):
        return "TRUE" if val else "FALSE"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, (dict, list)):
        if col_type is None and isinstance(val, list) and all(isinstance(x, str) for x in val):
            encoded = json.dumps(val, ensure_ascii=False)
            return "'" + encoded.replace("'", "''") + "'::jsonb"
        encoded = json.dumps(val, ensure_ascii=False)
        return "'" + encoded.replace("'", "''") + "'::jsonb"
    return "'" + str(val).replace("'", "''") + "'"


def norm_phone(p: Any) -> str:
    if not p:
        return ""
    s = "".join(ch for ch in str(p).strip() if ch.isdigit())
    return s


def norm_name(n: Any) -> str:
    if not n:
        return ""
    return " ".join(str(n).strip().lower().split())


def load_export_table(export_dir: Path, table: str) -> list[dict[str, Any]]:
    p = export_dir / "tables" / f"{table}.json"
    if not p.exists():
        return []
    with p.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    return data if isinstance(data, list) else []


SNAPSHOT_SQL = """
SELECT json_build_object(
    'groups', COALESCE((SELECT json_agg(row_to_json(x)) FROM public.groups x), '[]'::json),
    'user_groups', COALESCE((SELECT json_agg(row_to_json(x)) FROM public.user_groups x), '[]'::json),
    'users', COALESCE((SELECT json_agg(json_build_object(
        'id', id, 'username', username, 'role', role, 'group_id', group_id,
        'email', email, 'is_active', is_active,
        'has_bcrypt', (password_hash ~ '^\\$2[aby]\\$')
    )) FROM public.users), '[]'::json),
    'billing_customers', COALESCE((SELECT json_agg(json_build_object('id', id, 'name', name, 'phone', phone)) FROM public.billing_customers), '[]'::json),
    'units', COALESCE((SELECT json_agg(row_to_json(x)) FROM public.units x), '[]'::json),
    'stock_groups', COALESCE((SELECT json_agg(row_to_json(x)) FROM public.stock_groups x), '[]'::json),
    'ledgers', COALESCE((SELECT json_agg(json_build_object('id', id, 'name', name, 'group_id', group_id)) FROM public.ledgers), '[]'::json),
    'products', COALESCE((SELECT json_agg(json_build_object('id', id, 'name', name, 'sku', sku)) FROM public.products), '[]'::json),
    'bills', COALESCE((SELECT json_agg(json_build_object('id', id, 'invoice_number', invoice_number)) FROM public.bills), '[]'::json),
    'make_products', COALESCE((SELECT json_agg(json_build_object('id', id, 'product_code', product_code, 'product_name', product_name)) FROM public.make_products), '[]'::json),
    'make_costing_requests', COALESCE((SELECT json_agg(json_build_object('id', id, 'request_number', request_number, 'status', status, 'updated_at', updated_at)) FROM public.make_costing_requests), '[]'::json),
    'make_costing_request_items', COALESCE((SELECT json_agg(json_build_object('id', id, 'request_id', request_id, 'status', status, 'updated_at', updated_at)) FROM public.make_costing_request_items), '[]'::json),
    'make_orders', COALESCE((SELECT json_agg(json_build_object('id', id, 'order_number', order_number, 'status', status, 'money_received', money_received, 'customer_id', customer_id, 'salesman_id', salesman_id, 'updated_at', updated_at)) FROM public.make_orders), '[]'::json),
    'make_order_payments', COALESCE((SELECT json_agg(json_build_object('id', id, 'order_id', order_id, 'amount', amount)) FROM public.make_order_payments), '[]'::json),
    'make_order_updates', COALESCE((SELECT json_agg(json_build_object('id', id, 'order_id', order_id, 'status', status, 'stage', stage)) FROM public.make_order_updates), '[]'::json),
    'permission_levels', COALESCE((SELECT json_agg(json_build_object('id', id, 'feature_key', feature_key)) FROM public.permission_levels), '[]'::json),
    'system_audit_log', COALESCE((SELECT json_agg(json_build_object('id', id)) FROM public.system_audit_log), '[]'::json)
);
"""


def run_psql(pg_cmd: list[str], sql: str) -> str:
    proc = subprocess.run(
        pg_cmd,
        input=sql,
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"psql failed (rc={proc.returncode}): {proc.stderr.strip() or proc.stdout.strip()}")
    return proc.stdout


def build_insert_sql(table: str, rows: list[dict[str, Any]], conflict_col: str | None = "id",
                     col_types: dict[str, str] | None = None,
                     row_transform=None,
                     on_conflict_action: str = "DO NOTHING") -> list[str]:
    stmts: list[str] = []
    col_types = col_types or {}
    for raw in rows:
        row = row_transform(dict(raw)) if row_transform else dict(raw)
        if not row:
            continue
        cols = list(row.keys())
        col_list = ", ".join(f'"{c}"' for c in cols)
        val_list = ", ".join(sql_literal(row[c], col_types.get(c)) for c in cols)
        if conflict_col:
            stmts.append(f"INSERT INTO public.{table} ({col_list}) VALUES ({val_list}) ON CONFLICT ({conflict_col}) {on_conflict_action};")
        else:
            stmts.append(f"INSERT INTO public.{table} ({col_list}) VALUES ({val_list});")
    return stmts


def generate_reconciliation_sql(
    export_dir: Path,
    tn: dict[str, Any],
    dry_run: bool = False,
    auth_hashes_by_email: dict[str, str] | None = None,
    require_active_auth_coverage: bool = False,
    skip_inactive_users: bool = False,
) -> tuple[str, dict[str, Any]]:
    lines: list[str] = [
        "-- Generated deterministically by scripts/reconcile-supabase-export.py",
        "BEGIN;",
        "SET LOCAL lock_timeout = '10s';",
    ]
    summary: dict[str, Any] = {"actions": []}

    # 1. Map groups by exact lowercase name (SB 49..60 -> TN 1..12)
    sb_groups = load_export_table(export_dir, "groups")
    tn_group_by_name = {norm_name(g["name"]): g["id"] for g in tn["groups"]}
    group_id_map: dict[int, int] = {}
    for g in sb_groups:
        k = norm_name(g["name"])
        if k in tn_group_by_name:
            group_id_map[int(g["id"])] = int(tn_group_by_name[k])
    summary["group_id_map"] = group_id_map

    # 2. Map user_groups by normalized trimmed lowercase name
    sb_user_groups = load_export_table(export_dir, "user_groups")
    tn_ug_by_name = {norm_name(g["name"]): g["id"] for g in tn["user_groups"]}
    ug_id_map: dict[int, int] = {}
    for ug in sb_user_groups:
        k = norm_name(ug["name"])
        if k == "admin" and "admin full access" in tn_ug_by_name:
            ug_id_map[int(ug["id"])] = int(tn_ug_by_name["admin full access"])
        elif k in tn_ug_by_name:
            ug_id_map[int(ug["id"])] = int(tn_ug_by_name[k])
        else:
            clean_row = dict(ug)
            clean_row["name"] = str(ug["name"]).strip()
            lines.extend(build_insert_sql("user_groups", [clean_row], conflict_col="name", col_types={"permissions": "jsonb"}))
    summary["user_group_id_map"] = ug_id_map

    # 3. Users: keep existing TrueNAS users & hashes; add missing SB users (e.g. akib)
    sb_users = load_export_table(export_dir, "users")
    tn_user_by_uname = {norm_name(u["username"]): u for u in tn["users"]}
    sb_uid_to_tn_uid: dict[int, int] = {}
    missing_sb_users: list[dict[str, Any]] = []
    upgraded_tn_ids: set[int] = set()
    auth_hashes_by_email = auth_hashes_by_email or {}

    for u in sb_users:
        un = norm_name(u["username"])
        if un in tn_user_by_uname:
            tn_u = tn_user_by_uname[un]
            tn_id = int(tn_u["id"])
            sb_uid_to_tn_uid[int(u["id"])] = tn_id
            # Upgrade placeholder hash on TN if SB actually had a valid bcrypt hash
            if not tn_u.get("has_bcrypt") and is_valid_bcrypt_hash(u.get("password_hash")):
                if not (skip_inactive_users and not tn_u.get("is_active")):
                    lines.append(
                        f"UPDATE public.users SET password_hash = {sql_literal(str(u['password_hash']).strip())} "
                        f"WHERE id = {tn_id} AND password_hash = 'managed_by_supabase_auth';"
                    )
                    upgraded_tn_ids.add(tn_id)
        else:
            # Insert missing user (let sequence allocate TN ID so no sequence collision)
            ug_tn = ug_id_map.get(int(u["group_id"])) if u.get("group_id") is not None else None
            ins = {k: v for k, v in u.items() if k != "id"}
            ins["group_id"] = ug_tn
            sb_email = str(ins.get("email") or "").strip().lower()
            if not is_valid_bcrypt_hash(ins.get("password_hash")) and sb_email in auth_hashes_by_email:
                ins["password_hash"] = auth_hashes_by_email[sb_email]
            # Avoid auth_id collision just in case
            lines.extend(build_insert_sql("users", [ins], conflict_col="username"))
            missing_sb_users.append(u)
            summary["actions"].append(f"insert_missing_user:{u['username']}(sb_id={u['id']})")

    # 3b. Option A Auth Import: preserve existing staff passwords from Supabase auth.users export
    # strictly by verified lowercase email; never overwrite valid hashes or change is_active.
    auth_summary: dict[str, Any] = {
        "matched_active_usernames": [],
        "matched_inactive_usernames": [],
        "skipped_inactive_usernames": [],
        "skipped_existing_bcrypt": [],
        "unmatched_active_tn_users": [],
    }
    for tu in tn["users"]:
        tn_id = int(tu["id"])
        tn_uname = str(tu.get("username") or "")
        tn_email = str(tu.get("email") or "").strip().lower()
        if tn_id in upgraded_tn_ids:
            continue
        if skip_inactive_users and not tu.get("is_active"):
            auth_summary["skipped_inactive_usernames"].append(tn_uname)
            continue
        if tu.get("has_bcrypt"):
            if tn_email and tn_email in auth_hashes_by_email:
                auth_summary["skipped_existing_bcrypt"].append(tn_uname)
            continue
        if tn_email and tn_email in auth_hashes_by_email:
            lines.append(
                f"UPDATE public.users SET password_hash = {sql_literal(auth_hashes_by_email[tn_email])} "
                f"WHERE id = {tn_id} AND password_hash = 'managed_by_supabase_auth';"
            )
            upgraded_tn_ids.add(tn_id)
            if tu.get("is_active"):
                auth_summary["matched_active_usernames"].append(tn_uname)
            else:
                auth_summary["matched_inactive_usernames"].append(tn_uname)
        elif tu.get("is_active"):
            auth_summary["unmatched_active_tn_users"].append({"id": tn_id, "username": tn_uname, "email": tn_email})

    summary["auth_import"] = auth_summary
    if require_active_auth_coverage and auth_summary["unmatched_active_tn_users"]:
        missing_names = [u["username"] for u in auth_summary["unmatched_active_tn_users"]]
        raise ValueError(f"Active TrueNAS users missing Option A bcrypt coverage: {missing_names}")

    # Build helper SQL expression string for SB user IDs (handles newly inserted users like akib dynamically!)
    def resolve_user_sql(sb_uid: Any) -> str:
        if sb_uid is None:
            return "NULL"
        uid_int = int(sb_uid)
        if uid_int in sb_uid_to_tn_uid:
            return str(sb_uid_to_tn_uid[uid_int])
        for u in sb_users:
            if int(u["id"]) == uid_int:
                return f"(SELECT id FROM public.users WHERE lower(username) = {sql_literal(norm_name(u['username']))} LIMIT 1)"
        return "NULL"

    # 4. Units & Stock Groups
    lines.extend(build_insert_sql("units", load_export_table(export_dir, "units"), conflict_col="id"))
    sb_sg = load_export_table(export_dir, "stock_groups")
    # Insert parents before children
    sg_roots = [r for r in sb_sg if r.get("parent_id") is None]
    sg_children = [r for r in sb_sg if r.get("parent_id") is not None]
    lines.extend(build_insert_sql("stock_groups", sg_roots + sg_children, conflict_col="id"))

    # 5. Ledgers (remap SB group_id -> TN group_id)
    def tx_ledger(r: dict[str, Any]) -> dict[str, Any]:
        if r.get("group_id") is not None:
            r["group_id"] = group_id_map.get(int(r["group_id"]), r["group_id"])
        return r
    lines.extend(build_insert_sql("ledgers", load_export_table(export_dir, "ledgers"), conflict_col="id", row_transform=tx_ledger))

    # 6. Products
    lines.extend(build_insert_sql(
        "products",
        load_export_table(export_dir, "products"),
        conflict_col="id",
        col_types={"image_gallery": "jsonb", "specs": "jsonb"},
    ))

    # 7. Product Model Rules, Product Attributes, Product Attribute Values, Stock Items
    lines.extend(build_insert_sql("product_model_rules", load_export_table(export_dir, "product_model_rules"), conflict_col="id"))
    lines.extend(build_insert_sql(
        "product_attributes",
        load_export_table(export_dir, "product_attributes"),
        conflict_col="id",
        col_types={"options": "jsonb"},
    ))
    lines.extend(build_insert_sql(
        "product_attribute_values",
        load_export_table(export_dir, "product_attribute_values"),
        conflict_col="product_id, attribute_id",
    ))
    lines.extend(build_insert_sql("stock_items", load_export_table(export_dir, "stock_items"), conflict_col="id"))

    # 8. Billing Customers deduplicated by phone then normalized name
    sb_custs = load_export_table(export_dir, "billing_customers")
    tn_cust_by_phone = {norm_phone(c["phone"]): int(c["id"]) for c in tn["billing_customers"] if norm_phone(c["phone"])}
    tn_cust_by_name = {norm_name(c["name"]): int(c["id"]) for c in tn["billing_customers"] if norm_name(c["name"])}
    tn_cust_ids = {int(c["id"]) for c in tn["billing_customers"]}
    cust_id_map: dict[int, int] = {}
    for c in sb_custs:
        cid = int(c["id"])
        ph = norm_phone(c.get("phone"))
        nm = norm_name(c.get("name"))
        if ph and ph in tn_cust_by_phone:
            cust_id_map[cid] = tn_cust_by_phone[ph]
        elif nm and nm in tn_cust_by_name:
            cust_id_map[cid] = tn_cust_by_name[nm]
        elif cid not in tn_cust_ids:
            cust_id_map[cid] = cid
            lines.extend(build_insert_sql("billing_customers", [c], conflict_col="id"))
            summary["actions"].append(f"insert_customer:{c.get('name')}(id={cid})")
        else:
            # Rare ID collision with different customer -> let sequence allocate
            ins = {k: v for k, v in c.items() if k != "id"}
            lines.extend(build_insert_sql("billing_customers", [ins], conflict_col=None))
    summary["customer_id_map"] = cust_id_map

    # 9. Bills & Bill Items & Purchase Bills & Purchase Bill Items & Damaged Goods
    def tx_bill(r: dict[str, Any]) -> dict[str, Any]:
        if r.get("customer_id") is not None:
            r["customer_id"] = cust_id_map.get(int(r["customer_id"]), r["customer_id"])
        return r
    lines.extend(build_insert_sql("bills", load_export_table(export_dir, "bills"), conflict_col="invoice_number", row_transform=tx_bill))
    lines.extend(build_insert_sql("bill_items", load_export_table(export_dir, "bill_items"), conflict_col="id", col_types={"customization": "jsonb"}))
    lines.extend(build_insert_sql("purchase_bills", load_export_table(export_dir, "purchase_bills"), conflict_col="id"))
    lines.extend(build_insert_sql("purchase_bill_items", load_export_table(export_dir, "purchase_bill_items"), conflict_col="id"))
    lines.extend(build_insert_sql("damaged_goods", load_export_table(export_dir, "damaged_goods"), conflict_col="id"))

    # 10. Purchase Requisitions & children (cast actor columns to text)
    pr_text_cols = {
        "approved_by": "text",
        "purchased_by": "text",
        "created_by": "text",
        "updated_by": "text",
        "approver_id": "text",
        "performed_by": "text",
        "old_value": "jsonb",
        "new_value": "jsonb",
    }
    lines.extend(build_insert_sql("purchase_requisitions", load_export_table(export_dir, "purchase_requisitions"), conflict_col="id", col_types=pr_text_cols))
    lines.extend(build_insert_sql("purchase_requisition_items", load_export_table(export_dir, "purchase_requisition_items"), conflict_col="id"))
    lines.extend(build_insert_sql("purchase_requisition_quotes", load_export_table(export_dir, "purchase_requisition_quotes"), conflict_col="id", col_types=pr_text_cols))
    lines.extend(build_insert_sql("purchase_requisition_approvals", load_export_table(export_dir, "purchase_requisition_approvals"), conflict_col="id", col_types=pr_text_cols))
    lines.extend(build_insert_sql("purchase_requisition_status_history", load_export_table(export_dir, "purchase_requisition_status_history"), conflict_col="id", col_types=pr_text_cols))

    # 11. MAKE Costing Requests & Items (timestamp-aware merge per ID!)
    sb_reqs = load_export_table(export_dir, "make_costing_requests")
    tn_reqs_by_id = {int(r["id"]): r for r in tn["make_costing_requests"]}
    for r in sb_reqs:
        rid = int(r["id"])
        tn_r = tn_reqs_by_id.get(rid)
        row = dict(r)
        row["requested_by"] = sb_uid_to_tn_uid.get(int(row["requested_by"])) if row.get("requested_by") is not None else None
        if tn_r is None:
            lines.extend(build_insert_sql("make_costing_requests", [row], conflict_col="id", col_types={"file_urls": "text[]"}))
            summary["actions"].append(f"insert_costing_request:{row.get('request_number')}(id={rid})")
        elif str(row.get("updated_at", "")) > str(tn_r.get("updated_at", "")) or (tn_r.get("request_number") is None and row.get("request_number") is not None):
            lines.append(
                f"UPDATE public.make_costing_requests SET "
                f"request_number = {sql_literal(row.get('request_number'))}, "
                f"requested_by = {resolve_user_sql(r.get('requested_by'))}, "
                f"customer_name = COALESCE({sql_literal(row.get('customer_name'))}, customer_name), "
                f"customer_phone = COALESCE({sql_literal(row.get('customer_phone'))}, customer_phone), "
                f"file_urls = {sql_literal(row.get('file_urls') or [], 'text[]')}, "
                f"status = {sql_literal(row.get('status'))}, "
                f"updated_at = {sql_literal(row.get('updated_at'))} "
                f"WHERE id = {rid};"
            )
            summary["actions"].append(f"update_newer_costing_request:{row.get('request_number')}(id={rid})")
        elif tn_r.get("requested_by") in {int(u["id"]) for u in sb_users if int(u["id"]) not in {int(tu["id"]) for tu in tn["users"]}}:
            mapped_uid = resolve_user_sql(tn_r.get("requested_by"))
            if mapped_uid != "NULL":
                lines.append(f"UPDATE public.make_costing_requests SET requested_by = {mapped_uid} WHERE id = {rid};")
                summary["actions"].append(f"remap_costing_request_owner:id={rid}")

    lines.extend(build_insert_sql(
        "make_costing_request_items",
        load_export_table(export_dir, "make_costing_request_items"),
        conflict_col="id",
        col_types={"file_urls": "text[]", "specifications": "jsonb", "sizes": "jsonb", "colors": "jsonb"},
    ))

    # 12. MAKE Orders, Payments & Updates Reconciliation
    sb_orders = load_export_table(export_dir, "make_orders")
    tn_orders_by_id = {int(o["id"]): o for o in tn["make_orders"]}
    for o in sb_orders:
        oid = int(o["id"])
        row = dict(o)
        if row.get("customer_id") is not None:
            row["customer_id"] = cust_id_map.get(int(row["customer_id"]), row["customer_id"])
        if oid not in tn_orders_by_id:
            if row.get("salesman_id") is not None:
                row["salesman_id"] = sb_uid_to_tn_uid.get(int(row["salesman_id"]))
            lines.extend(build_insert_sql(
                "make_orders",
                [row],
                conflict_col="order_number",
                col_types={"pdf_urls": "text[]", "custom_details": "jsonb", "invoice_attachment_urls": "text[]"},
            ))
        else:
            tn_o = tn_orders_by_id[oid]
            # Reconcile payment & customer & salesman fields when TrueNAS missed payment replication (money_received=0 while SB > 0)
            updates: list[str] = []
            if float(row.get("money_received") or 0) > float(tn_o.get("money_received") or 0):
                updates.append(f"money_received = {sql_literal(row.get('money_received'))}")
                updates.append(f"amount_due = {sql_literal(row.get('amount_due'))}")
                updates.append(f"payment_status = {sql_literal(row.get('payment_status'))}")
                if row.get("final_price") is not None:
                    updates.append(f"final_price = {sql_literal(row.get('final_price'))}")
                if row.get("total_price") is not None:
                    updates.append(f"total_price = {sql_literal(row.get('total_price'))}")
                updates.append(f"production_hold = {sql_literal(bool(row.get('production_hold', False)))}")
            if tn_o.get("customer_id") is None and row.get("customer_id") is not None:
                updates.append(f"customer_id = {sql_literal(row['customer_id'])}")
            if tn_o.get("salesman_id") is None and o.get("salesman_id") is not None:
                updates.append(f"salesman_id = {resolve_user_sql(o['salesman_id'])}")
            if updates:
                lines.append(f"UPDATE public.make_orders SET {', '.join(updates)} WHERE id = {oid};")
                summary["actions"].append(f"reconcile_make_order:{o.get('order_number')}(id={oid})")

    # Missing MAKE order payments (6, 11, 15 in SB; TN only had 13)
    lines.extend(build_insert_sql("make_order_payments", load_export_table(export_dir, "make_order_payments"), conflict_col="id"))

    # Repair overwritten 'In Progress' stage names in TN make_order_updates back to SB original status strings
    tn_upd_by_id = {int(u["id"]): u for u in tn["make_order_updates"]}
    for u in load_export_table(export_dir, "make_order_updates"):
        uid_row = int(u["id"])
        if uid_row not in tn_upd_by_id:
            lines.extend(build_insert_sql("make_order_updates", [u], conflict_col="id", col_types={"photo_urls": "text[]"}))
        elif tn_upd_by_id[uid_row].get("status") == "In Progress" and u.get("status") != "In Progress":
            lines.append(f"UPDATE public.make_order_updates SET status = {sql_literal(u['status'])} WHERE id = {uid_row};")
            summary["actions"].append(f"restore_order_update_status:id={uid_row}->{u['status']}")

    # 13. Internal Messages (map sender_id/receiver_id via username) & System Audit Log
    for m in load_export_table(export_dir, "internal_messages"):
        lines.append(
            "INSERT INTO public.internal_messages (id, sender_id, receiver_id, message_type, content, file_name, created_at) "
            f"VALUES ({int(m['id'])}, {resolve_user_sql(m.get('sender_id'))}, {resolve_user_sql(m.get('receiver_id'))}, "
            f"{sql_literal(m.get('message_type'))}, {sql_literal(m.get('content'))}, {sql_literal(m.get('file_name'))}, "
            f"{sql_literal(m.get('created_at'))}) ON CONFLICT (id) DO NOTHING;"
        )

    lines.extend(build_insert_sql("system_audit_log", load_export_table(export_dir, "system_audit_log"), conflict_col="id"))

    # 14. Reset all integer SERIAL/BIGSERIAL sequences safely to >= MAX(id)
    lines.append("""
DO $seq_sync$
DECLARE
    rec RECORD;
    max_id BIGINT;
BEGIN
    FOR rec IN
        SELECT n.nspname, t.relname AS tbl, a.attname AS col,
               pg_get_serial_sequence(format('%I.%I', n.nspname, t.relname), a.attname) AS seq_name
        FROM pg_class t
        JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_attribute a ON a.attrelid = t.oid
        WHERE n.nspname = 'public' AND t.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_get_serial_sequence(format('%I.%I', n.nspname, t.relname), a.attname) IS NOT NULL
    LOOP
        EXECUTE format('SELECT COALESCE(MAX(%I), 0) FROM %I.%I', rec.col, rec.nspname, rec.tbl) INTO max_id;
        IF max_id < 1 THEN
            EXECUTE format('SELECT setval(%L, 1, false)', rec.seq_name);
        ELSE
            EXECUTE format('SELECT setval(%L, %s, true)', rec.seq_name, max_id);
        END IF;
    END LOOP;
END
$seq_sync$;
""")

    lines.append("ROLLBACK;" if dry_run else "COMMIT;")
    return "\n".join(lines), summary


def upload_missing_storage(export_dir: Path, storage_url: str, storage_jwt: str) -> dict[str, Any]:
    root = export_dir / "storage" / "make-order-files"
    if not root.exists():
        return {"uploaded": 0, "skipped": 0, "failed": 0, "details": []}
    results = {"uploaded": 0, "skipped": 0, "failed": 0, "details": []}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        # Preserve canonical top-level buckets (make-order-files/, make-catalog/, etc.)
        # without double-prefixing make-order-files/make-order-files/.
        known_prefixes = ("make-order-files/", "make-catalog/", "product-images/", "cad-models/")
        target_rel = rel if rel.startswith(known_prefixes) else f"make-order-files/{rel}"
        subfolder = os.path.dirname(target_rel).rstrip("/") or "make-order-files"
        filename = path.name
        # Check if already present via HEAD /files/...
        encoded_rel = urllib.parse.quote(target_rel, safe="/")
        check_url = f"{storage_url.rstrip('/')}/files/{encoded_rel}"
        try:
            req = urllib.request.Request(check_url, method="HEAD", headers={"Authorization": f"Bearer {storage_jwt}"})
            with urllib.request.urlopen(req, timeout=15) as r:
                if r.status == 200:
                    results["skipped"] += 1
                    continue
        except urllib.error.HTTPError as e:
            if e.code != 404:
                results["failed"] += 1
                results["details"].append({"file": rel, "error": f"HEAD {e.code}"})
                continue
        except Exception as e:
            results["failed"] += 1
            results["details"].append({"file": rel, "error": str(e)})
            continue

        # Multipart upload to POST /upload
        boundary = f"----LEBound{uuid.uuid4().hex}"
        ctype = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        data_bytes = path.read_bytes()
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode("utf-8") + data_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

        up_req = urllib.request.Request(
            f"{storage_url.rstrip('/')}/upload",
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {storage_jwt}",
                "x-subfolder": subfolder,
                "Content-Type": f"multipart/form-data; boundary={boundary}",
            },
        )
        try:
            with urllib.request.urlopen(up_req, timeout=30) as r:
                resp = json.loads(r.read().decode("utf-8"))
                if resp.get("success"):
                    results["uploaded"] += 1
                else:
                    results["failed"] += 1
                    results["details"].append({"file": rel, "error": resp})
        except Exception as e:
            results["failed"] += 1
            results["details"].append({"file": rel, "error": str(e)})
    return results


def main() -> int:
    ap = argparse.ArgumentParser(description="Reconcile Supabase export into TrueNAS PostgreSQL & Storage")
    ap.add_argument("--export-dir", required=True, help="Directory with tables/*.json and storage/")
    ap.add_argument("--pg-cmd", help="Shell command invoking psql on target DB (required unless --storage-only)")
    ap.add_argument("--apply", action="store_true", help="Commit changes (default is transactional ROLLBACK dry-run)")
    ap.add_argument("--out-sql", help="Optional path to write generated SQL (chmod 600 recommended)")
    ap.add_argument("--auth-users-export", help="Optional path to JSON/CSV export of Supabase auth.users (email, encrypted_password)")
    ap.add_argument("--require-active-auth-coverage", action="store_true", help="Fail if any active TrueNAS user still lacks bcrypt hash coverage")
    ap.add_argument("--skip-inactive-users", action="store_true", help="Do not modify password_hash for inactive users (is_active=false)")
    ap.add_argument("--storage-only", action="store_true", help="Only reconcile/upload missing files to NAS storage server")
    ap.add_argument("--storage-url", help="Optional storage URL (e.g. http://127.0.0.1:8081)")
    ap.add_argument("--storage-jwt", help="Optional NAS storage HS256 JWT (prefer --storage-jwt-stdin or LESOFT_STORAGE_JWT)")
    ap.add_argument("--storage-jwt-stdin", action="store_true", help="Read NAS storage HS256 JWT from stdin")
    args = ap.parse_args()

    export_dir = Path(args.export_dir)
    storage_jwt = (
        sys.stdin.read().strip()
        if args.storage_jwt_stdin
        else (args.storage_jwt or os.environ.get("LESOFT_STORAGE_JWT") or "").strip()
    )
    if args.storage_only:
        if not args.storage_url or not storage_jwt:
            ap.error("--storage-only requires --storage-url and a storage JWT (--storage-jwt-stdin or LESOFT_STORAGE_JWT)")
        st_res = upload_missing_storage(export_dir, args.storage_url, storage_jwt)
        print(json.dumps({"mode": "STORAGE_ONLY", "storage": st_res}, indent=2))
        return 0 if st_res.get("failed", 0) == 0 else 1

    if not args.pg_cmd:
        ap.error("--pg-cmd is required unless --storage-only is specified")
    pg_cmd = shlex.split(args.pg_cmd)
    if "-v" not in pg_cmd:
        pg_cmd.extend(["-v", "ON_ERROR_STOP=1"])

    auth_hashes_by_email: dict[str, str] = {}
    auth_export_meta: dict[str, Any] | None = None
    auth_export_path = Path(args.auth_users_export) if args.auth_users_export else None
    if auth_export_path is None:
        for candidate in (export_dir / "tables" / "auth_users.json", export_dir / "tables" / "auth_users.csv"):
            if candidate.exists():
                auth_export_path = candidate
                break
    if auth_export_path is not None:
        auth_hashes_by_email, auth_export_meta = load_auth_users_export(auth_export_path)

    raw_snap = run_psql(pg_cmd + ["-Atq"], SNAPSHOT_SQL).strip()
    tn = json.loads(raw_snap)

    sql_text, summary = generate_reconciliation_sql(
        export_dir,
        tn,
        dry_run=not args.apply,
        auth_hashes_by_email=auth_hashes_by_email,
        require_active_auth_coverage=args.require_active_auth_coverage,
        skip_inactive_users=args.skip_inactive_users,
    )
    if auth_export_meta is not None:
        summary["auth_export_meta"] = auth_export_meta
    if args.out_sql:
        out_p = Path(args.out_sql)
        fd = os.open(out_p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(sql_text)
        try:
            os.chmod(out_p, 0o600)
        except Exception:
            pass

    psql_out = run_psql(pg_cmd, sql_text)
    result: dict[str, Any] = {
        "mode": "APPLY" if args.apply else "DRY_RUN_ROLLBACK",
        "summary": summary,
        "psql_tail": psql_out.strip().splitlines()[-15:],
    }
    if args.apply and args.storage_url and storage_jwt:
        result["storage"] = upload_missing_storage(export_dir, args.storage_url, storage_jwt)

    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
