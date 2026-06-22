"""
Cloudflare bypass proxy for DREAM.page.

Uses curl_cffi to impersonate Chrome's TLS fingerprint, which passes
Cloudflare Bot Management's JA3 check that blocks plain Node.js fetch.

POST /fetch  { "url": "...", "cookie": "...", "csrf": "..." }
             Authorization: Bearer <PROXY_SECRET>
"""
from flask import Flask, request, abort
from curl_cffi import requests as cf_requests
import os

app = Flask(__name__)
SECRET = os.environ.get("PROXY_SECRET", "")


@app.get("/")
def health():
    return "ok"


@app.post("/fetch")
def fetch():
    if not SECRET or request.headers.get("Authorization") != f"Bearer {SECRET}":
        abort(401)

    data = request.get_json(force=True)
    url = data.get("url", "")

    resp = cf_requests.get(
        url,
        headers={
            "accept": "*/*",
            "accept-language": "en-US,en;q=0.9",
            "cookie": data.get("cookie", ""),
            "x-csrf-token": data.get("csrf", ""),
            "x-requested-with": "XMLHttpRequest",
            "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
            "referer": "https://dallas-fort-worth.aitinkerers.org/blog/account",
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            "sec-fetch-site": "same-origin",
        },
        impersonate="chrome",
        timeout=30,
    )

    if resp.status_code != 200:
        abort(502)

    return resp.content, 200, {"Content-Type": "text/plain; charset=utf-8"}


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    app.run(host="0.0.0.0", port=port)
