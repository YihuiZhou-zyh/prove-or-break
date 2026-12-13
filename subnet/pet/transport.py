"""btauth/1-signed HTTP transport (stdlib only), replacing the removed Axon/Dendrite.

Request : validator signs (method POST, path /arena, body, receiver = miner hotkey).
Response: miner signs (method POST, path /arena/response, body, receiver = validator hotkey),
so the validator knows the commitment/reveal really came from that miner hotkey.
"""
from __future__ import annotations

import logging
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional

import bittensor as bt

from .protocol import PATH, ArenaEntry

log = logging.getLogger("pet.transport")
RESPONSE_PATH = PATH + "/response"
MAX_BODY = 64 * 1024
_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # miners are reached directly


def query(signer, validator_hotkey: str, endpoint: str, miner_hotkey: str, entry: ArenaEntry, timeout: float,
          nonce_store) -> tuple:
    """POST a signed ArenaEntry to `endpoint` ('ip:port'); returns (ArenaEntry|None, error|None)."""
    body = entry.to_json()
    headers = bt.http_auth.sign(signer, method="POST", path=PATH, body=body, receiver_ss58=miner_hotkey)
    headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"http://{endpoint}{PATH}", data=body, headers=headers, method="POST")
    try:
        with _NO_PROXY.open(req, timeout=timeout) as resp:
            raw = resp.read(MAX_BODY + 1)
            rh = dict(resp.headers.items())
    except urllib.error.HTTPError as e:
        return None, f"HTTP {e.code}: {e.read(300).decode(errors='replace')}"
    except Exception as e:  # timeouts, refused connections
        return None, f"{type(e).__name__}: {e}"
    if len(raw) > MAX_BODY:
        return None, "response too large"
    try:
        caller = bt.http_auth.verify(rh, raw, method="POST", path=RESPONSE_PATH, self_hotkey_ss58=validator_hotkey,
                                     expected_crypto_type=bt.CRYPTO_SR25519, nonce_store=nonce_store)
    except bt.http_auth.AuthError as e:
        return None, f"unsigned/invalid response: {type(e).__name__}: {e}"
    if caller.hotkey_ss58 != miner_hotkey:
        return None, f"response signed by {caller.hotkey_ss58}, expected {miner_hotkey}"
    try:
        out = ArenaEntry.from_json(raw)
    except Exception as e:
        return None, f"bad response body: {e}"
    if out.round_id != entry.round_id or out.phase != entry.phase:
        return None, "response does not echo the request"
    return out, None


class _Handler(BaseHTTPRequestHandler):
    server_version = "pet-miner/1"

    def log_message(self, fmt, *args):  # route http.server logs through logging
        log.debug("%s %s", self.address_string(), fmt % args)

    def _send(self, code: int, body: bytes, headers: Optional[dict] = None):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        app = self.server.app
        if self.path != PATH:
            return self._send(404, b'{"error":"not found"}')
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self._send(413, b'{"error":"bad length"}')
        raw = self.rfile.read(n)
        try:
            caller = bt.http_auth.verify(dict(self.headers.items()), raw, method="POST", path=self.path,
                                         self_hotkey_ss58=app.hotkey, expected_crypto_type=bt.CRYPTO_SR25519,
                                         nonce_store=app.nonce_store)
        except bt.http_auth.AuthError as e:
            return self._send(401, ('{"error":"%s"}' % type(e).__name__).encode())
        blocked, why = app.blacklist(caller.hotkey_ss58)
        if blocked:
            log.info("blacklisted %s: %s", caller.hotkey_ss58, why)
            return self._send(403, b'{"error":"blacklisted"}')
        try:
            entry = ArenaEntry.from_json(raw)
        except Exception as e:
            return self._send(400, ('{"error":"bad request: %s"}' % type(e).__name__).encode())
        log.debug("priority %.3f for %s", app.priority(caller.hotkey_ss58), caller.hotkey_ss58)
        try:
            out = app.forward(entry, caller.hotkey_ss58)
        except Exception as e:
            log.exception("forward failed")
            return self._send(500, ('{"error":"%s"}' % type(e).__name__).encode())
        body = out.to_json()
        headers = bt.http_auth.sign(app.signer, method="POST", path=RESPONSE_PATH, body=body,
                                    receiver_ss58=caller.hotkey_ss58)
        self._send(200, body, headers)


class MinerServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, host: str, port: int, app):
        self.app = app  # needs: hotkey, signer, blacklist(hk), priority(hk), forward(entry, hk)
        super().__init__((host, port), _Handler)
