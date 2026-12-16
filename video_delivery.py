"""Deliver the rendered file independently of the Studio tab."""
from http.client import HTTPSConnection
from pathlib import Path
import time

import credits
import login_otp
import video_invites


def send_video(phone, output):
    url, token = login_otp.delivery_config()
    conn = HTTPSConnection(url.hostname, url.port or 443, timeout=165)
    try:
        with Path(output).open("rb") as video:
            conn.request("POST", url.path.rstrip("/") + "/v1/video/send", body=video,
                         headers={"Authorization": "Bearer " + token, "Content-Type": "video/mp4",
                                  "Content-Length": str(Path(output).stat().st_size), "X-Phone": "+" + phone})
            response = conn.getresponse()
            if response.status != 200:
                raise RuntimeError("WhatsApp indisponível.")
    finally:
        conn.close()


def deliver(job_id, jobs):
    job = jobs[job_id]
    if job.get("delivery") == "sent":
        return
    success = job["status"] == "done"
    for attempt in range(4):
        try:
            video_invites.finish(job_id, success)
            if not success:
                return
            rows = credits.rows("""SELECT phone FROM video_invites i JOIN generation_credits c
                        ON c.request_id=i.digest WHERE c.job_id=? AND c.state='charged'""", [job_id])
            if not rows:
                raise RuntimeError("Convite indisponível.")
            break
        except (RuntimeError, OSError, ValueError):
            if attempt == 3:
                jobs[job_id] = {**job, "delivery": "failed"}
                return
            time.sleep(2 ** attempt)
    try:
        send_video(rows[0][0], job["output"])
    except Exception:
        jobs[job_id] = {**job, "delivery": "failed"}
    else:
        jobs[job_id] = {**job, "delivery": "sent"}
