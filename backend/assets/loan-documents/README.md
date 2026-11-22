# Loan document PDF (HTML → signed PDF)

Customers receive a single **Loan Sanction letter cum Key Fact Statement** PDF generated at runtime from the HTML template.

## Files

| File | Purpose |
|------|---------|
| `templates/MoneyCash_Loan_Document.html` | Source layout (sanction letter, KFS, commercial terms) |
| `moneycash-logo.png`, `zonex-fincon-logo.png` | Assets referenced in HTML |
| `asra-fincorp-logo.png` | Used by the NOC letter only |

Per-application filled PDFs are stored in S3 via `KycFilesService`:

`customer/<customer_uuid>/loan-documents/<application_uuid>/key-fact-statement.pdf`

With `SPACES_KEY_PREFIX=local`, objects live under `mcashin/local/customer/...` on `sgp1.digitaloceanspaces.com`.

## Generation pipeline

1. `buildLoanDocumentHtmlFieldValues()` fills HTML `input#id` fields from application/lead data.
2. Puppeteer prints HTML to PDF (A4, print backgrounds) on **Zonex Exim & Fincon Pvt. Ltd.** letterhead.
3. `pdf-lib` rewrites the PDF with classic xref tables (required by `node-signpdf`).
4. On **contract execution** (customer OTP acceptance), `LoanDocumentDigitalSignerService` applies the NBFC (RE) **IT Act digital signature** via PKCS#7 using `CRESAI_PFX_FILE` + password. Pre-acceptance previews are generated **without** the NBFC certificate.
5. PDF bytes are uploaded to Spaces/local storage; `application.key_fact_esigned` is updated; the signed PDF is emailed to the borrower.
6. At **disbursement**, a new PDF is generated that includes Sections A+B (KFS) **and** Section C (Loan cum Commercial Terms) in one file, then signed and emailed as a single attachment. The customer in-app journey still shows only the KFS (Sections A+B).

### Two kinds of “signature”

| Layer | Who | How |
|-------|-----|-----|
| **NBFC (RE) eSign** | Zonex Exim & Fincon Pvt. Ltd. | PKCS#7 certificate in `CRESAI_PFX_FILE` — cryptographically embedded in the PDF (visible stamp on the last page, bottom-right + Adobe Signatures panel) |
| **Borrower acceptance** | Customer | OTP verification + IP address & timestamp rendered in the acceptance block (`sig_ip`, `sig_ts`, borrower name) |

On acceptance, a **visible DSC stamp** (logo, signer name, date, DSC serial) is drawn onto the **last page** of the sanction letter (bottom-right) and overlaid with the signature widget so the stamp area is tamper-bound to the PKCS#7 signature.

## Environment

```env
CRESAI_PFX_FILE=your-signing-cert.pfx
CRESAI_PFX_PASSWORD=          # or CRESAI_PASSWORD
PUPPETEER_EXECUTABLE_PATH=      # optional; system Chromium path
# Signature panel metadata (defaults: Zonex Exim & Fincon Pvt. Ltd., New Delhi IN, info@moneycash.in)
# LOAN_DOCUMENT_SIGN_NAME=
# LOAN_DOCUMENT_SIGN_LOCATION=
# LOAN_DOCUMENT_SIGN_CONTACT=
# Optional RFC-3161 TSA (DocTimeStamp after NBFC PKCS#7 sign)
# LOAN_DOCUMENT_TSA_URL=https://your-tsa.example.com/tsr
# LOAN_DOCUMENT_TSA_LTV=false
```

Optional (not used by `node-signpdf` today): `CERSAI_INSTITUTION_CODE`, `CRESAI_USER_ADMINISTRATOR`.

Spaces: see `backend/.env.example` (`STORAGE_DRIVER=spaces`, `SPACES_ENDPOINT`, `SPACES_KEY_PREFIX=local`).

## Chromium / Puppeteer (staging / production / Docker)

Loan PDFs require a Chromium/Chrome binary. The backend auto-detects common paths (`/usr/bin/chromium`, `/usr/bin/google-chrome-stable`, …). If none exist, Puppeteer falls back to its bundled browser (installed via `npm ci` / `postinstall` unless `PUPPETEER_SKIP_DOWNLOAD=true`).

### Docker (local dev)

The `backend` service in `docker-compose.yml` sets:

```env
PUPPETEER_CACHE_DIR=/workspace/backend/.cache/puppeteer
```

On container start, `docker/entrypoint-dev.sh` kicks off a **background** install (runtime libraries + bundled Chrome) so the API listens on port 4001 immediately. First boot may take 1–2 minutes before loan PDF generation works; progress is logged to `backend/.cache/puppeteer-setup.log`.

Check readiness:

```bash
docker compose exec backend node scripts/ensure-puppeteer-chrome.mjs --check && echo ready
docker compose exec backend tail -f .cache/puppeteer-setup.log
```

### Docker (production image)

`backend/Dockerfile` does not install Debian's `chromium` package. The `chrome` stage downloads a pinned Chrome for Testing `chrome-headless-shell` build (`linux64`) and verifies it with a SHA-256 checksum. It is copied to `/opt/chrome`, and `PUPPETEER_EXECUTABLE_PATH` points to `/opt/chrome/chrome-headless-shell`.

Chrome is not updated automatically, and Docker Scout may not scan this binary, so a clean scan does not prove Chrome is current. Scout also misses OS findings: it reports 0 for the distroless Customer and LOS images, so check images with a second scanner such as Grype. Keep the version up to date by hand:

