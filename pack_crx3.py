#!/usr/bin/env python3
"""Pack a Chrome extension directory into a signed CRX3 archive and external JSON."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import zipfile


def encode_varint(value: int) -> bytes:
    """Encode a non-negative integer as protobuf base-128 varint."""
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def pb_bytes(field_num: int, data: bytes) -> bytes:
    """Encode a protobuf length-delimited (bytes/message) field."""
    tag = (field_num << 3) | 2
    return encode_varint(tag) + encode_varint(len(data)) + data


def ensure_key(key_path: Path) -> None:
    """Create a persistent RSA-2048 signing key if it does not already exist."""
    if key_path.exists():
        os.chmod(key_path, 0o600)
        return
    key_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "openssl",
            "genpkey",
            "-algorithm",
            "RSA",
            "-pkeyopt",
            "rsa_keygen_bits:2048",
            "-out",
            str(key_path),
        ],
        check=True,
    )
    os.chmod(key_path, 0o600)


def build_deterministic_zip(src_dir: Path) -> bytes:
    """Create a reproducible ZIP archive of the extension source directory."""
    buf = io.BytesIO()
    files = sorted(p for p in src_dir.rglob("*") if p.is_file())
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in files:
            rel = file_path.relative_to(src_dir).as_posix()
            info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, file_path.read_bytes())
    return buf.getvalue()


def sign_crx3_payload(key_path: Path, payload: bytes) -> bytes:
    """Sign CRX3 SignedData+ZIP payload with RSA PKCS#1 v1.5 SHA-256."""
    with tempfile.NamedTemporaryFile(delete=False) as tmp:
        tmp.write(payload)
        tmp_path = tmp.name
    try:
        res = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", str(key_path), tmp_path],
            check=True,
            capture_output=True,
        )
        return res.stdout
    finally:
        os.unlink(tmp_path)


def pack_crx3(src_dir: Path, out_dir: Path, key_path: Path, crx_install_path: str) -> str:
    """Build signed webrtc-hw-l1t1.crx and <ext_id>.json matching Chromium crx_creator.cc."""
    manifest = json.loads((src_dir / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]

    ensure_key(key_path)
    pub_der = subprocess.run(
        ["openssl", "rsa", "-in", str(key_path), "-pubout", "-outform", "DER"],
        check=True,
        capture_output=True,
    ).stdout

    crx_id_bytes = hashlib.sha256(pub_der).digest()[:16]
    ext_id = "".join(
        chr(ord("a") + nib) for b in crx_id_bytes for nib in (b >> 4, b & 0x0F)
    )

    zip_bytes = build_deterministic_zip(src_dir)
    signed_header_data = pb_bytes(1, crx_id_bytes)
    sign_payload = (
        b"CRX3 SignedData\x00"
        + struct.pack("<I", len(signed_header_data))
        + signed_header_data
        + zip_bytes
    )
    signature = sign_crx3_payload(key_path, sign_payload)

    proof = pb_bytes(1, pub_der) + pb_bytes(2, signature)
    header = pb_bytes(2, proof) + pb_bytes(10000, signed_header_data)

    crx_bytes = (
        b"Cr24"
        + struct.pack("<II", 3, len(header))
        + header
        + zip_bytes
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    crx_name = Path(crx_install_path).name
    (out_dir / crx_name).write_bytes(crx_bytes)

    descriptor = {
        "external_crx": crx_install_path,
        "external_version": version,
        "user_type": [
            "unmanaged",
            "managed",
            "child",
            "guest",
            "managed_guest",
        ],
    }
    (out_dir / f"{ext_id}.json").write_text(
        json.dumps(descriptor, indent=2) + "\n", encoding="utf-8"
    )
    (out_dir / "extension.id").write_text(ext_id + "\n", encoding="utf-8")
    return ext_id


def main() -> None:
    parser = argparse.ArgumentParser(description="Build signed CRX3 extension package.")
    parser.add_argument("--src", required=True, help="Extension source directory")
    parser.add_argument("--out-dir", required=True, help="Output directory")
    parser.add_argument("--key", required=True, help="RSA-2048 PEM signing key path")
    parser.add_argument(
        "--crx-install-path",
        default="/usr/share/google-chrome/extensions/webrtc-hw-l1t1.crx",
        help="Installed path written into external_crx JSON",
    )
    args = parser.parse_args()
    ext_id = pack_crx3(
        Path(args.src),
        Path(args.out_dir),
        Path(args.key),
        args.crx_install_path,
    )
    print(ext_id)


if __name__ == "__main__":
    main()
