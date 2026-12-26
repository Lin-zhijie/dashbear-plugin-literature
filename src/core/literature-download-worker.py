"""Headless Chromium paper PDF downloader worker for the DashBear literature kernel.

Adapted from paper-download/paper_download.py:
- 8-level PDF candidate link priority with supplemental exclusion
- %PDF- header + trailing %%EOF validation
- Exclusive non-overwriting file save with failure cleanup
- Verification page detection with citation_pdf_url/application/pdf guardrail
- Up to 2 verification checkbox attempts, then honest VerificationRequired failure
- Structured JSON manifest output on stdout
"""

import argparse
import base64
from collections import deque
import hashlib
import json
from pathlib import Path
import re
import sys
import time
from urllib.parse import parse_qs, urlsplit, urlunsplit


class DownloadError(Exception):
    pass


class VerificationRequired(DownloadError):
    pass


EXTRACT_LINKS = r"""() => {
    const found = new Map();
    const supplemental = /supplement|\/(?:suppl|suppl_file)\/|supporting[\s_-]*(?:information|material|file)|appendix|补充材料|附录/i;
    const jsArtifact = /["'+{}\\\s]|%22|%27|\$\{/;
    let normalizedBase = document.baseURI;
    try {
        const b = new URL(document.baseURI);
        b.hash = '';
        b.pathname = b.pathname.replace(/\/{2,}/g, '/');
        normalizedBase = b.href;
    } catch (_) {}
    function add(raw, priority, label = '', fromScript = false) {
        if (!raw || supplemental.test(label + ' ' + raw)) return;
        const cleaned = raw.replace(/\\\//g, '/').trim();
        if (!cleaned) return;
        if (fromScript && jsArtifact.test(cleaned)) return;
        try {
            const url = new URL(cleaned, document.baseURI);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
            url.hash = '';
            url.pathname = url.pathname.replace(/\/{2,}/g, '/');
            if (url.href === normalizedBase) return;
            found.set(url.href, Math.max(priority, found.get(url.href) || 0));
            if (/\/doi\/epdf\//i.test(url.pathname)) {
                const pdfUrl = new URL(url.href);
                pdfUrl.pathname = pdfUrl.pathname.replace(/\/doi\/epdf\//i, '/doi/pdf/');
                if (pdfUrl.href !== normalizedBase) {
                    found.set(pdfUrl.href, Math.max(92, found.get(pdfUrl.href) || 0));
                }
            }
        } catch (_) {}
    }
    for (const el of document.querySelectorAll('meta[name], meta[property]')) {
        if (/^(citation_pdf_url|eprints\.document_url|wkhealth_pdf_url)$/i.test(el.name || el.getAttribute('property') || ''))
            add(el.content, 100);
    }
    for (const el of document.querySelectorAll('a[href], link[href]')) {
        const label = [el.textContent, el.title, el.getAttribute('aria-label')].filter(Boolean).join(' ');
        if (/application\/pdf/i.test(el.type || '')) add(el.href, 90, label);
        else if (/\bpdf\b|下载全文|全文下载/i.test(label)) add(el.href, 80, label);
        else if (/\.pdf(?:[?#]|$)|\/e?pdf(?:[/?#]|$)/i.test(el.href)) add(el.href, 70, label);
    }
    for (const el of document.querySelectorAll('iframe[src], embed[src], object[data]')) {
        const url = el.getAttribute('src') || el.getAttribute('data');
        if (/pdf/i.test(url || '') || /application\/pdf/i.test(el.type || '')) add(url, 85);
    }
    for (const el of document.querySelectorAll('[data-pdf-url], [data-download-url]')) {
        add(el.getAttribute('data-pdf-url'), 80);
        const url = el.getAttribute('data-download-url');
        if (/pdf/i.test(url || '') || /\bpdf\b/i.test(el.textContent || '')) add(url, 75);
    }
    for (const script of document.scripts) {
        const text = script.textContent || '';
        const fields = /["'](?:pdf(?:Url|Path|_url|_path)|fullTextPdf)["']\s*:\s*["']([^"']+)["']/gi;
        for (const match of text.matchAll(fields)) {
            let url = match[1];
            try { url = JSON.parse('"' + url + '"'); } catch (_) {}
            add(url, 65, '', true);
        }
        for (const match of text.matchAll(/["']((?:https?:\/\/|\/)[^"'<>\s]+\.pdf(?:\?[^"'<>\s]*)?)["']/gi))
            add(match[1], 50, '', true);
    }
    // 6. 轻量站点适配：仁和汇智中文期刊 downloadpdf(id) 与 IEEE Xplore arnumber -> stamp.jsp
    for (const el of document.querySelectorAll('[onclick]')) {
        const onclick = el.getAttribute('onclick') || '';
        const m = /\bdownloadpdf\s*\(\s*['"]([^'"]+)['"]/i.exec(onclick);
        if (m && m[1] && !/["'+{}\\\s]/.test(m[1])) {
            try {
                const origin = new URL(document.baseURI).origin;
                add(origin + '/article/exportPdf?id=' + encodeURIComponent(m[1].trim()), 95);
            } catch (_) {}
        }
    }
    try {
        const baseObj = new URL(document.baseURI);
        if (/(?:^|\.)ieeexplore\.ieee\.org$/i.test(baseObj.hostname)) {
            const docMatch = /\/(?:abstract\/)?document\/(\d+)(?:[/?#]|$)/i.exec(baseObj.pathname);
            let ar = docMatch && docMatch[1] ? docMatch[1] : null;
            if (!ar && /\/stamp\/stamp\.jsp$/i.test(baseObj.pathname)) {
                const qAr = (baseObj.searchParams.get('arnumber') || '').trim();
                if (/^\d+$/.test(qAr)) ar = qAr;
            }
            if (ar) {
                add('https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=' + ar, 98);
                if (!/\/stamp\/stamp\.jsp$/i.test(baseObj.pathname)) {
                    add('https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=' + ar, 95);
                }
            }
        }
    } catch (_) {}
    return [...found].sort((a, b) => b[1] - a[1]).map(([url]) => url);
}"""


