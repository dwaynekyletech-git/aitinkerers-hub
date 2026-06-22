#!/usr/bin/env python3
"""
Thin wrapper around curl_cffi so the Notion Worker can make Chrome-fingerprinted
requests to DREAM.page without being blocked by Cloudflare TLS inspection.

Usage: python3 dreampage_fetch.py <url> <cookie> <csrf_token>
Output: raw response body written to stdout
"""
import sys
from curl_cffi import requests

if len(sys.argv) < 2:
    sys.exit("Usage: dreampage_fetch.py <url> [cookie] [csrf_token]")

url        = sys.argv[1]
cookie     = sys.argv[2] if len(sys.argv) > 2 else ""
csrf_token = sys.argv[3] if len(sys.argv) > 3 else ""

headers = {
    "accept": "*/*",
    "accept-language": "en-US,en;q=0.9",
    "cookie": cookie,
    "x-csrf-token": csrf_token,
    "x-requested-with": "XMLHttpRequest",
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
    "referer": "https://dallas-fort-worth.aitinkerers.org/blog/account",
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
}

resp = requests.get(url, headers=headers, impersonate="chrome", timeout=30)

if resp.status_code != 200:
    sys.stderr.write(f"HTTP {resp.status_code}\n")
    sys.exit(resp.status_code)

sys.stdout.buffer.write(resp.content)
