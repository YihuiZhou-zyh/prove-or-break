"""btauth/1-signed HTTP transport (stdlib only), replacing the removed Axon/Dendrite.

Request : validator signs (method POST, path /arena, body, receiver = miner hotkey).
Response: miner signs (method POST, path /arena/response, body, receiver = validator hotkey),
so the validator knows the commitment/reveal really came from that miner hotkey.
"""
from __future__ import annotations

import http.client
import logging
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional

import bittensor as bt

from .protocol import PATH, ArenaEntry

log = logging.getLogger("pet.transport")
RESPONSE_PATH = PATH + "/response"
MAX_BODY = 64 * 1024
MAX_CONNECTIONS = 64  # miner side: open sockets served at once, the rest are dropped
CONNECTION_SECONDS = 20.0  # miner side: total lifetime of one connection


def _shutdown(sock) -> None:
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


def _post(endpoint: str, body: bytes, headers: dict, timeout: float) -> tuple:
    """(status, headers, body) of one POST. `timeout` bounds the whole exchange, not each read, so a peer that
    drips bytes cannot hold the caller. Talks to the miner directly: no proxy, and redirects are not followed."""
    host, port = endpoint.rsplit(":", 1)
    conn = http.client.HTTPConnection(host.strip("[]"), int(port), timeout=timeout)
    conn.connect()
    timer = threading.Timer(timeout, _shutdown, (conn.sock,))
    timer.daemon = True
    timer.start()
    try:
        conn.request("POST", PATH, body=body, headers=headers)
        resp = conn.getresponse()
        return resp.status, dict(resp.headers.items()), resp.read(MAX_BODY + 1)
    finally:
        timer.cancel()
        conn.close()


def query(signer, validator_hotkey: str, endpoint: str, miner_hotkey: str, entry: ArenaEntry, timeout: float,
          nonce_store) -> tuple:
    """POST a signed ArenaEntry to `endpoint` ('ip:port'); returns (ArenaEntry|None, error|None)."""
    body = entry.to_json()
    headers = bt.http_auth.sign(signer, method="POST", path=PATH, body=body, receiver_ss58=miner_hotkey)
    headers["Content-Type"] = "application/json"
    try:
        status, rh, raw = _post(endpoint, body, headers, timeout)
    except Exception as e:  # timeouts, refused connections, broken HTTP
        return None, f"{type(e).__name__}: {str(e)[:200]!r}"
    if status != 200:
        return None, f"HTTP {status}: {raw[:300]!r}"  # repr: a peer must not be able to forge log lines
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
        return None, f"bad response body: {str(e)[:200]!r}"
    if out.round_id != entry.round_id or out.phase != entry.phase:
        return None, "response does not echo the request"
    return out, None


class _Handler(BaseHTTPRequestHandler):
    server_version = "pet-miner/1"
    timeout = 10  # seconds per socket read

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
        length = self.headers.get("Content-Length") or ""
        n = int(length) if length.isascii() and length.isdigit() and len(length) < 10 else 0
        if n <= 0 or n > MAX_BODY:
            return self._send(413, b'{"error":"bad length"}')
        claimed = self.headers.get(bt.http_auth.HEADER_HOTKEY) or ""
        if app.blacklist(claimed)[0]:  # cheap check first: no body read, signature check or nonce entry for strangers
            log.debug("refused %r before reading the body", claimed[:64])
            return self._send(403, b'{"error":"blacklisted"}')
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
        self._slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
        super().__init__((host, port), _Handler)

    def process_request(self, request, client_address):
        if not self._slots.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        timer = threading.Timer(CONNECTION_SECONDS, _shutdown, (request,))
        timer.daemon = True
        timer.start()
        try:
            super().process_request_thread(request, client_address)
        finally:
            timer.cancel()
            self._slots.release()

    def handle_error(self, request, client_address):
        log.debug("connection from %s failed", client_address, exc_info=True)