FETCH_PDF = """async ({url, referer}) => {
    const response = await fetch(url, {
        credentials: 'include', referrer: referer, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') return null;
    const parts = [];
    for (let i = 0; i < bytes.length; i += 32768)
        parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
    return btoa(parts.join(''));
}"""


def validate_url(url):
    try:
        parsed = urlsplit(url.strip())
        if parsed.scheme in ("http", "https") and parsed.hostname and not parsed.username and not parsed.password:
            parsed.port
            return urlunsplit(parsed._replace(fragment=""))
    except ValueError:
        pass
    raise DownloadError("Provide an HTTP(S) article page, DOI URL, or PDF URL.")


def save_pdf(body, output):
    if not body.startswith(b"%PDF-") or b"%%EOF" not in body[-2048:]:
        raise DownloadError("Response is not a complete PDF; no file saved.")
    target_path = Path(output)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with target_path.open("xb") as target:
        try:
            target.write(body)
            target.flush()
        except OSError:
            target.close()
            target_path.unlink(missing_ok=True)
            raise
    return {
        "path": str(target_path.resolve()),
        "bytes": len(body),
        "sha256": hashlib.sha256(body).hexdigest(),
    }


def verification_present(page):
    from playwright.sync_api import Error
    try:
        if page.locator('meta[name="citation_pdf_url"][content], link[type="application/pdf"][href]').count():
            return False
        return page.evaluate(r"""() => {
            const body = document.body?.innerText || '';
            const pdfMetadata = document.querySelector('meta[name="citation_pdf_url"][content], link[type="application/pdf"][href]');
            const hasRecaptchaBase = Boolean(document.querySelector('base[href*="recaptcha/challengepage"]')) ||
                (window.ppConfig && window.ppConfig.productName === 'RecaptchaChallengePageUi');
            return Boolean(window._cf_chl_opt || hasRecaptchaBase ||
                document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="hcaptcha.com"], iframe[src*="recaptcha"]') ||
                (!pdfMetadata && (
                    /^(?:.*bot manager captcha|captcha(?: challenge| verification)?|just a moment|请稍候|请稍后|security verification|安全验证|checking your browser|正在检查您的浏览器|verifying your browser|making sure you'?re not a bot|attention required!?|pardon our interruption|human verification)(?:\s*[-|–—:].*|[.!…\s]*)$/i.test(document.title) ||
                    (body.length < 5000 && /are you a robot\?|complete the captcha|confirm you are a human|正在进行安全验证|正在检查您的浏览器/i.test(body))
                )));
        }""") or any(
            re.search(r"challenges\.cloudflare\.com|(?:^|\.)hcaptcha\.com|recaptcha", urlsplit(frame.url).hostname or "")
            for frame in page.frames
        )
    except Error:
        return True


