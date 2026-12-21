"""Export and verify the private Nexus AI Storage bucket under the Windows account."""

import argparse
import ctypes
import hashlib
import json
import os
import stat
import sys
import tempfile
import uuid
import zipfile
from ctypes import wintypes
from datetime import datetime, timezone
from pathlib import Path

from app.services.datasets import BUCKET_NAME
from app.supabase_client import supabase_admin


class Blob(ctypes.Structure):
    _fields_ = [("length", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def protect(data, *, decrypt=False):
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    source = Blob(len(data), buffer)
    output = Blob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    operation = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    operation.argtypes = [
        ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.POINTER(Blob),
        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob),
    ]
    operation.restype = wintypes.BOOL
    # Bind to the current Windows user and disallow interactive credential prompts.
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(output)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(output.data, output.length)
    finally:
        ctypes.memset(output.data, 0, output.length)
        kernel.LocalFree(output.data)


def inventory(bucket):
    objects = {}
    folders = [""]
    while folders:
        prefix = folders.pop()
        offset = 0
        while True:
            entries = bucket.list(prefix, {
                "limit": 100, "offset": offset, "sortBy": {"column": "name", "order": "asc"},
            })
            for entry in entries:
                name = entry["name"]
                if not name or name in {".", ".."} or "/" in name:
                    raise RuntimeError("Unexpected Storage item name")
                path = f"{prefix}/{name}" if prefix else name
                if entry.get("id") is None:
                    folders.append(path)
                else:
                    if path in objects:
                        raise RuntimeError("Storage listing changed during pagination")
                    metadata = entry.get("metadata") or {}
                    objects[path] = {
                        "id": str(entry["id"]), "updated_at": entry.get("updated_at"),
                        "size": metadata.get("size"), "content_type": metadata.get("mimetype"),
                    }
            if len(entries) < 100:
                break
            offset += len(entries)
    return objects


def verify(path):
    with zipfile.ZipFile(path) as archive:
        manifest = json.loads(protect(archive.read("manifest.dpapi"), decrypt=True))
        if manifest.get("version") != 1 or manifest.get("bucket") != BUCKET_NAME:
            raise RuntimeError("Unexpected archive manifest")
        items = manifest["items"]
        expected = [f"objects/{index:08d}.dpapi" for index in range(len(items))]
        if sorted(archive.namelist()) != ["manifest.dpapi", *expected]:
            raise RuntimeError("Archive is missing files or has extra files")
        for name, item in zip(expected, items):
            content = protect(archive.read(name), decrypt=True)
            if len(content) != item["bytes"] or hashlib.sha256(content).hexdigest() != item["sha256"]:
                raise RuntimeError("Archived file failed verification")
        return len(items), sum(item["bytes"] for item in items)


def backup(destination):
    if destination.stat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise RuntimeError("Backup folder must be a normal directory")
    destination = destination.resolve(strict=True)
    workspace = Path(__file__).resolve().parents[2]
    if destination == workspace or workspace in destination.parents:
        raise RuntimeError("Backup folder must be outside the repository")
    bucket = supabase_admin.storage.from_(BUCKET_NAME)
    before = inventory(bucket)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    final = destination / f"nexus-ai-storage-{stamp}-{uuid.uuid4().hex[:8]}.zip"
    with tempfile.NamedTemporaryFile(dir=destination, prefix=".storage-", suffix=".partial", delete=False) as staging:
        pending = Path(staging.name)
    try:
        items = []
        with zipfile.ZipFile(pending, "w") as archive:
            for index, (path, metadata) in enumerate(sorted(before.items())):
                content = bucket.download(path)
                if metadata["size"] is not None and len(content) != int(metadata["size"]):
                    raise RuntimeError("Storage file has an unexpected size")
                items.append({
                    "path": path, **metadata, "bytes": len(content),
                    "sha256": hashlib.sha256(content).hexdigest(),
                })
                archive.writestr(f"objects/{index:08d}.dpapi", protect(content))
            archive.writestr("manifest.dpapi", protect(json.dumps({
                "version": 1, "bucket": BUCKET_NAME, "items": items,
            }, default=str).encode("utf-8")))
        if inventory(bucket) != before:
            raise RuntimeError("Storage changed during the export. Retry the backup.")
        count, size = verify(pending)
        pending.rename(final)
        print(f"Verified {count} Storage files ({size} bytes) in {final.name}")
    finally:
        pending.unlink(missing_ok=True)


def main():
    if os.name != "nt":
        raise RuntimeError("This backup uses Windows DPAPI.")
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--destination", type=Path)
    mode.add_argument("--verify", type=Path)
    args = parser.parse_args()
    try:
        if args.destination:
            backup(args.destination)
        else:
            count, size = verify(args.verify)
            print(f"Verified {count} Storage files ({size} bytes)")
    except Exception as error:
        # Storage errors can contain private paths and authenticated request details.
        print(f"Storage backup did not complete ({type(error).__name__}).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