1. Pick the latest stable version from the [known-good versions list](https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json).
2. Get the SHA-256 of its `chrome-headless-shell` `linux64` zip:

```powershell
$version = "<VERSION>"
$url = "https://storage.googleapis.com/chrome-for-testing-public/$version/linux64/chrome-headless-shell-linux64.zip"
$file = "$env:TEMP\chrome-headless-shell-linux64.zip"
Invoke-WebRequest $url -OutFile $file
(Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
```

3. In the `chrome` stage of `backend/Dockerfile`, update the version and the SHA-256 together. The hash must be lowercase.
4. Build under a test tag, from the repository root:

```powershell
docker build --pull -t moneycash-api:chrome-test .\backend
```

5. Check that Chrome starts and has no missing libraries:

```powershell
docker run --rm --network none --entrypoint sh moneycash-api:chrome-test -c "/opt/chrome/chrome-headless-shell --version; ldd /opt/chrome/chrome-headless-shell | grep 'not found' || echo no-missing-libraries"
```

6. Before release, compare a real KFS and loan agreement with the current image: page count, fonts, Hindi text, NOC letter and digital signing with the real DSC. Then run `docker scout cves moneycash-api:chrome-test --only-severity critical,high`.

If a new Chrome reports a missing library, add it to the `apt-get install` list in the runner stage. Do not add desktop packages such as GTK, because they can bring back packages like `libtiff6`. Keep `fontconfig` and the `fonts-*` packages: without them PDFs still generate, but fonts and text layout change. Always compare a real PDF with the current image, because a build or a "PDF generated" check will not catch this.

The runner stage uses Debian trixie. It runs `apt-get upgrade`, then removes packages the API never loads: Mesa's software GPU driver (`mesa-libgallium`, `libllvm19`, `libxml2`, `libelf1t64`) and `apt`. Keep system OpenSSL (`libssl3t64`): Prisma's migrate `schema-engine` dynamically links `libssl.so.3` / `libcrypto.so.3`. Node and Chrome still use their own TLS for HTTP. `libgbm.so.1` only loads libgallium with dlopen for GPU rendering, and Chrome runs with `--disable-gpu`; fontconfig uses expat, not libxml2. The build fails if Chrome, libgbm, fontconfig, or the Prisma schema-engine has a missing library (`ldd`) or there is no Hindi font. Before release, also generate a real KFS or loan agreement PDF with the new image (step 6 above). If Puppeteer's launch flags change and `--disable-gpu` is removed, retest PDFs. The image has no package manager, so do not add `apt-get` steps after the purge.

This applies to the production image only. `backend/Dockerfile.dev` still uses Debian's `chromium`, and PM2 servers follow the checklist below.

### VPS / staging checklist

1. Run the setup script (installs Google Chrome + libraries on Ubuntu 24.04+):

```bash
cd backend && npm run loan-docs:setup-chromium
```

Or manually install Google Chrome (avoid Snap-only `chromium-browser` on Ubuntu):

```bash
wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -O /tmp/google-chrome.deb
sudo apt-get install -y /tmp/google-chrome.deb || { sudo apt-get install -f -y; sudo apt-get install -y /tmp/google-chrome.deb; }
```

2. Point Puppeteer at the real binary:

```env
PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
```

   On Debian Bookworm with a native package: `/usr/bin/chromium` also works.

3. **Do not** use `/usr/bin/chromium-browser` on Ubuntu — it is a Snap wrapper and fails under PM2/systemd (`not a snap cgroup for tag snap.chromium.chromium`).

4. Avoid pointing at a non-existent path — a bad `PUPPETEER_EXECUTABLE_PATH` prevents Puppeteer from auto-detecting a working browser.

5. If using `PUPPETEER_SKIP_DOWNLOAD=true`, you **must** install system Chrome/Chromium; bundled Chromium is not downloaded.

6. Restart the backend after changing env vars, then trigger a loan-document preview/acceptance flow and check logs for `Using Chromium at …` or Puppeteer launch errors.

## Local preview

```bash
cd backend
npm install
npm run loan-docs:preview-pdf
# → storage/local/preview/loan-document-preview.pdf
```

On a **minimal Linux VPS** (Ubuntu 24.04+), `apt install chromium` is usually a **Snap wrapper**, not `/usr/bin/chromium`. Use the setup script — it installs **Google Chrome** and runtime libraries:

```bash
cd backend
npm run loan-docs:setup-chromium
npm run loan-docs:preview-pdf
```

You should see `Using Chromium at /usr/bin/google-chrome-stable`. Set the same in `.env` for the running backend:

```env
PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
```

## Editing the template

Lender, LSP, contact, RBI and product details are not written in the HTML. Change them in `src/common/constants/loan-document.constants.ts`: each key of `LOAN_DOCUMENT_TEMPLATE_TEXT` fills the matching `__KEY__` token in the template. To add a value, add the constant, list it in `LOAN_DOCUMENT_TEMPLATE_TEXT`, and use `__KEY__` in the HTML.

After changing `MoneyCash_Loan_Document.html`, update field IDs in `loan-document-html-field-map.util.ts` if new inputs are added. Regenerate a preview PDF and spot-check pagination.

Legacy Word/PDF overlay templates (`*.template.pdf`, `*.fields.json`) are no longer used at runtime.