def try_verification_checkbox(page, attempted):
    from playwright.sync_api import Error
    for frame in page.frames:
        host = urlsplit(frame.url).hostname or ""
        if frame.url in attempted or not re.search(r"challenges\.cloudflare\.com|(?:^|\.)hcaptcha\.com|recaptcha", host):
            continue
        try:
            checkbox = frame.get_by_role("checkbox").first
            if checkbox.count() and checkbox.is_visible():
                attempted.add(frame.url)
                checkbox.click(timeout=2000)
                return True
        except Error:
            pass
    return False


def try_click_download_button(page):
    """Safely click an explicit non-verification PDF download trigger (e.g. RHHZ downloadpdf button)."""
    from playwright.sync_api import Error
    selectors = [
        'button[onclick*="downloadpdf" i]',
        'a[onclick*="downloadpdf" i]',
        'button.pdf-btn',
        'a.pdf-btn',
    ]
    for sel in selectors:
        try:
            btn = page.locator(sel).first
            if btn.count() and btn.is_visible():
                btn.click(timeout=3000)
                return True
        except Error:
            continue
    return False


def find_pdf(context, url, output, max_candidates=10, timeout_seconds=120):
    from playwright.sync_api import Error, TimeoutError as BrowserTimeout

    page = context.pages[0] if context.pages else context.new_page()
    agent = page.evaluate("navigator.userAgent")
    downloads, pdf_responses = deque(), deque()

    def watch_page(tab):
        tab.on("download", lambda item: downloads.append(item))

    def watch_response(response):
        if response.status == 200 and "application/pdf" in response.headers.get("content-type", "").lower():
            if response.request.resource_type == "document":
                pdf_responses.append(response)

    for tab in context.pages:
        watch_page(tab)
    context.on("page", watch_page)
    context.on("response", watch_response)
    pending, visited = deque([(url, None)]), set()
    candidates_tried = []
    deadline = time.monotonic() + timeout_seconds
    last_error = "No exposed PDF link was found."
    last_http_status = None
    last_final_url = url
    last_content_type = None
    verification_blocked = False

    while pending and len(visited) < max_candidates and time.monotonic() < deadline:
        candidate, referer = pending.popleft()
        if candidate in visited:
            continue
        visited.add(candidate)
        candidates_tried.append(candidate)
        if referer and page.url.startswith(("http://", "https://")):
            try:
                encoded = page.evaluate(FETCH_PDF, {"url": candidate, "referer": referer})
                if encoded:
                    saved = save_pdf(base64.b64decode(encoded), output)
                    return {
                        **saved,
                        "finalUrl": candidate,
                        "httpStatus": 200,
                        "contentType": "application/pdf",
                        "candidatesTried": candidates_tried,
                    }
            except (Error, DownloadError) as exc:
                last_error = str(exc).splitlines()[0]
            # Cross-origin PDFs (e.g. PMLR on raw.githubusercontent.com) or RHHZ POST exportPdf
            # fail browser CORS fetch; try context.request before page.goto.
            try:
                remaining_ms = max(15000, min(60000, int((deadline - time.monotonic()) * 1000)))
                parsed_cand = urlsplit(candidate)
                if re.search(r"/article/exportPdf$", parsed_cand.path, re.I):
                    article_id = (parse_qs(parsed_cand.query).get("id") or [""])[0]
                    post_url = urlunsplit((parsed_cand.scheme, parsed_cand.netloc, parsed_cand.path, "", ""))
                    resp = context.request.post(
                        post_url,
                        headers={
                            "Referer": referer,
                            "User-Agent": agent,
                            "Content-Type": "application/x-www-form-urlencoded",
                        },
                        form={"id": article_id, "language": "cn"},
                        timeout=remaining_ms,
                    )
                else:
                    resp = context.request.get(
                        candidate,
                        headers={"Referer": referer, "User-Agent": agent},
                        timeout=remaining_ms,
                    )
                try:
                    if resp.ok:
                        body = resp.body()
                        if body.startswith(b"%PDF-") and b"%%EOF" in body[-2048:]:
                            saved = save_pdf(body, output)
                            return {
                                **saved,
                                "finalUrl": resp.url or candidate,
                                "httpStatus": resp.status,
                                "contentType": resp.headers.get("content-type", "application/pdf"),
                                "candidatesTried": candidates_tried,
                            }
                finally:
                    resp.dispose()
            except (Error, DownloadError) as exc:
                last_error = str(exc).splitlines()[0]
        download_started = False
        waf_202 = False
        try:
            response = page.goto(candidate, referer=referer, wait_until="domcontentloaded", timeout=30000)
            if response:
                last_http_status = response.status
                last_content_type = response.headers.get("content-type")
                waf_hdr = (response.headers.get("x-amzn-waf-action") or "").lower()
                if response.status == 202 or waf_hdr in ("challenge", "captcha"):
                    waf_202 = True
                if response.status >= 400:
                    last_error = f"HTTP {response.status}; access or verification may be required."
            last_final_url = page.url
        except BrowserTimeout:
            last_error = "Page navigation timed out."
        except Error as exc:
            msg = str(exc).splitlines()[0]
            if "Download is starting" in msg:
                download_started = True
            else:
                last_error = msg

        links = []
        attempted_checkboxes, checkbox_clicks = set(), 0
        for scan in range(20):
            page.wait_for_timeout(1000)
            while downloads:
                item = downloads.popleft()
                dl_path = item.path()
                if dl_path:
                    try:
                        saved = save_pdf(Path(dl_path).read_bytes(), output)
                        return {
                            **saved,
                            "finalUrl": item.url or last_final_url,
                            "httpStatus": 200,
                            "contentType": "application/pdf",
                            "candidatesTried": candidates_tried,
                        }
                    except DownloadError as exc:
                        last_error = str(exc)
            while pdf_responses:
                item = pdf_responses.popleft()
                try:
                    saved = save_pdf(item.body(), output)
                    return {
                        **saved,
                        "finalUrl": item.url,
                        "httpStatus": item.status,
                        "contentType": item.headers.get("content-type", "application/pdf"),
                        "candidatesTried": candidates_tried,
                    }
                except (Error, DownloadError) as exc:
                    last_error = str(exc).splitlines()[0]
                try:
                    encoded = page.evaluate(FETCH_PDF, {"url": item.url, "referer": candidate})
                    if encoded:
                        saved = save_pdf(base64.b64decode(encoded), output)
                        return {
                            **saved,
                            "finalUrl": item.url,
                            "httpStatus": 200,
                            "contentType": "application/pdf",
                            "candidatesTried": candidates_tried,
                        }
                except (Error, DownloadError) as exc:
                    last_error = str(exc).splitlines()[0]
                try:
                    resp = context.request.get(item.url, headers={"Referer": candidate, "User-Agent": agent}, timeout=15000)
                    try:
                        if resp.ok:
                            saved = save_pdf(resp.body(), output)
                            return {
                                **saved,
                                "finalUrl": item.url,
                                "httpStatus": resp.status,
                                "contentType": resp.headers.get("content-type", "application/pdf"),
                                "candidatesTried": candidates_tried,
                            }
                    finally:
                        resp.dispose()
                except (Error, DownloadError) as exc:
                    last_error = str(exc).splitlines()[0]
            if download_started:
                if time.monotonic() >= deadline:
                    break
                continue
            try:
                blocked = verification_present(page)
                if blocked:
                    if checkbox_clicks < 2 and try_verification_checkbox(page, attempted_checkboxes):
                        checkbox_clicks += 1
                else:
                    links = page.evaluate(EXTRACT_LINKS)
                if links or (not blocked and scan >= 4):
                    break
            except Error as exc:
                last_error = str(exc).splitlines()[0]
            if time.monotonic() >= deadline:
                break
        if verification_present(page):
            verification_blocked = True
            last_error = f"Website verification still required at {urlsplit(page.url).hostname}; no PDF saved."
        elif waf_202 and not links:
            verification_blocked = True
            last_error = f"Website WAF challenge (HTTP 202) required at {urlsplit(page.url).hostname}; no PDF saved."
        elif not links and try_click_download_button(page):
            # 受控触发页面明确的 PDF 下载按钮（如中文期刊 JS 表单提交），等待浏览器下载事件落盘
            for _ in range(15):
                page.wait_for_timeout(1000)
                while downloads:
                    item = downloads.popleft()
                    dl_path = item.path()
                    if dl_path:
                        try:
                            saved = save_pdf(Path(dl_path).read_bytes(), output)
                            return {
                                **saved,
                                "finalUrl": item.url or last_final_url,
                                "httpStatus": 200,
                                "contentType": "application/pdf",
                                "candidatesTried": candidates_tried,
                            }
                        except DownloadError as exc:
                            last_error = str(exc)
                while pdf_responses:
                    item = pdf_responses.popleft()
                    try:
                        saved = save_pdf(item.body(), output)
                        return {
                            **saved,
                            "finalUrl": item.url,
                            "httpStatus": item.status,
                            "contentType": item.headers.get("content-type", "application/pdf"),
                            "candidatesTried": candidates_tried,
                        }
                    except (Error, DownloadError) as exc:
                        last_error = str(exc).splitlines()[0]
                if time.monotonic() >= deadline:
                    break
        for link in links:
            if link not in visited:
                pending.append((link, page.url))

    err_meta = {
        "finalUrl": last_final_url,
        "httpStatus": last_http_status,
        "contentType": last_content_type,
        "candidatesTried": candidates_tried,
    }
    if verification_blocked:
        exc = VerificationRequired(last_error)
        exc.meta = err_meta
        raise exc
    exc = DownloadError(f"PDF not downloaded: {last_error} Login, site verification, or an unexposed download link may prevent access.")
    exc.meta = err_meta
    raise exc


