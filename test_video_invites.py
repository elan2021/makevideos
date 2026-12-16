import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import credits
import video_delivery
import video_invites as invites
from api import index


class QuietHandler(index.handler):
    def log_message(self, *args):
        pass


class Invites(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)

        def query(sql, args=None):
            conn = sqlite3.connect(folder.name + "/db.sqlite", isolation_level=None)
            try:
                return {"rows": [[{"value": v} for v in row] for row in conn.execute(sql, args or [])]}
            finally:
                conn.close()

        credits.ensure_ledger.cache_clear()
        invites.ensure.cache_clear()
        self.addCleanup(credits.ensure_ledger.cache_clear)
        self.addCleanup(invites.ensure.cache_clear)
        mock = patch.object(credits, "execute_turso", query)
        mock.start()
        self.addCleanup(mock.stop)
        query("CREATE TABLE cadastros(id INTEGER, whatsapp TEXT)")
        query("INSERT INTO cadastros VALUES (1,'11900000000')")
        credits.grant(1, 9, 2, "a"*32)
        self.token = invites.issue(1, "5511900000000").split("#")[1]
        self.key = invites.key(self.token)
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)

    def request(self, method, route, token=None):
        conn = HTTPConnection(*self.http.server_address, timeout=5)
        try:
            conn.request(method, route, b"{}", {"X-Video-Invite": token or self.token})
            res = conn.getresponse()
            return res.status, json.loads(res.read())
        finally:
            conn.close()

    def test_concurrency_and_failure(self):
        with ThreadPoolExecutor(6) as pool:
            jobs = list(pool.map(lambda _: invites.claim(self.key, 1), range(8)))
        claimed = [job for job in jobs if job]
        self.assertEqual(len(claimed), 1)
        self.assertEqual(credits.balance(1), 1)
        invites.finish(claimed[0], False)
        self.assertEqual(credits.balance(1), 2)
        second = invites.claim(self.key, 1)
        invites.finish(claimed[0], True)
        self.assertEqual(invites.find(self.token)[3], "reserved")
        invites.finish(second, True)
        self.assertIsNone(invites.claim(self.key, 1))
        self.assertEqual(credits.balance(1), 1)

    def test_orphaned_job_requires_confirmation(self):
        job = invites.claim(self.key, 1)
        invites.release_missing(job)
        self.assertEqual(invites.find(self.token)[3], "reserved")
        credits.rows("UPDATE generation_credits SET created_at=0 WHERE job_id=?", [job])
        self.assertEqual(credits.balance(1), 1)
        invites.release_missing(job)
        self.assertEqual(credits.balance(1), 2)

    def test_recipient_change(self):
        credits.rows("UPDATE cadastros SET whatsapp='11999999999'", [])
        self.assertIsNone(invites.claim(self.key, 1))

    @patch.dict(os.environ, MASTERAUDIO_CREDIT_ADMIN_IDS="", MASTERAUDIO_INVITE_ADMIN_IDS="1")
    def test_invite_admin_does_not_enable_regular_charges(self):
        self.assertIn(1, credits.invite_administrators())
        self.assertFalse(credits.enabled())

    def test_gift_without_registration_or_balance(self):
        token = invites.issue(invites.GIFT_ACCOUNT, "5511988887777").split("#")[1]
        self.assertEqual(self.request("GET", "/api/credits", token)[1]["balance"], 1)
        job = invites.claim(invites.key(token), invites.GIFT_ACCOUNT)
        self.assertTrue(job)
        invites.finish(job, True)
        self.assertIsNone(invites.claim(invites.key(token), invites.GIFT_ACCOUNT))
        self.assertEqual(credits.balance(1), 2)
        self.assertEqual(credits.balance(invites.GIFT_ACCOUNT), 0)

    def test_scope(self):
        self.assertEqual(self.request("GET", "/api/credits", "a"*64)[0], 403)
        self.assertEqual(self.request("GET", "/api/credits")[1]["balance"], 1)
        for path in ["/api/admin/credits", "/spots/spot", "/api/themes", "/api/voices/clone"]:
            self.assertEqual(self.request("POST", path)[0], 403)
        route = "/spots/voice/" + "b"*32
        self.assertEqual(self.request("GET", route)[0], 403)
        invites.remember_voice(self.key, {"job":"b"*32})
        self.assertTrue(invites.can_read(self.key, route))

    @patch.dict(os.environ, MASTERAUDIO_WORKER_URL="https://example.invalid", MASTERAUDIO_WORKER_TOKEN="t"*40)
    def test_http_and_delivery(self):
        def fake_worker(req, timeout):
            job = req.get_header("X-invite-job")
            response = io.BytesIO(json.dumps({"jobId": job}).encode())
            response.code, response.headers = 202, {}
            return response

        with patch.object(index.worker_opener, "open", side_effect=fake_worker) as worker:
            status, body = self.request("POST", "/api/video/generate")
            self.assertEqual(status, 202)
            job = body["jobId"]
            self.assertEqual(job, self.request("GET", "/api/credits")[1]["jobId"])
            self.assertEqual(self.request("POST", "/api/video/generate")[0], 409)
            self.assertEqual(worker.call_count, 1)
        jobs = {job: {"status": "done", "output": "out.mp4"}}
        with patch.object(video_delivery, "send_video") as send:
            video_delivery.deliver(job, jobs)
            video_delivery.deliver(job, jobs)
            send.assert_called_once_with("5511900000000", "out.mp4")
        self.assertEqual(jobs[job]["delivery"], "sent")
        self.assertEqual(credits.balance(1), 1)
        self.assertEqual(self.request("POST", "/api/video/generate")[0], 409)

    def test_failed_delivery_does_not_release(self):
        job = invites.claim(self.key, 1)
        jobs = {job: {"status": "done", "output": "out.mp4"}}
        with patch.object(video_delivery, "send_video", side_effect=OSError):
            video_delivery.deliver(job, jobs)
        self.assertEqual(jobs[job]["delivery"], "failed")
        self.assertEqual(invites.find(self.token)[3], "charged")
        self.assertIsNone(invites.claim(self.key, 1))