def run_worker(url, output, profile_dir, max_candidates, timeout_seconds, use_system_proxy=False):
    validated = validate_url(url)
    output_path = Path(output)
    if output_path.exists():
        raise DownloadError(f"Output already exists: {output_path}")
    try:
        from playwright.sync_api import sync_playwright, Error
    except ImportError as exc:
        raise DownloadError("Playwright for Python is not installed.") from exc

    profile_path = Path(profile_dir)
    profile_path.mkdir(parents=True, exist_ok=True)
    # 默认不走系统代理（--no-proxy-server），确保校园网直连使用校内 IP 权限；
    # 校外需经代理时显式传 --use-system-proxy 放开系统/环境变量代理。
    launch_args = [] if use_system_proxy else ["--no-proxy-server"]
    try:
        with sync_playwright() as playwright:
            pilot_browser = playwright.chromium.launch(channel="chromium", headless=True, args=launch_args)
            try:
                agent = pilot_browser.new_page().evaluate("navigator.userAgent").replace("HeadlessChrome/", "Chrome/")
            finally:
                pilot_browser.close()
            context = playwright.chromium.launch_persistent_context(
                str(profile_path),
                channel="chromium",
                headless=True,
                args=launch_args,
                accept_downloads=True,
                user_agent=agent,
            )
            try:
                return find_pdf(context, validated, output_path, max_candidates=max_candidates, timeout_seconds=timeout_seconds)
            finally:
                context.close()
    except DownloadError:
        raise
    except Error as exc:
        raise DownloadError(f"Browser/download failed: {exc}") from exc


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--profile-dir", required=True)
    parser.add_argument("--max-candidates", type=int, default=10)
    parser.add_argument("--timeout-seconds", type=int, default=120)
    parser.add_argument("--use-system-proxy", action="store_true", default=False)
    args = parser.parse_args()

    try:
        result = run_worker(
            args.url,
            args.output,
            args.profile_dir,
            args.max_candidates,
            args.timeout_seconds,
            use_system_proxy=args.use_system_proxy,
        )
        print(json.dumps({"ok": True, **result}, ensure_ascii=False))
    except VerificationRequired as exc:
        meta = getattr(exc, "meta", {})
        print(json.dumps({
            "ok": False,
            "failureKind": "VerificationRequired",
            "errorMessage": str(exc),
            **meta,
        }, ensure_ascii=False))
    except (DownloadError, OSError) as exc:
        meta = getattr(exc, "meta", {})
        print(json.dumps({
            "ok": False,
            "failureKind": "DownloadError",
            "errorMessage": str(exc),
            **meta,
        }, ensure_ascii=False))


if __name__ == "__main__":
    main()
